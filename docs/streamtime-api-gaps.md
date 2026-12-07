# Streamtime API: what Rosella pulls, what it could pull, and a plan

8 Dec 2026. Read-only research. Nothing in Streamtime was created, changed or deleted.

## How this was checked

- **Code read:** `scripts/streamtime_sync.py`, `scripts/streamtime_fast_sync.py`, `scripts/logged_times_sweep.py`, `scripts/jobs_slim.py`, `scripts/record_slim.py`, `api/data/[file].js`, `lib/perms.js`, and the Streamtime loader in `index.html` (`initStreamtime`, `_mapStJob`, `_mapStCompany`).
- **Streamtime's own spec:** the old Postman page now only says the docs have moved to Swagger. Two public OpenAPI files were read (no key needed):
  - `https://api.streamtime.net/v1/swagger.json` (60 paths)
  - `https://api.streamtime.net/swagger.json` (59 paths, servers point at `https://api.streamtime.net/v2`). This is the newer version. It adds named search views, typed search results and `/rate_cards/{id}/rates`.
- **Live probing:** 87 paced requests through `scripts/reconcile_streamtime.py`, one to three records per shape, field names and types only. All were GET, except POST to `/v1/search`. One 429 was hit and waited out.
- **Not done on purpose:** no POST to `/v2/search`, `/report` or `/grouped_search` (the rule allows POST only to `/v1/search`), so those are described from the spec only. No PDF downloads.

Field lists below show names and types only.

---

## (a) What Rosella pulls today

The browser never calls Streamtime. A scheduled sync writes JSON files to the `streamtime-data` branch; `/api/data/<file>.json` serves them to signed-in people (money files need `viewFinancials`).

