#!/usr/bin/env python3
"""
Streamtime API sync script — staged detail fetching.

Every hourly run:
  1. Refreshes all top-level data (jobs, times, invoices, quotes, companies,
     contacts, users) — ~10 API calls total.
  2. Reads sync_progress.json from the data branch to find which job IDs
     already have phases+items fetched.
  3. Fetches phases+items for the next batch of jobs (BATCH_SIZE per run),
     merging results into jobs.json.
  4. Updates sync_progress.json so the next run continues from where this
     one stopped.

Rate limit: 720 req/hour.
  ~10 calls for top-level data
  BATCH_SIZE=300 jobs × 2 calls = 600 calls
  Total per run ≈ 610 — safely under 720.

With 2,400 jobs the full backfill takes ~8 hourly runs (~8 hours).
After all jobs have detail, subsequent runs still refresh top-level data
and re-fetch phases+items only for "In Play"/"Paused" jobs each time.

Requires STREAMTIME_API_KEY env var. Run via GitHub Actions on an hourly cron.
"""

import json
import os
import time
import urllib.request
import urllib.error
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path

import logged_times_sweep as lts  # scripts/ is sys.path[0] when run as scripts/streamtime_sync.py
from jobs_slim import slim_job
from record_slim import slim_record

API_BASE = "https://api.streamtime.net/v1"
ST_SUBDOMAIN = "https://contentco.app.streamtime.net/api/v1"
API_KEY = os.environ["STREAMTIME_API_KEY"]
OUT_DIR = Path("streamtime-data")
OUT_DIR.mkdir(exist_ok=True)

HEADERS = {
    "Authorization": f"Bearer {API_KEY}",
    "Content-Type": "application/json",
}

CONCURRENCY = 8   # parallel phase/item fetches
RETRY_DELAY = 2   # seconds between retries
BATCH_SIZE = 300  # jobs to fetch detail for per run (~600 API calls)

errors = []


def get(path, base=API_BASE):
    req = urllib.request.Request(f"{base}{path}", headers=HEADERS)
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                return json.loads(resp.read())
        except urllib.error.HTTPError as e:
            if e.code == 429:
                print(f"  rate limited on {path}, waiting 30s...")
                time.sleep(30)
                continue
            if attempt < 2:
                time.sleep(RETRY_DELAY)
                continue
            errors.append({"resource": path, "error": f"HTTP {e.code}"})
            return None
        except Exception as e:
            if attempt < 2:
                time.sleep(RETRY_DELAY)
                continue
            errors.append({"resource": path, "error": str(e)})
            return None


def search(view_id, query="", additional_data=None, timeout=120):
    """Paginate through a search view and return all records."""
    all_records = []
    offset = 0
    limit = 500  # smaller pages to avoid timeouts on large views
    body = {"query": query, "limit": limit}
    if additional_data:
        body["additionalData"] = additional_data

    while True:
        body["offset"] = offset
        data = json.dumps(body).encode()
        req = urllib.request.Request(
            f"{API_BASE}/search?search_view={view_id}",
            data=data,
            headers=HEADERS,
            method="POST",
        )
        result = None
        for attempt in range(4):  # extra retry for large views
            try:
                with urllib.request.urlopen(req, timeout=timeout) as resp:
                    result = json.loads(resp.read())
                break
            except urllib.error.HTTPError as e:
                if e.code == 429:
                    print(f"  rate limited on search view={view_id}, waiting 30s...")
                    time.sleep(30)
                    continue
                if attempt < 3:
                    time.sleep(RETRY_DELAY * (attempt + 1))
                    continue
                errors.append({"resource": f"search?search_view={view_id}", "error": f"HTTP {e.code}"})
                # Discard any pages already fetched: a partial list (e.g. page 1 of 2) would
                # otherwise overwrite the complete file. Empty trips the keep-previous guards.
                return []
            except Exception as e:
                if attempt < 3:
                    wait = RETRY_DELAY * (attempt + 1)
                    print(f"  timeout/error on view={view_id} offset={offset}, retrying in {wait}s... ({e})")
                    time.sleep(wait)
                    continue
                errors.append({"resource": f"search?search_view={view_id}", "error": str(e)})
                return []

        if result is None:
            # Only reachable when every attempt was a 429. This used to `break` and return the
            # pages so far as if they were the complete result — a silent truncation that hid
            # the Oct 2026 logged-time gap (no error was ever recorded). Treat it as a failure.
            errors.append({"resource": f"search?search_view={view_id}",
                           "error": f"rate limited, gave up at offset {offset}"})
            return []
        raw = result.get("searchResults", [])
        page = list(raw.values()) if isinstance(raw, dict) else raw
        all_records.extend(page)
        print(f"  view={view_id} offset={offset} got={len(page)} total={len(all_records)}")
        if len(page) < limit:
            break
        offset += limit

    return all_records


