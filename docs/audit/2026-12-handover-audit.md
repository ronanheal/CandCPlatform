# Rosella: full audit before handover (11 Dec 2026)

Six read-only audits ran in parallel against the local harness (fake, production-shaped data):
security, errors, visual consistency, design gaps, smart features, and handover readiness.
The most serious findings were re-checked by hand (marked ✔).

**Overall:** the site is in good shape on the surface. No console errors on any page or tab (as
admin or member), every page settles in under 100 ms, all 209 automated tests pass, and the
server-side sign-in and permissions are sound. The real problems are underneath: some edits
don't save, old unencrypted data is still reachable on GitHub, Streamtime text isn't always
escaped, and the handover docs describe the app as it was on 9 Nov.

---

## 1. Fix before handover

| # | Problem | Why it matters | Fix |
|---|---|---|---|
| 1 ✔ | **Job-plan edits on Streamtime jobs are lost on reload.** Renaming a phase or item, changing hours/rate, adding a phase, deleting an item: all show a toast and Undo, then come back after reload. Only items added in Rosella and phase complete/pause survive. Activity still says "Deleted…". Includes the click-to-rename shipped today. | People think their plan is saved. | `persistNativeData` (index.html ~4132) only keeps `_local` phases/items. Keep a per-job overlay of renames, field edits and deletes (like `_planStatus`) and re-apply it in `applyNativeData`; mark new phases `_local`. |
| 2 ✔ | **Old unencrypted Streamtime data is still on GitHub.** The data branch was squashed, but older commits (15 Jun → 13 Nov) with plain `contacts.json`, `invoices.json`, `logged_times.json` etc. can still be fetched by commit id by anyone with read access. | Anyone given access to this repo (Razor) can read client contacts, invoices and everyone's time. If any of this was there while the repo was public, it was already exposed. | Don't give Razor this repo: hand over a fresh repo with `main` only. Ask GitHub Support to purge the unreachable commits. Delete local copies (`~/streamtime-data-branch`, `/private/tmp/st-fix`, `/private/tmp/st-data-cleanup`). |
| 3 ✔ | **Streamtime text can run as code in Rosella.** Phase names, item names, milestone names, item notes, some people names and `toast()` messages go into the page without escaping (e.g. index.html 9853, 9940, 9374). Confirmed with a test payload. | Anyone who can edit a job in Streamtime could act as whoever opens it in Rosella. For an admin that means creating a new admin account. | Escape every Streamtime value (or clean once when mapped in, `_mapStJob`/`_mapItem`); make `toast` plain text by default. |
| 4 | **A GitHub token is kept in the browser.** Settings → Workspace sync stores a write token in localStorage (`cc_gh_token`). | Combined with #3, someone could steal it and push code to `main`, which deploys. | Move "Publish config" behind an API endpoint using the server's token; remove the field; revoke any token that was pasted in. |
| 5 | **GitHub Actions minutes on a private repo.** The Streamtime sync runs around the clock (~43,000 min/month). Private repos get 2,000 (Free) or 3,000 (Pro). Runs still succeed; usage couldn't be read from here. | When minutes run out the data stops updating. | Check github.com/settings/billing today. Options: spending limit, slower sync, or make the repo public again (data is encrypted) once #2 is purged. |
| 6 ✔ | **Dark mode: "Key info" and "Progress" cards on the job plan are white with white text.** `var(--surface,#fff)` and `--surface` is never defined (index.html 34391, also 34158, 34763, 34769). | Unreadable. | Use `var(--white)`. One-line fix. |
| 7 | **Removing an invoice from the Invoices list comes back after reload** (`doInvCtx('delete')` ~13221 skips `_keepJobEdits`). | Looks done, isn't. | Route through `_keepJobEdits` like other invoice edits. |
| 8 | **Time logged in Rosella doesn't count in the job's totals**, and lives only in that browser (`cc_native_time`). | "Logged 1h" but Progress doesn't move; colleagues never see it. | Add `_local` entries to totals; decide where native time is stored and shared. |
| 9 | **Security headers and CDN scripts.** No CSP / frame-ancestors / HSTS; Lucide and Chart.js load without integrity hashes; Tabler icons at `@latest`. | Limits damage from #3 and from a compromised CDN. | `headers` block in `vercel.json`; pin + SRI or self-host. |
| 10 | **Some data goes to every signed-in member.** Contacts, companies and everyone's logged time with notes aren't gated by permission; money stripping is by key name and misses `balance`, `total`, `amountPaid`… (none currently present). | Latent leak if the sync adds fields. | Gate contacts/companies on `contacts`; switch to an allow-list of fields per file. |