| Streamtime call | File | Fields the front end uses | Notes |
|---|---|---|---|
| `POST /v1/search?search_view=7` (jobs, all four statuses, `additionalData: ["company"]`) | `jobs.json` | `id`, `number`, `name`, `isBillable`, `jobStatus.name`, `company.name`, `jobLabels[].name`, `users[].id`, `estimatedStartDate`, `estimatedEndDate`, `purchaseOrderNumber`, `budget`, `finalBudget`, `totalPlannedMinutes`, `totalLoggedMinutes`, `totalPlannedTimeExTax`, `totalLoggedTimeExTax`, `totalLoggedExpensesExTax`, `totalPlannedExpensesExTax`, `totalIssuedInvoicesExTax`, `totalPaidInvoicesExTax`, `totalAwaitingPaymentInvoicesExTax` | `jobs_slim.py` drops everything else (job lead, contact, rate card, branch, created/completed/archived dates, cost totals, draft-invoice and approved-quote totals). |
| `GET {tenant}/api/v1/jobs/{id}/job_phases` and `/job_items` (per job, backfilled) | inside `jobs.json` (`phases`, `looseItems`) | Phase: `id`, `name`. Item: `id`, `name`, `description`, `sellRate`, `totalPlannedMinutes`, `totalLoggedMinutes`, `jobItemStatus.name`, `estimatedStartDate`, `estimatedEndDate`, `earliestStartDate`, `latestEndDate`, sub-item counts | Dropped: `isBillable`, `costingMethod`, `timeAllocationMethod`, `masterJobItemId`, `orderId`, `completedDate`, logged cost, and **`jobCurrencyTotalAmountInvoicedExTax`** (invoiced per item). |
| `POST /v1/search?search_view=8` (logged time: sweep, recent window, 13-month archive pass) | `logged_times.json` | `id`, `userId`, `date`, `minutes`, `notes`, `scheduleNotes`, `itemName`, `totalExTax`, `completedDatetime`, `loggedTimeStatus.name`, `job.{id,number,name,isBillable}`, `jobItemUser.jobItemId` | Dropped: `private`, `totalCostExTax`, `cost`, `jobItemUser.id`. |
| `POST /v1/search?search_view=8`, query `logged_time_status = 1` | `scheduled_todos.json` | `id`, `userId`, `date`, `minutes`, `notes`, `scheduleNotes`, `itemName`, `jobItemId`, `jobId`, `jobNumber`, `jobName`, `isBillable` | Scheduled (not yet logged) To Dos. Also refreshed by the 15-minute fast sync. |
| `POST /v1/search?search_view=9` (logged expenses, all statuses) | `expenses.json` | `id`, `jobId`/`jobNumber`, `date`, `itemName`, `description`, `loggedExpenseStatus`, `supplierCompanyName`, `purchaseOrderNumber`, `costRate`, `quantity`, `markup`, `totalCost`, `totalExTax`, `reference` | `totalAmountInvoicedExTax` is in the file already but nothing reads it. `purchaseOrderId`, `type`, `itemPricingMethodId`, supplier contact are also unused. |
| `POST /v1/search?search_view=10` (quotes, all statuses) | `quotes.json` | `id`, `jobId`/`jobNumber`, `company`, `quoteName`, `quoteNumber`, `quoteStatus`, `quoteDate`, `approvedDate`, `sentDate`, `discount`, `totalAmountExTax`, `totalAmountIncTax` | Unused: `approvedBy`, `sentTo`, `labels`, `currencyCode`. No line items. |
| `POST /v1/search?search_view=11` (invoices, all statuses) | `invoices.json` | `id`, `jobId`, `company.name`, `name`, `number`, `reference`, `invoiceStatus.name`, `invoiceDate`, `dueDate`, `paidDate`, `sentDate`, `discount`, `totalAmountExTax`, `totalAmountIncTax`, `amountPaidIncTax`, `balance` | Unused or dropped: `invoiceType`, `instalment`, `sentTo`, `invoiceLabels`, `currencyCode`, `exchangeRate`, external (Xero) ids. No line items, no payments. |
| `POST /v1/search?search_view=12` | `companies.json` | `id`, `name`, `physicalAddress`/`postalAddress`, `websiteAddress`, `phone1`/`phone2` | Unused: `rateCardId`, `rateCardName`, `branchId`, `branchName`, `companyStatus`, `companyLabels`, `taxNumber`, `companyLeadUserId`, `notes`. |
| `POST /v1/search?search_view=13` | `contacts.json` | `id`, `companyId`, `firstName`, `lastName`, `email`, `phoneNumber`, `position`, `contactStatus.name`, `active` | Unused: `contactLabels`, `notes`. |
| `POST /v1/search?search_view=17` (job item users, In Play and Paused jobs) | `job_assignments.json` | `jobItemId`, `userId`, `jobItemUserStatus`, `totalPlannedMinutes`, `totalLoggedMinutes`, `earliestStartDate`, `latestEndDate` | Unused: `sellRate`, `totalIncompleteMinutes`, sell totals, `completedDate`. |
| `POST /v1/search?search_view=18` | `milestones.json` | `id`, `jobId`, `name`, `date` | |
| `GET /v1/users` | `users.json` | `id`, `firstName`, `lastName`, `displayName`, `email`, `userStatus.name`, `hoursWorkedMonday..Friday`, `billableRate`, `costRate`, `role.name` | Unused: `branch`, `jobTitle`, `phoneNumber`, `imageURL`, weekend hours, `labels`. |
| `GET /v1/roles` | `roles.json` | none | Synced, never loaded by the front end. |
| `GET /v1/branches` | `branches.json` | none | Synced, never loaded. |
| `GET /v1/rate_cards` | `rate_cards.json` | none | Synced, never loaded. Only `id`, `name`, `currency`: **no rates**. Rosella's own rate cards live in `cc_rate_cards` in the browser. |
| `GET /v1/organisation` | `organisation.json` | none | Synced, never loaded. The live call returns `name`, `domain`, `currency{id,name,symbol}`, `address`, `country{id,name}`. (The November review found this file empty; the endpoint answers now.) |

---

## (b) Available in the API but not pulled

Effort: S = a sync change plus a small front-end read. M = new file, joins, some UI. L = new screens or a new sync pattern.

### Invoicing detail (the main gap)