def fetch_job_detail(job):
    """Fetch phases and items for a single job and attach them inline."""
    jid = job["id"]
    phases = get(f"/jobs/{jid}/job_phases", base=ST_SUBDOMAIN) or []
    items = get(f"/jobs/{jid}/job_items", base=ST_SUBDOMAIN) or []
    phase_map = {p["id"]: {**p, "items": []} for p in phases}
    loose_items = []
    for item in items:
        pid = item.get("jobPhaseId")
        if pid and pid in phase_map:
            phase_map[pid]["items"].append(item)
        else:
            loose_items.append(item)
    job["phases"] = list(phase_map.values())
    job["looseItems"] = loose_items
    return job


def save(filename, data, previous=None, min_records=0):
    """Save data, but never overwrite with fewer records than we already have."""
    count = len(data) if isinstance(data, list) else 1
    if isinstance(data, list) and previous is not None:
        prev_count = len(previous) if isinstance(previous, list) else 0
        # Also check for a backup file if previous was already empty
        if prev_count == 0:
            backup_path = OUT_DIR / (filename + ".bak")
            if backup_path.exists():
                try:
                    backup = json.loads(backup_path.read_text())
                    prev_count = len(backup) if isinstance(backup, list) else 0
                    if prev_count > 0:
                        previous = backup
                        print(f"  Using backup for {filename} ({prev_count} records)")
                except Exception:
                    pass
        if count == 0 and (prev_count > 0 or min_records > 0):
            print(f"  SKIPPED {filename} — API returned 0, keeping {prev_count} existing")
            if prev_count > 0:
                path = OUT_DIR / filename
                path.write_text(json.dumps(previous, ensure_ascii=False, separators=(",", ":")))
            return max(prev_count, 0)
        if count < prev_count * 0.5:
            print(f"  SKIPPED {filename} — {count} records vs {prev_count} existing (API error?), keeping existing")
            return prev_count
    path = OUT_DIR / filename
    # Compact: the browser downloads these whole on every page load (indent=2 added ~30%).
    path.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")))
    print(f"  saved {filename} ({count} records)")
    return count


def load_existing(filename):
    """Load an existing JSON file from the data dir, return [] or {} on miss."""
    path = OUT_DIR / filename
    if path.exists():
        try:
            return json.loads(path.read_text())
        except Exception:
            pass
    return []


# ── 1. Reference endpoints ────────────────────────────────────────────────────
print("Fetching reference endpoints...")
organisation = get("/organisation")
users = get("/users")
roles = get("/roles")
# v2 branches carry the structured address, phone, email and website that Company settings
# pre-fills from; v1 is the fallback (name, tax number, one-line address).
API_V2 = API_BASE.replace("/v1", "/v2")
branches = get("/branches", base=API_V2) or get("/branches")
rate_cards = get("/rate_cards")
# Rates per card (v2 only): one request per card, a handful of cards. Slimmed to name + rate.
for _rc in (rate_cards or []):
    if not isinstance(_rc, dict) or _rc.get("id") is None:
        continue
    _r = get(f"/rate_cards/{_rc['id']}/rates", base=API_V2)
    if isinstance(_r, dict):
        _pick = lambda rows: [{"name": x.get("name"), "rate": x.get("rate")} for x in (rows or [])
                              if isinstance(x, dict) and x.get("name") and x.get("rate") is not None]
        _rc["rates"] = {"items": _pick(_r.get("masterItems")), "expenses": _pick(_r.get("masterExpenses")),
                        "roles": _pick(_r.get("roles"))}