Smaller: due date dropped when a typed task is for someone else (`@kit … due 18th`); ⌘K task results show the wrong weekday; "Save & log" with no job says done but logs nothing; logout doesn't end copied sessions (14 days); the sync falls back to publishing plaintext if `DATA_KEY` is missing (should fail closed).

---

## 2. Design: consistency (headings, spacing, alignment)

The base is consistent: every page title is the same (Inter Tight 30/700 at x=113), the 14/16 px toolbar rhythm holds on most pages, and table headers share one style. What drifts:

1. **Three different modal shells.** Task window / Log time / New job (44 px header, 12.5 px title); Add expense / New client / Manage teams (56 px, 17 px title); Edit phase / Edit item / Edit time (69 px, 18/700, the spec). Bring all to the third. Log time opens titled "Add a task".
2. **Card titles in 8 styles** (14–17 px, 600–700, two fonts). Standard: 15/600 Inter Tight.
3. **Section headings inside job tabs differ:** Activity and Quote use 11 px muted; Invoices 16/600; Boards 12/600. Standard: 16/600 Inter Tight (as Dashboard).
4. **Job › Invoices tab is off the grid** (x=109–1405 instead of 113–1392).
5. **Two KPI tile sizes** (Dashboard 36 px value vs 26 px elsewhere); Reporting gap 14 vs 12.
6. **Toolbar-to-content gap** 32 px on Jobs › Items and 28 px on Reporting (16 everywhere else).
7. **Jobs tab bar starts 12 px right of the title** (`.jobs-subnav` lacks the `-12px` the detail tabs have).
8. **Table headers** range 31–42 px tall with 7–12 px padding; first column 12–20 px in. Standard 41 px, 16 px.
9. **Card inner padding stair-steps** on Dashboard (text at x=127/138/146/160) and Reporting.
10. **Mixed control shapes** in toolbars (10 px selects beside pill chips); Settings inputs 30 px/8 px radius; Settings uses a 40 px gutter.
11. **Primary button in a different place per page;** on Jobs › Invoices / Items / Deadlines it says "New job".
12. DESIGN_SYSTEM.md still says buttons are 10 px rectangles; the app uses pills everywhere.

## 3. Design: gaps and better designs

**Quick wins**
1. Replace the 8 remaining browser pop-ups (`prompt`/`confirm`/`alert`): bulk label, save filter preset, timer replace/discard, remove person, last-admin warning, clipboard fallback, "Job not found". Delete the dead `prompt('Rename phase:')`.
2. Upgrade the app's own confirm box (`ccConfirm`): title, close button, focus, dialog role. Fixes ~10 places at once.
3. Click-to-edit for job header details (company, billable, PO, job number, contact) → open Job settings at that field.
4. Labels can't be renamed in Settings → add an "Edit label…" screen (name, colour, jobs using it).
5. Client details are always-open borderless inputs saving every keystroke → show as text, click to edit, "Saved" on blur; "Edit contact…" screen.
6. Raw error text on Access, Check-ins and dead board cards ("Job #4659 not found") → designed empty state with Retry / Remove card.
7. Several windows don't put the cursor in the first field (Add expense, Job settings, Add member, confirm, Team drawer).
8. Conflicting chips: "Paused" pill next to "Live" status; "No label" warning beside "+ Add label"; duplicate Activity chips.
9. Time page uses six native dropdowns where other lists use the Filters chip; "60000 tasks" needs a separator.

**Bigger redesigns**
- A. Job settings window in the new edit-screen style, used by every click on job details.
- B. Client rename/merge (jobs link to clients by name, so this needs a client id).
- C. Job header density: ~25 avatars, two meta lines, status, dates, labels before the tabs.
- D. To Do: tasks stack from the bottom, the top 40% is empty, "Nothing done" ×5.
- E. Reporting: 8 icon-only tabs → labelled tabs + More.
- F. Phone layout: sidebar always visible, To Do in five 50 px columns.

## 4. Smart features: what we have and what we could add

**Working now**
- **Typing a task** ("2h 2164 animation tomorrow", "1h30m 2154 proofing next tue @AT") fills the hours, job, item, day, person, urgent and done. Several tasks from one line also works.
- **⌘K:** job ranking, "add task…", "new job…" and "board…" work.
- **Describe a filter** in plain words works for statuses, dates, amounts and "mine".
- **Plan for me** fills your free time over the next two weeks.
- **The hand-off dock** learns who you pass work to.
- **Dashboard "Needs attention"**, over-budget alerts and the admin timesheets card all work.