| Resource | Key fields | How to fetch | What it enables | Effort |
|---|---|---|---|---|
| **Invoiced amount per job item** | `jobCurrencyTotalAmountInvoicedExTax` on every job item. v2 also splits it into `jobCurrencyTotalDraftInvoicesExTax`, `...AwaitingPaymentInvoicesExTax`, `...PaidInvoicesExTax`, `...IssuedInvoicesExTax` | Already in the `/jobs/{id}/job_items` response the sync fetches; `jobs_slim.py` drops it. Bulk alternative: `search_view=16` (job items, verified). The draft/issued/paid split needs `GET /v2/job_items/{id}` (verified) or the v2 search | "Invoiced" and "left to invoice" on each plan line in the job panel | S (total), M (split) |
| **Job item to invoice line links** | `id`, `jobItemId`, `invoiceLineItemId`, `totalAmountExTax` | `search_view=28` in bulk; filters `job_id`, `job_item_id`, `invoice_id`, `invoice_line_item_id` all verified. Or per invoice: `GET /invoices/{id}/tracked_line_items` | Which invoice (and which line) billed each item, and for how much. A per-item invoice history | M |
| **Expense to invoice line links** | `id`, `loggedExpenseId`, `invoiceLineItemId`, `totalAmountExTax` | `search_view=29` in bulk, or `tracked_line_items` per invoice | Which invoice billed each expense | M |
| **Invoiced amount per expense** | `totalAmountInvoicedExTax`, `jobCurrencyTotalAmountInvoicedExTax` | Already in `expenses.json` (view 9). Filters `invoiced_ex_tax`, `invoiced_percentage`, `invoiced_balance_remaining`, `billed_status` exist | "Invoiced / not invoiced" per expense with no sync change | S (front end only) |
| **Quote line to invoice line links** | `id`, `quoteLineItemId`, `invoiceLineItemId`, `totalAmountExTax` | `search_view=25`, or `tracked_line_items` on a quote or invoice | How much of each quote line has been invoiced (invoice-from-quote progress) | M |
| **Invoice line items** | `id`, `invoiceId`, `active`, `name`, `description`, `accountCode`, `quantity` (string), `unitRate`, `totalAmountExTax`, `orderId`, `taxName`, `taxRate`, `externalTaxRateId` | `search_view=14` in bulk (verified), or `GET /invoices/{id}/invoice_line_items`. The v2 setup also lists a `line_item_is_heading` filter | Read-only line view of Streamtime invoices; account codes and tax per line for the Xero work | M |
| **Quote line items** | same shape with `quoteId` | `search_view=15`, or `GET /quotes/{id}/quote_line_items` | Read-only line view of Streamtime quotes | M |
| **Quote to plan links** | `jobItemId`/`loggedExpenseId`, `quoteLineItemId` | `search_view=26` and `27` | Which plan items and expenses a quote line came from | S once lines exist |
| **Invoice payments** | `id`, `invoiceId`, `paymentDate`, `notes`, `amountPaidIncTax` | `GET /invoices/{id}/invoice_payments` (per invoice only; no bulk view found) | Part-payment history with dates | M (one call per invoice with a balance) |
| **Time on an invoice (billed flag)** | No field on the record. The filter `billed_status` ("is on an invoice, including draft") and the number filter `invoiced_ex_tax` work on view 8. View 8 statistics return `billedTotalMinutes`, `unBilledTotalMinutes`, `billedTotalExTax`, `unBilledTotalExTax` for any query | Run view 8 with `billed_status = "true"` (plus the all-statuses job filter) and store the ids; or one statistics-only call per job or person | Billed vs unbilled time per person and per job. Enough for "per person's time invoiced" as a flag plus sell value (`totalExTax`) | M |
| Job-level invoice totals | `totalInvoicedExTax`, `totalDraftInvoicesExTax`, `totalApprovedQuoteExTax` | Already on view 7; dropped by `jobs_slim.py` | Draft invoices and approved-quote value on the job header | S |

### Company settings, branches, rates