# Load previous copies BEFORE saving so the empty-overwrite guard can engage.
# (Bug fixed 14 Jul 2026: users.json was saved here without `previous`, so a
# transient empty API response overwrote the file with [] — and the guarded
# re-save further down then loaded the already-clobbered file as its baseline.
# An empty users.json blanked the platform's Todo/Schedule/Reporting live.)
save("organisation.json", organisation or {})
save("users.json", users or [], load_existing("users.json"))
save("roles.json", roles or [], load_existing("roles.json"))
save("branches.json", branches or [], load_existing("branches.json"))
save("rate_cards.json", rate_cards or [], load_existing("rate_cards.json"))

# ── 2. All top-level job data ─────────────────────────────────────────────────
print("\nFetching all jobs (live + archived)...")
ALL_STATUSES = 'job_status in ["In Play","Complete","Paused","Archived"]'
fresh_jobs = search(7, query=ALL_STATUSES, additional_data=["company"])
print(f"  {len(fresh_jobs)} total jobs fetched")

# Safety: if jobs returned 0 (rate limit / API error), fall back to existing data
# and skip the detail fetch + progress update entirely this run.
existing_jobs = load_existing("jobs.json")
if len(fresh_jobs) == 0 and len(existing_jobs) > 0:
    print(f"  WARNING: API returned 0 jobs — keeping {len(existing_jobs)} existing and skipping this run")
    fresh_jobs = existing_jobs  # use existing so other saves still work
    skip_detail = True
else:
    skip_detail = False

existing_by_id = {j["id"]: j for j in existing_jobs if isinstance(j, dict)}

# Merge: fresh top-level data wins, but preserve any previously fetched phases/items
job_map = {}
for j in fresh_jobs:
    jid = j["id"]
    prev = existing_by_id.get(jid, {})
    if "phases" in prev:
        j["phases"] = prev["phases"]
        j["looseItems"] = prev.get("looseItems", [])
    job_map[jid] = j

# ── 3. Load progress and decide which jobs need detail this run ───────────────
progress_path = OUT_DIR / "sync_progress.json"
progress = {}
if progress_path.exists():
    try:
        progress = json.loads(progress_path.read_text())
    except Exception:
        pass

detail_done = set(progress.get("detail_done", []))
backfill_complete = progress.get("backfill_complete", False)

# Jobs that still need phases/items fetched — active jobs first, then rest
active_statuses = {"In Play", "Paused"}
active_jobs = [j for j in fresh_jobs if (j.get("jobStatus") or {}).get("name") in active_statuses]
needs_detail_active = [j for j in active_jobs if j["id"] not in detail_done]
needs_detail_rest   = [j for j in fresh_jobs if j["id"] not in detail_done and (j.get("jobStatus") or {}).get("name") not in active_statuses]
needs_detail = needs_detail_active + needs_detail_rest

if skip_detail:
    batch = []
    print(f"\nSkipping detail fetch (jobs API returned 0)...")
elif backfill_complete:
    batch = active_jobs
    print(f"\nBackfill complete — refreshing {len(batch)} active jobs' detail...")
else:
    batch = needs_detail[:BATCH_SIZE]
    print(f"\nBackfill mode: {len(detail_done)}/{len(fresh_jobs)} done, fetching next {len(batch)} (active first)...")

# ── 4. Fetch phases + items for this batch ────────────────────────────────────
fetched_count = 0
with ThreadPoolExecutor(max_workers=CONCURRENCY) as pool:
    futures = {pool.submit(fetch_job_detail, job_map[j["id"]]): j["id"] for j in batch if j["id"] in job_map}
    for future in as_completed(futures):
        jid = futures[future]
        try:
            updated = future.result()
            job_map[jid] = updated
            detail_done.add(jid)
            fetched_count += 1
        except Exception as e:
            errors.append({"resource": f"job/{jid}", "error": str(e)})
        if fetched_count % 50 == 0 and fetched_count > 0:
            print(f"  phases/items: {fetched_count}/{len(batch)} done this run")

print(f"  phases/items: {fetched_count}/{len(batch)} done this run")