**Broken or weak**
- A due date is lost when the task is for someone else.
- A name shared by two people (@bram) is silently ignored, and "with Kit" isn't understood.
- ⌘K "log…" stores no job, and "todo…" skips the typing.
- A partial client name picks the wrong client in filters.
- Client words can pick the wrong job ("brand refresh" → video edit), with no "did you mean".
- The "learning" is only the last 5 jobs picked from the dropdown in that browser. Jobs filled in by typing don't count.
- Dashboard shows stale jobs as "1401d over".
- Nothing was lost: Plan My Week, Log Time and My Items came back as Plan for me, "Already done" and My items.

**Could add, using data we already have (best value first)**
1. Fix the four quick issues above, and add "did you mean" when the job is a guess.
2. **Typing that learns from logged time** (~48k entries). Rank jobs by what this person logged in the last 30 days. Learn that "amends" on a job usually means its Revisions item. Default the hours to the person's usual length for that item.
3. **Missing-time nudge:** "You logged 3h of 8h yesterday. Log the 2h Animation on 2164?" (scheduled against logged, one click).
4. **Burn-rate forecast:** "On current pace this goes over budget around 19 Dec."
5. **Estimates from similar past items:** "Similar Animation items took 6.5h (planned 4h, 14 jobs)", in the plan and on quotes.
6. **Who to assign:** hours per person per item type, plus free time and leave, at the top of the person picker.
7. **Invoice nudges:** "Phase complete, not invoiced"; "Quote approved, no deposit invoice".
8. **Tidy stale jobs:** "No time for 90+ days: archive?" (also removes the "1401d over" noise).
9. **Weekly job or client summary.** A template works without AI; flowing prose would need an AI API.

Everything except the prose summary can run in the browser with no AI service.

## 5. Handover readiness

- **`docs/handover/*` is out of date** (last changed 12 Nov, 242 commits ago). It says no backend, no sign-in, a public repo and a 13k-line file. The real backend doc is `docs/SETUP-AUTH.md`, which the handover README doesn't link to.
- **Missing from every doc:** `api/jobedits.js` (shared invoice state), `/api/me`, `/api/access`, `/api/boards`, `/api/happiness`, `/api/health`, `/api/team/joins`, `/api/rekey`, the `app-state` branch and `middleware.js`.
- **Env vars missing:** `APP_ORIGIN`, `DATA_BRANCH`. There's no single table of Vercel and GitHub secrets.
- **SETUP-AUTH contradicts itself after the move to a private repo:**
  - It still says "public branch, no token needed".
  - It still gives raw-URL checks and a local testing path that a private repo breaks.
  - It lists boards as per-browser, but they are shared.
- **108 browser-storage keys; 41 documented, 12 exported.** Leave, soft bookings, rate cards, time corrections, job templates, teams, company settings, Xero account maps and the invoice/PO/credit-note counters live only in one browser. Two browsers can issue the same PO or credit-note number.
- **Code shape:**
  - 38,437 lines in one file, with 140 named style/script layers.
  - 172 functions are wrapped by later layers, some up to 10 times (`renderSettings`, `openJobDetail`).
  - 2,858 `!important`, about 308 unused CSS classes and 29 unused functions.
  - Rebuild from behaviour, not from the first definition of anything.
- **Hard-coded values:**
  - The repo name, site URL and Streamtime account.
  - Ronan as the fallback identity.
  - Real client names in the Business WIP board template.
  - The GST number and the accounts email.
- **Outside services:**
  - **Vercel Hobby** isn't for commercial use. It pauses at limits. On a private repo it blocks deploys by unknown authors, so Razor's commits won't deploy without a Pro team.
  - **GitHub API:** 5,000 requests an hour for everything. If `GITHUB_STATE_TOKEN` is revoked, nobody can sign in.
  - **Tests:** no CI runs them. The front end and the Python sync are essentially untested.

**What Razor should know first**
1. SETUP-AUTH.md is the real backend doc.
2. GitHub branches are the database.
3. Rebuild from behaviour.
4. Collect browser-only data per person before cutover.
5. Check the Actions minutes and the Vercel plan.
6. Turn the hard-coded values into config.
7. The keys were rotated on 10 Dec and are in the owner's Keychain. Older history can't be decrypted.
8. Migrate from the Streamtime API, not the JSON export.

---
Working files for each audit (screenshots, measurements, scripts): `/private/tmp/claude-502/s/834230720407/scratchpad/audit-{sec,err,vis,des,smart,hand}/` (temporary).