| Resource | Key fields | How to fetch | What it enables | Effort |
|---|---|---|---|---|
| **Branches (legal entities)** | v1: `id`, `name`, `externalName`, `taxNumber`, `address`, `active`. v2 adds `addressLine1..3`, `addressCity`, `addressRegion`, `addressPostCode`, `addressCountryName`, `phoneNumber`, `email`, `websiteAddress`, `registrationNumber` | `GET /v2/branches` (verified with the same key). v1 version is already in `branches.json` | Seed a Company settings page: trading name, external name, tax number, structured address, phone, email, website, registration number, per entity | S |
| **Organisation** | `name`, `domain`, `currency{id,name,symbol}`, `address`, `country{id,name}` | `GET /v1/organisation` (already synced) | Workspace name, home currency and country defaults | S |
| Which entity a job, client or person belongs to | Job: `branch{...}` (v1) / `branchId` (v2). Company: `branchId`, `branchName`. User: `branch{...}` | Already returned by views 7 and 12 and `/users`; dropped or unused | Right entity, tax number and address on each quote and invoice | S |
| **Rate card rates** | `rateCard{id,name,currency,archived,isStandard}`, `masterItems[{id,name,costingMethod{id,name},rate}]`, `masterExpenses[{id,name,itemPricingMethod{id,name},rate}]`, `roles[{id,name,rate}]` | `GET /v2/rate_cards/{id}/rates` (verified; v1 returns 404 for this path). One call per rate card. The spec says it needs the job-financials permission | Seed Rosella's rate cards from Streamtime: item rates, expense rates and role rates per card, plus which card is standard | M |
| Rate card per client and per job | Company: `rateCardId`, `rateCardName`. Job: `rateCard{id,name,currency}` | Already in `companies.json`; on view 7 but dropped | Default rate card for a client's new jobs | S |
| Roles on items | `id`, `jobItemId`, `roleId`, `active`, `jobCurrencySellRate`, `totalPlannedMinutes`, `jobCurrencyTotalPlannedTimeExTax` | `search_view=20` (verified), or `GET /job_items/{id}/job_item_roles` | Plan by role, capacity by role | M |
| Master item and expense list | names with costing/pricing method (inside rate card rates); `masterJobItemId` on items | Same call as rate card rates | A proper item catalogue instead of free text | M |

### People, clients, jobs

| Resource | Key fields | How to fetch | What it enables | Effort |
|---|---|---|---|---|
| Personal / private To Dos | `private` (bool) on every logged-time record. Filter `logged_time_personal`. Personal entries come back with `job: null` | Already in view 8; dropped by `slim()` | Show personal blocks (and hide their text from others) on the board and schedule | S |
| Calendar-created To Dos | filter `logged_time_from_calendar_integration` | view 8 query | Mark Google Calendar entries | S |
| Time cost | `totalCostExTax`, `cost` | view 8; dropped | True cost per entry instead of rate times hours | S |
| Checklists (sub items) | `id`, `jobItemId`, `jobItemSubItemStatus{id,name}`, `description`, `completedDatetime`, `completedByUserId`, `orderId` | `search_view=21` (verified), or `GET /job_items/{id}/job_item_sub_items` | Real checklist text; today only the counts arrive | M |
| Item detail | `isBillable`, `costingMethod`, `timeAllocationMethod`, `orderId`, `completedDate`, `totalIncompleteMinutes`, logged cost | Already in the job items response; dropped | Non-billable items, fixed-price items, correct order, remaining hours | S |
| Item dependencies | `id`, `parentJobItemId`, `childJobItemId`, `dependencyType`, `lagDays`, `isFloat` | `GET /jobs/{id}/job_items/dependencies` (spec only) | Timeline dependencies | M |
| Phases in bulk | `id`, `jobId`, `name`, `orderId` | `search_view=19` (verified) | Fewer per-job calls in the backfill | S |
| Job activity and comments | `id`, `activityEntryType{id,name}`, `createdUserId`, `createdDatetime`, `lastModified...`, `activityEntryParentType`, `parentEntityId`, `entityId`, `threadActivityEntryCount`, `metaData` (string) | `GET /jobs/{id}/activity_entries` (verified, per job). View 7 in v2 can also return `latestCommentActivityEntryMessage` | Job history and comments carried over | L (per job, and `metaData` needs decoding) |
| Job extras | `jobLeadUserId`, `contact`, `jobCreatedDate`, `completedDate`, `archivedDate`, `exchangeRate`, cost totals. v2 adds `jobGroupId` | view 7; dropped | Job lead, client contact on the job, real completed date, cost without recomputing | S |
| Job groups (retainers) | group, period, statistics | v2 search views `job_groups`, `job_group_periods` (spec only) | Retainer periods | L |
| Purchase orders | `id`, `number`, `sentByUserId`, `sentDatetime`, `requiredDate`, `paidDate`, totals inc tax, amount paid; lines share the invoice-line shape with `purchaseOrderId` | Expense records with `type = "Purchase Order"` (filter `expense_type` verified) then `GET /logged_expenses/{id}/purchase_order` and `/purchase_order_line_items` (both verified) | Read-only supplier POs with sent and paid state | M |
| Company addresses | `id`, `line1..3`, `city`, `region`, `countryName`, `postCode` | `GET /companies/{id}/addresses` (verified; returns several) | Billing vs delivery address choice | M (per company) |
| Company fields | `taxNumber`, `companyStatus`, `companyLabels`, `companyLeadUserId`, `notes` | Already in `companies.json` | Client tax number on invoices, archived clients, client lead | S |
| Master label lists | `id`, `name`, `labelType{id,name}`; types 1 to 8 = job, quote, invoice, expense, company, contact, user, job group | `GET /labels?label_type_id=N` (verified for jobs) | Full label pickers, including labels not yet used | S |
| User fields | `jobTitle`, `phoneNumber`, `imageURL`, `branch`, weekend hours, `labels` | Already in `users.json` | Avatars, job titles, weekend capacity | S |
| Xero link fields | Invoice: `externalAccountingPlatformId/Name`, `externalInvoiceId`. Lines: `accountCode`, `taxName`, `taxRate`, `externalTaxRateId`. Expense: `externalId`, `externalCopyDatetime`. Filters `sent_to_external_platform`, `e_invoice_status` | Header fields are on views 9 and 11 but removed by `record_slim.py`; line fields need the line views | "Sent to Xero" state, Xero deep link, account codes and tax rates actually in use | S (headers), M (lines) |
| Rendered documents | HTML or PDF of a quote or invoice | `GET /invoices/{id}/html`, `/pdf`, `/quotes/{id}/html`, `/pdf` | An exact copy of what the client received | M |
| Aggregates | grouped totals with optional time breakdown | `POST /report`, `GET /report/setup` (spec only, not called) | Cheap cross-checks for the reconciliation script | M |