# Check if backfill is now complete
if not skip_detail:
    all_ids = {j["id"] for j in fresh_jobs}
    backfill_complete = len(all_ids) > 0 and all_ids.issubset(detail_done)
    if backfill_complete:
        print("  ✓ Backfill complete — all jobs now have phases+items")
    # Save progress only when we have real data
    progress = {
        "detail_done": list(detail_done),
        "backfill_complete": backfill_complete,
        "total_jobs": len(fresh_jobs),
        "detail_count": len(detail_done),
        "last_run": datetime.now(timezone.utc).isoformat(),
    }
    progress_path.write_text(json.dumps(progress, indent=2))
else:
    print("  Skipped progress update (no fresh jobs data)")

# ── 5. Other search views ─────────────────────────────────────────────────────
print("\nFetching other data...")
prev_logged_times    = load_existing("logged_times.json")
prev_invoices        = load_existing("invoices.json")
prev_quotes          = load_existing("quotes.json")
prev_companies       = load_existing("companies.json")
prev_contacts        = load_existing("contacts.json")
prev_users           = load_existing("users.json")
prev_expenses        = load_existing("expenses.json")
prev_job_assignments = load_existing("job_assignments.json")
prev_milestones      = load_existing("milestones.json")

# Logged time: an order-independent sweep of the whole view plus a recent-window fast path —
# see scripts/logged_times_sweep.py for why the old "fetch until it stops" approach broke in
# Oct 2026. Existing records are re-slimmed on load so the file shrinks on the first run.
sweep_state_path = OUT_DIR / "logged_times_sweep.json"
lt_by_id = {lt["id"]: lts.slim(lt) for lt in prev_logged_times if lt.get("id") is not None}
lts.probe_recent_queries(API_BASE, HEADERS, sweep_state_path, errors)
lts.recent(API_BASE, HEADERS, sweep_state_path, lt_by_id, errors)
sweep_state = lts.sweep(API_BASE, HEADERS, sweep_state_path, lt_by_id, max_pages=40, errors=errors,
                        prune_scope=lts.live_job_scope(fresh_jobs))
# Second, slower pass over the last ~13 months on EVERY job status: view 8's default scope
# skips archived jobs, so time on a job archived before the main sweep reached it was never
# fetched (~200 h Aug-Nov 2026). ~45k entries / ~100 pages, a few pages an hour.
archive_state = lts.sweep_archive(API_BASE, HEADERS, OUT_DIR / "logged_times_sweep_all.json", lt_by_id,
                                  max_pages=lts.ARCHIVE_PAGES_PER_CYCLE, errors=errors)
# Personal time (no job, so no sweep sees it) and the "on an invoice" flag: 1 + ~2 requests.
personal_todos = lts.personal(API_BASE, HEADERS, lt_by_id, errors)
lts.mark_billed(API_BASE, HEADERS, lt_by_id, errors)
logged_times = list(lt_by_id.values())
# Note: search view 10 = quotes, view 11 = invoices (do not swap these)
# Views 9/10/11 only return records on NON-archived jobs unless the query says otherwise, and
# almost every job ends up Archived — so an unfiltered fetch dropped 98% of invoices (46 of
# 2,457), including $180k of unpaid ones, the moment their job was archived. Same filter as
# view 7. See docs/review/2026-11-data-reconciliation.md. Slimmed (record_slim.py) so the
# ~50x bigger lists stay cheap for the browser to download.
quotes       = [slim_record(r) for r in search(10, query=ALL_STATUSES)]
invoices     = [slim_record(r) for r in search(11, query=ALL_STATUSES)]
companies    = search(12)
contacts     = search(13)
expenses     = [slim_record(r) for r in search(9, query=ALL_STATUSES)]  # view 9 = logged expenses

# View 17 = job_item_users: per-person planned assignments against active job items.
# Filter to active jobs only (~2500 records vs 28k total) using underscore-separated field name.
ACTIVE_ASSIGNMENTS_QUERY = 'job_status in ["In Play","Paused"]'
job_assignments = search(17, query=ACTIVE_ASSIGNMENTS_QUERY)
print(f"  job_assignments (active jobs only): {len(job_assignments)} records")

# View 18 = milestones: named date markers on jobs (~6 records currently)
milestones = search(18)
print(f"  milestones: {len(milestones)} records")