---

## (c) Confirmed not available through the API

| Wanted | Result | How it was checked |
|---|---|---|
| Default terms and conditions text, invoice payment details (bank account), payment terms (days), reply-to addresses, email templates, document numbering sequences | **No structured endpoint or field.** | Not in either OpenAPI file (searched all paths and schemas). `GET /v1/settings` and `/v1/email_templates` return 404. `Organisation` and `Branch` carry none of these. One invoice's HTML was fetched and checked for word presence only: it contains terms and bank/account wording, so this text exists only inside rendered documents. |
| Tax rate list | **No endpoint.** Rates appear only on line items (`taxName`, `taxRate`, `externalTaxRateId`). | Not in the spec; `GET /v1/tax_rates` returns 404. |
| Which invoice or invoice line a given time entry is on | **Not exposed.** Only a yes/no (`billed_status`) and the billed sell value. | The link views cover job items (28), expenses (29) and quote lines (25) only. `tracked_line_items` returns those three groups and nothing for time. The logged-time record has no invoice field in v1 or v2. |
| Invoiced amount per person per item | **No field.** `JobItemUser` has planned and logged totals only. It has to be derived from billed time entries. | Spec and live view 17 record. |
| Files and attachments | **No endpoint.** | Not in the spec; `GET /v1/jobs/{id}/files` returns 404. |
| Job status list, standalone purchase order list | **No endpoint.** Statuses come embedded as `{id,name}`; POs hang off expenses. | `GET /v1/job_statuses` and `/v1/purchase_orders` return 404; not in the spec. |
| Paused To Dos (soft bookings) as a status | **Not a status.** The `logged_time_status` filter lists only Logged and Scheduled. | v2 `GET /search/setup?search_view=time`. Whether another field marks a paused To Do is unverified. |
| Leave, public holidays, non-working days; notifications; Priorities boards | **Not in the API.** | Not in either spec. Not probed further. |
| Rate card rates on v1 | **v2 only.** | `GET /v1/rate_cards/{id}/rates` returns 404; the v2 path works. |

### Not verified