# View 8 with logged_time_status = 1 = "Scheduled" ToDo blocks (planned, not yet logged).
# Each is a discrete scheduled block with its own date, minutes, and per-block note.
# This is what powers the Todo board's "to do" column (the done column uses status 2 = Logged).
raw_scheduled = search(8, query='logged_time_status = 1', timeout=120)
# Slim to only the fields the Todo board needs (full job objects make this huge)
scheduled_todos = [{
    "id": t.get("id"),
    "userId": t.get("userId"),
    "date": (t.get("date") or "")[:10],
    "minutes": t.get("minutes") or 0,
    "notes": t.get("notes"),
    "scheduleNotes": t.get("scheduleNotes"),
    "itemName": t.get("itemName"),
    "jobItemId": (t.get("jobItemUser") or {}).get("jobItemId"),
    "jobId": (t.get("job") or {}).get("id"),
    "jobNumber": (t.get("job") or {}).get("number"),
    "jobName": (t.get("job") or {}).get("name"),
    "isBillable": (t.get("job") or {}).get("isBillable", True),
} for t in raw_scheduled]
if scheduled_todos:
    _seen = {t["id"] for t in scheduled_todos}
    if personal_todos is None:  # the personal request failed: keep the ones we already had
        personal_todos = [t for t in load_existing("scheduled_todos.json") if isinstance(t, dict) and t.get("private")]
    scheduled_todos += [t for t in personal_todos if t["id"] not in _seen]
print(f"  scheduled_todos (status=Scheduled): {len(scheduled_todos)} records")

# Which invoice billed each job item and expense. Three bulk views (14 invoice lines ~18k,
# 28 item links ~8.9k, 29 expense links ~2.2k: about 60 requests), so it runs once a day, not
# every cycle. Joined here to {jobItemId:[[invoiceId,amount]]}; the browser gets ~11k pairs.
_links_path = OUT_DIR / "invoice_links.json"
_links_prev = {}
try:
    _links_prev = json.loads(_links_path.read_text()) if _links_path.exists() else {}
except Exception:
    _links_prev = {}
_links_age_h = 1e9
try:
    _links_age_h = (datetime.now(timezone.utc) - datetime.fromisoformat(_links_prev["built_at"])).total_seconds() / 3600
except Exception:
    pass
# Also rebuild straight away once if the file predates the account codes below.
if _links_age_h >= 20 or "accounts" not in _links_prev:
    _lines = search(14)
    _line_inv = {l.get("id"): l.get("invoiceId") for l in _lines if isinstance(l, dict)}
    _il, _el = (search(28), search(29)) if _line_inv else ([], [])
    if _line_inv and _il:
        def _join(rows, key):
            out = {}
            for r in rows:
                inv, k, amt = _line_inv.get(r.get("invoiceLineItemId")), r.get(key), r.get("totalAmountExTax")
                if inv is None or k is None or not amt:
                    continue
                pairs = out.setdefault(str(k), [])
                for p in pairs:
                    if p[0] == inv:
                        p[1] = round(p[1] + amt, 2)
                        break
                else:
                    pairs.append([inv, round(amt, 2)])
            return out
        # The Xero account each invoice line went to, counted per job item name, expense name and
        # line name, so Settings can suggest an account for each item type and expense. Counts only,
        # no amounts. Read from the same three views: no extra Streamtime requests.
        _line_acc = {l.get("id"): (str(l.get("accountCode") or "").strip(), l.get("taxName") or "", l.get("name") or "")
                     for l in _lines if isinstance(l, dict)}
        _item_name = {}
        for _j in job_map.values():
            for _ph in (_j.get("phases") or []):
                for _it in (_ph.get("items") or []):
                    if isinstance(_it, dict) and _it.get("id") is not None:
                        _item_name[_it["id"]] = _it.get("name") or ""
            for _it in (_j.get("looseItems") or []):
                if isinstance(_it, dict) and _it.get("id") is not None:
                    _item_name[_it["id"]] = _it.get("name") or ""
        _exp_name = {e.get("id"): e.get("itemName") or e.get("name") or "" for e in (expenses or []) if isinstance(e, dict)}
        def _count(rows, key, names):
            out = {}
            for r in rows:
                acc = _line_acc.get(r.get("invoiceLineItemId"))
                nm = (names.get(r.get(key)) or "").strip()
                if not acc or not acc[0] or not nm:
                    continue
                c = out.setdefault(nm, {})
                c[acc[0]] = c.get(acc[0], 0) + 1
            return out
        _codes, _by_line = {}, {}
        for code, tax, nm in _line_acc.values():
            if not code:
                continue
            k = _codes.setdefault(code, {"n": 0, "tax": {}})
            k["n"] += 1
            if tax:
                k["tax"][tax] = k["tax"].get(tax, 0) + 1
            nm = nm.strip()
            if nm:
                c = _by_line.setdefault(nm, {})
                c[code] = c.get(code, 0) + 1
        _accounts = {
            "codes": {c: {"n": v["n"], "tax": max(v["tax"], key=v["tax"].get) if v["tax"] else ""} for c, v in _codes.items()},
            "items": _count(_il, "jobItemId", _item_name),
            "expenses": _count(_el, "loggedExpenseId", _exp_name),
            "lines": {n: c for n, c in _by_line.items() if sum(c.values()) >= 2},
        }
        _links_path.write_text(json.dumps({
            "built_at": datetime.now(timezone.utc).isoformat(),
            "items": _join(_il, "jobItemId"), "expenses": _join(_el, "loggedExpenseId"),
            "accounts": _accounts,
        }, separators=(",", ":")))
        print(f"  invoice_links: accounts {len(_accounts['codes'])} codes, {len(_accounts['items'])} item names, {len(_accounts['expenses'])} expense names")
        print(f"  invoice_links: {len(_il)} item links, {len(_el)} expense links")
    else:
        print("  invoice_links: fetch incomplete, keeping the previous file")