- `POST /v2/search` with named views was not called. The typed results in the v2 spec (for example each link row returned together with its invoice and job) are from the spec only. The numeric v1 views 14, 15, 16, 19, 20, 21, 22, 25, 26, 27, 28 and 29 were each verified with one record.
- Views 1 to 6, 23, 24 and 30 return 422 on an empty query. The numeric id for purchase order lines and job groups was not found.
- v2 is described as beta in Streamtime's help centre. Field names differ from v1 in places (`createdUserId` instead of `createdUser`, `companyId` instead of a nested `company`).
- Whether credit notes appear in view 11 under a different `invoiceType` was not checked.
- Whether `billed_status` is true for time on an invoice that was later deleted, and whether fixed-price items ever mark their time as billed, was not checked. Billed time does exist in this account.
- The content of `metaData` on activity entries was not read.
- `/rate_cards/{id}/rates` was read for one card only; the spec says it needs the job-financials permission, which the current key has.

---

## (d) Plan, in priority order

1. **Invoiced per job item (S).** Keep `jobCurrencyTotalAmountInvoicedExTax` in `jobs_slim.py` (`ITEM_SCALARS`) and show "invoiced" and "left to invoice" on each plan line. No new requests: the sync already downloads the field. Also keep the job-level `totalInvoicedExTax` and `totalDraftInvoicesExTax`.
2. **Invoiced per expense (S).** Read `totalAmountInvoicedExTax` from `expenses.json`, which is already there. Front-end change only.
3. **Company settings from branches (S).** Switch the branches call to `GET /v2/branches`, load `branches.json` and `organisation.json` in the front end, and use them to pre-fill a Company settings page per legal entity: name, external name, tax number, structured address, phone, email, website, registration number, currency, country. Terms and conditions, payment details, payment terms, reply-to and numbering are not in the API: add them as Rosella-owned fields on the same page and type them in once. Keep `branchId` on jobs and companies so documents pick the right entity.
4. **Rate cards (M).** After `GET /rate_cards`, call `GET /v2/rate_cards/{id}/rates` once per card (only a few cards exist, so a few extra requests, hourly or daily). Save to `rate_cards.json` (already gated by `viewFinancials`). Offer "import from Streamtime" into Rosella's rate cards, and use `rateCardId` on companies and jobs for the default card.
5. **Invoice line links (M).** New file `invoice_links.json` from `search_view=28` (job item to invoice line) and `29` (expense to invoice line), plus `invoice_lines.json` from `search_view=14`. Three bulk views, paged like the others. Size them first with a `limit: 1` call and read `statistics.matchedRecords`, and slim to ids and amounts. This gives per-item and per-expense invoice history ("billed on invoice N, line X, amount Y") and a read-only line view for Streamtime invoices.
6. **Billed time per person (M).** Add a pass over view 8 with `billed_status = "true"` and the all-statuses job filter, storing only ids, and set an `invoiced` flag on entries in `logged_times.json`. Per-person and per-item invoiced time then comes from summing `totalExTax` over flagged entries. Because this is a second walk of a large view, run it at the archive-sweep pace rather than hourly, and check the rate-limit budget first. The specific invoice for a time entry cannot be had from the API; where needed, infer it through the item's links from step 5.
7. **Quote lines and quote-to-invoice progress (M).** `search_view=15`, `25`, and `26`/`27` when needed.
8. **Small keeps (S each).** `private` on logged time; `totalCostExTax` on logged time; item `isBillable`, `orderId`, `completedDate`; job `jobLeadUserId`, `contact`, `completedDate`; Xero header fields (`externalInvoiceId`, platform name) for a "sent to Xero" badge; master labels.
9. **Roles on items and checklists (M).** `search_view=20` and `21`, filtered to live jobs like view 17.
10. **Invoice payments and purchase orders (M).** Per-record calls, so limit to invoices with a balance and expenses of type Purchase Order, and cache.
11. **Activity and comments (L).** Per job, live jobs only, after decoding `metaData`.

### Before building

- Every new bulk view adds requests to a sync that already hits 429s. Measure each view's record count first and add the slowest ones on a daily cycle, not hourly.
- Decide whether to move the sync to v2. It has the richer fields (branch details, rate card rates, invoice-status split per item, typed link results) but is beta and renames fields, so a mixed approach (v1 search, v2 for `/branches`, `/rate_cards/{id}/rates`) is the lower-risk start.
- New money files (`invoice_links.json`, `invoice_lines.json`) must be added to `FINANCIAL_FILES` in `lib/perms.js`.