else:
    print(f"  invoice_links: {_links_age_h:.0f}h old, next refresh at 20h")

# ── 6. Save everything ────────────────────────────────────────────────────────
# Slimmed to the fields index.html reads — see scripts/jobs_slim.py (21.9 MB -> 3.5 MB).
jobs = [slim_job(j) for j in job_map.values()]
counts = {
    "organisation":    1 if organisation else 0,
    "users":           save("users.json",           users or [],        prev_users),
    "roles":           save("roles.json",           roles or []),
    "branches":        save("branches.json",        branches or []),
    "rate_cards":      save("rate_cards.json",      rate_cards or []),
    "jobs":            save("jobs.json",            jobs),
    "logged_times":    save("logged_times.json",    logged_times,       prev_logged_times),
    "invoices":        save("invoices.json",        invoices,           prev_invoices),
    "quotes":          save("quotes.json",          quotes,             prev_quotes),
    "companies":       save("companies.json",       companies,          prev_companies),
    "contacts":        save("contacts.json",        contacts,           prev_contacts),
    "expenses":        save("expenses.json",        expenses,           prev_expenses),
    "job_assignments": save("job_assignments.json", job_assignments,    prev_job_assignments),
    "milestones":      save("milestones.json",      milestones,         prev_milestones),
    "scheduled_todos": save("scheduled_todos.json", scheduled_todos,    load_existing("scheduled_todos.json")),
}

meta = {
    "last_synced": datetime.now(timezone.utc).isoformat(),
    "record_counts": counts,
    "backfill_complete": backfill_complete,
    "detail_progress":  f"{len(detail_done)}/{len(fresh_jobs)} jobs have phases+items",
    # Read by index.html's "Streamtime data through…" indicator: logged time is only known
    # complete up to the last finished sweep pass, not up to the newest entry's date.
    "logged_times_sweep": {k: sweep_state.get(k) for k in (
        "last_complete_pass_at", "passes_completed", "total", "offset",
        "skipped_pages_last_pass", "last_cycle_stop")},
    "logged_times_recent_query": sweep_state.get("recent_query"),
    "logged_times_archive_sweep": {k: archive_state.get(k) for k in (
        "last_complete_pass_at", "passes_completed", "total", "offset", "since",
        "last_cycle_stop", "last_pruned")},
    "errors": errors,
}
(OUT_DIR / "sync_meta.json").write_text(json.dumps(meta, indent=2))
print(f"\nDone. Synced at {meta['last_synced']}")
print(f"Record counts: {counts}")
print(f"Detail progress: {meta['detail_progress']}")
if errors:
    print(f"Errors ({len(errors)}): {errors[:5]}")
