# Dr.Ease v4: customer flows to borrow for Auralis customer pages

Snapshot (read-only, local checkouts, 2026-11-28): `drease-v4-frontend` @ `d476e54b5` and `drease-v4-backend` @ `8f101b1c4` (both on branch `fix/sco-uiux-r2`). Line numbers refer to these commits.
This file builds on `feature-comparison-customers.md` and `feature-comparison-operations.md` and does not repeat their parity verdicts. It covers how staff use these features day to day and what the profile page shows.

---

## 1. Staff operations across the customer lifecycle

### 1a. "Contracts": value a customer holds with the business

Dr.Ease keeps six separate stored-value instruments. All of them are shown on the profile and all are spent at the same till.

- **Courses / packages (คอร์ส)**: a purchased bundle of sessions or items with a balance per item.
  - Row fields: `total`, `remaining`, `status`, `is_buffet` + `buffet_limit` (unlimited or capped), `start_date`, `due_date` (`drease-v4-backend/internal/controller/coursebought/types.go:15-25`). Each course line has `per_course`, `total`, `remaining`, `use_qty`, and stock-unit conversion (`types.go:30-49`).
  - The profile summary works out remaining sessions per course and subtracts sessions already shared out to other customers (`drease-v4-backend/internal/controller/customerprofile/repo.go:107-145`, `handler.go:115-145`).
  - **Usage** is recorded with `POST /v3/course-bought/deduct`. It requires an `Idempotency-Key`. The body takes items × quantity, a use date, a visit ref, branch, material replacements and option picks, plus **per-item staff fees** (`user_id`, compensation type, manual amount or % with a reason) (`coursebought/handler.go:216-256`, `:374-392`; router `drease-v4-backend/internal/router/router.go:1607`).
  - A usage can be voided, with or without restoring the entitlement and stock (`router.go:1617`; `types.go:55-78`). Staff can also close a course early (`router.go:1612`), edit its items (`:1611`) or swap its medication (`:1609`).
  - On the frontend, one ledger per course does it all: balance, expiry countdown, [ตัดใช้] (use) and [แชร์] (share) buttons, item list, and usage history showing date, time and who did it (`drease-v4-frontend/src/shared/components/course/CourseLedgerModal.tsx:45-53`). The deduct modal lets staff pick several items, a quantity per item, and several fee earners per item (`DeductCourseModal.tsx:51-56`). It is blocked until a procedure consent exists where one is required (`DeductCourseModal.tsx:905-912`).
  - **Sharing** sends sessions to another customer, such as a family member. A code is minted and redeemed, or an entitlement is created and can be revoked (`router.go:1676-1684`). Received shares get their own profile card (`CustomerProfilePanel.tsx:2040`).
  - **Expiring courses**: `GET /v3/course-bought/expiring?days=N` returns active courses with value left and computes the prorated `remaining_value`. This supports the Thai consumer-protection (OCPB) rule: warn at least 7 days before expiry, then refund or settle (`coursebought/handler.go:625-634`).
- **Deposits (มัดจำ)**: lots with an expiry date and an append-only ledger. They are applied nearest-expiry first (FIFO) and can be refunded (`drease-v4-backend/internal/controller/deposit/handler.go:1-4`, `:438-439`; routes `router.go:2027-2040`). A booking request can require a deposit through a policy, and the deposit can be refunded if the booking falls through (`router.go:1285`, `:1308`). When the clinic restricts use to the purchase branch, only that branch's balance can be spent (`deposit/handler.go:207-212`).
- **Gift cards (บัตรกำนัล)**: bought at checkout, then redeemable, shareable and transferable between customers, with a transaction ledger (`router.go:1861-1909`).
- **Stored value / cash coupon (wallet)**: purchase, balance, ledger and reversal (`router.go:1918-1924`). The profile summary still returns `coupon_available:false` (`customerprofile/handler.go:194-199`).
- **Loyalty points (แต้มสะสม)**: a policy, a balance per customer, and a manual adjust that checks the expected balance before it applies (`router.go:1879-1882`, `:2055`).
- **Membership tier**: silver → gold → platinum → black, based on **lifetime spend**. The tier is **never demoted**, so it is stored on the patient rather than recomputed. Promotion happens inside `POST /v3/checkout` when a bill is fully paid. The clinic can rename the tier labels (`drease-v4-backend/internal/controller/tier/handler.go:1-15`, `tier/repo.go:59-95`). Staff can also set a tier by hand (`router.go:1889`).
- **Consents**:
  - Procedure/bill consent: an append-only frozen text with a SHA-256 hash and a signature. It is bound to a bill (signed after payment) or to a visit (signed before an invasive procedure) (`drease-v4-backend/internal/controller/consent/service.go:1-8`, `types.go:14-16`; `router.go:2428`).
  - PDPA data-use consent: a link or an in-person signature, with a PDF and a downloadable signature (`router.go:2406-2423`).

### 1b. Service delivery: check-in, treatment, checkout

- **Arrival / check-in**: kiosk self check-in against today's bookings (`router.go:649-650`). Staff can create walk-ins (`router.go:1941-1944`). External bookings can be checked in (`router.go:1795`).
- **Queue board (kanban)**: `wait → active → pay → done` (`drease-v4-frontend/src/features/queue/data.ts:21`). The flow is wait → call into room → open treatment record → finish → pay at `/checkout` (`features/queue/pages/QueuePage.tsx:56-61`).
  - A card reaches `done` only through payment or a course deduction. It cannot be dragged there (`QueuePage.tsx:156-158`).
  - Each card shows: service(s), doctor, room, branch, the selected courses, `has_usable_course`, booking price, bill net and amount paid, allergy, confirm status, `queued_at`, `started_at`, `finished_at`, and `completion_kind` (course or no_charge) (`src/services/queueService.ts:47-103`).
  - Other routes: queue transition, timeline edit, close-without-charge (`router.go:1927-1933`).
- **Appointments**: a booking group can hold several services, with doctor/room/assistant slots, a reassign action and a cancellation policy (`router.go:1999-2010`). Reminders run as automated sweeps (`router.go:1965`). The profile has two buttons: "my appointments" and "book" (`CustomerProfilePanel.tsx:1550-1560`).
- **Treatment record (clinical)**:
  - Open a visit (VN), SOAP notes, advice, amend, sign, PDF (`router.go:2214-2238`).
  - Before/after photos with notes and pins (`router.go:2195-2213`), plus a gallery button on the profile (`CustomerProfilePanel.tsx:1586-1610`).
  - Follow-up slots from a visit (`router.go:2240`).
- **Materials used**: each usage records drug/supply lots, quantities and lot expiry (`customerprofile/repo.go:271-282`, `GET /v3/course-usages/:id/materials` `router.go:1637`). The timeline opens this through a "materials" button (`CustomerProfilePanel.tsx:2244-2266`).
- **Staff assignment and pay**: fee earners per used item (doctor fee or assistant "ค่ามือ") are chosen when a course is used, using a matrix formula or a manual amount (`DeductCourseModal.tsx:51-58`, `:183-184`). Several sellers can share one sold line for commission, tracked in satang, with the remainder reported as "no seller" (`drease-v4-frontend/src/shared/billing/courseSellers.ts:1-6`). There is a sales-commission rules API (`router.go:2164-2168`).
- **Checkout / payment**:
  - Tenders: cash, transfer, card, QR, plus direct billing, social security and health insurance (`src/features/checkout/paymentEngine.ts:51-54`). A bill can take several tender slots, each with its own EDC reference (`paymentEngine.ts:16-40`).
  - Stored value is applied before tender: deposit (`deposit_apply`), gift card (`gift_card_apply`) and points, all spent inside the checkout transaction (`features/checkout/pages/CheckoutPage.tsx:905-935`). Taking a new deposit is a separate receipt (`CheckoutPage.tsx:927-931`).
  - A partial payment leaves an **outstanding invoice**. The profile lists it, and "รับชำระ" (collect payment) reopens that invoice at the till (`CustomerProfilePanel.tsx:1214-1252`).
  - `POST /v3/checkout` is at `router.go:1237`.

### 1c. Daily workflows (what staff open each morning)

- Home goes to the first page the role can open, in this order: overview dashboard → queue → calendar → shifts → booking-central → lab follow-ups → customers → checkout → recall … (`drease-v4-frontend/src/shared/nav/homePath.ts:31-49`).
- **Overview dashboard, "today" strip**: sales, deposits, receipts, customers and appointments, compared with yesterday (`features/dashboard/components/TodaySummary.tsx:44-49`). The alert banner keys are `outstanding`, `unpaid_invoices`, `expiring_courses`, `pending_appointments`, `near_expiry`/`low_stock` (`features/dashboard/components/AlertsBanner.tsx:16-27`).
- **Queue board**: today's arrivals by state (above).
- **Booking central (ศูนย์นัดหมาย)**: the plan for *tomorrow*. It has a provider × time grid, a "ต้องจัดการ" (needs action) list where each row has an owner (claim/release), contact logs, move requests, and read-only report panels (`features/booking-central/pages/BookingCentralPage.tsx:4-15`; `router.go:1276-1280`).
- **Follow-ups (ติดตามลูกค้า)**: a post-treatment task board with status tabs and KPI counts, overdue derived from the due date, and priority (`features/followup/pages/FollowupPage.tsx:46-50`).
  - Row fields: who, tel, doctor, procedure, status `pending|unreachable|done|cancelled`, due date and time, assignee, last outcome/channel/note/severity, next appointment, whether booked (`drease-v4-backend/internal/controller/followup/types.go`, ListRow).
  - Tasks can be created from a visit (`router.go:2150-2156`).
- **Recall / retention**:
  - Audience filters: `last_visit_days`, `birth_month`, age, gender, nationality, `course_remain`, `service`, `bought_item` (`drease-v4-backend/internal/controller/recallaudience/handler.go:1122`).
  - RFM segments: champions, high_spending, loyal, good, new, cheap, plus lost_* (`recallaudience/rfm.go:21-25`).
  - Automation templates include promo, birthday, win-back, course, review (`src/features/recall/components/AutomationModal.tsx:310-316`).
  - Lists move members through kanban stages (`router.go:2113-2124`). Results tracking is at `router.go:2105-2107`.
- **Customer directory tabs**: all / recall / appointed / vip / new (`features/customers/pages/CustomersPage.tsx:29-34`). The backend defines them as: recall = last visit > 60 days; vip = lifetime revenue ≥ ฿100,000; new = no paid visit yet; appointed = has a future non-cancelled appointment (`drease-v4-backend/internal/db/query/patient.sql:501-524`).
- **Expiring lists**: courses (`router.go:1621`) and deposits (`router.go:2036`). These are read-only; notifications go through recall.

---

## 2. Customer profile page (`/customers`, `CustomerProfilePanel.tsx`)

The layout is a master–detail split: a searchable list on the left and the profile on the right. The profile is a set of boxes the clinic can rearrange in Settings → UI. Box IDs: `customerList, header, wallet, courses, sharedCourses, conversation, kpis, appointments, timeline, todos, documents` (`features/customers/layout/layoutModel.ts:11`). There are no tabs. It is one scrolling page of cards, and the timeline has filter chips.

**List row** (`CustomersPage.tsx:537-560`, `:973-985`): name (nickname), HN, "last visit N days ago", an urgency dot (green ≤ 30 days, amber 31–60, red > 60, grey never; `features/customers/data.ts:186-191`), and lifetime revenue. HN is always shown, never the phone number (`CustomersPage.tsx:547-556`).

**Header bar** (two designs: a row, or a "member card" with a large photo; `CustomerProfilePanel.tsx:1621-1660`):
- Avatar (editable), full name, and tags: customer type, VIP level, recency segment (drifting > 30 days, lost > 90 days), allergy (red) (`:1418-1440`, segment logic `:1146-1164`).
- Sub-line: HN (+ old HN), gender, age, birthday, tap-to-call phone (hidden without the personal-info permission; `customerprofile/handler.go:149-153`), "member since YYYY", a "missing ID document" chip that opens the edit panel (`:1442-1490`), "transferred from branch X", and a pinned header note (`:1491-1503`).
- Member-card design only: last visit date (`:1630-1640`).
- Actions (`:1505-1610`): LINE linked / not linked (pair by QR), customer info (expands the full record inline below the bar), my appointments, book appointment, **Checkout** (the primary button; it asks which branch when that is ambiguous), gallery, open treatment record.

**Wallet card**, themed by tier (`:1751-1925`): deposit balance (+ "held at other branch"), gift card balance (+ elsewhere), points (editable by people with the right permission; "scheme off" when the policy is inactive), the gift card expiring next, and actions to buy a gift card (goes through checkout), send a gift card to a friend, and get the referral link.

**Courses card** (`:1926-2036`): "N courses" (counts courses, not summed sessions; `:1928-1930`), search, and one row per course with a remaining badge (warn at ≤ 1, ∞ for buffet), name, "until date / expired / used up / closed", used count, and a chevron that opens the ledger. Finished courses fold away. 10 rows per page.

**Shared-to-me courses** (`:2040-2082`): shown only when there are any. From whom, due date, remaining/total.

**Conversation card** (`:2091-2110`): latest message, a LINE/WhatsApp composer, and "open chat" for the full cross-channel timeline.

**Appointments** (`:2113`): open bookings from the external Zkin channel only. Native appointments are on `/customer-appointments/:hn`.

**KPI strip** (`:2116-2151`): LTV (+ "since YYYY"), average order value (AOV) (+ "from N visits"), visit count, frequency ("~N days per visit").

**Service-history timeline** (`:2154-2273`): filter chips All / Served / Redeemed / Bought (`:351-368`). Month headings. Each row shows a type tag (buy, use, top-up, deposit, refund, quotation, payment), detail, the purchase or usage branch, date, a signed amount, and a materials/receipt detail button. 50 rows from the backend (`customerprofile/repo.go:176-276`). Medical events are deliberately left out (`handler.go:205-207`).

**To-chase card** (shown only when there is something; `:2293-2397`): outstanding invoices (amount owed, "paid X of Y", [collect] and [open]), courses expiring within 60 days that still have sessions ([renew]) (`:1255-1278`), and unanswered quotations ([open]). The title is built from what is in it, e.g. "ค้างชำระ ฿750 · ใบเสนอราคา 1" (owed ฿750 · 1 quotation). It is derived, not stored (`:1166-1172`).

**Documents card** (`:2402-2592`): receipts, invoices, tax invoices, quotations and course-usage slips in one list, with search by number or date, kind filters, cancelled items, and a "+ quotation" button.

**Registration / edit form** (`src/shared/patient/AddCustomerModal.tsx`): basic section (title, name, nickname, tel, email, birthdate, gender, drug allergy, congenital disease; `:1535-1595`), **lead-source chips** (optional; staff can add or edit the taxonomy in place; `:1596-1630`), **customer type**, **referrer (another customer)** (`:1631-1639`). An optional section, folded by default, holds EN names, address, emergency contact, blood group, food allergy, pregnancy, surgery, treatment-right alert, insurance, nationality, marital status, note (`:1642-1757`). A corporate section holds organisation, department, employee code (`:1760-1790`).

---

## 3. Customer value signals

| Signal | How it is computed / shown | Evidence |
|---|---|---|
| Lifetime spend (LTV) | Sum of paid receipts minus corrections, plus internal credit; excludes voided receipts; covers all of the customer's linked HNs ("family") | `drease-v4-backend/internal/db/query/customer_profile.sql:55-72` |
| Visit count / first / last visit | Count, min and max of non-voided receipt dates | same `:59-62` |
| AOV, frequency | LTV ÷ visits (backend); days between first and last visit ÷ (visits − 1) (frontend) | `customerprofile/handler.go:110-114`; `CustomerProfilePanel.tsx:1116-1119` |
| Next appointment | Earliest non-cancelled future appointment | `customer_profile.sql:74-80` |
| Recency segment | Not seen in > 30 days = drifting, > 90 days = lost (same thresholds as the analytics page); directory recall tab > 60 days | `CustomerProfilePanel.tsx:1146-1164`; `patient.sql:503-507` |
| Outstanding balance | Invoices with money still owed, per branch, with "owed elsewhere" | `CustomerProfilePanel.tsx:1208-1250`, `:1308` |
| Stored value held | Deposit / gift card / points, scoped by branch | `:1751-1925` |
| Tier | Lifetime-spend thresholds, never demoted, promoted at checkout | `tier/handler.go:1-15` |
| VIP (directory) | Revenue ≥ ฿100k, hard-coded | `patient.sql:508-512` |
| Customer type | Taxonomy the clinic defines (CRUD) | `router.go:3162-3164` |
| Lead source | Taxonomy (settings CRUD), chosen at registration; feeds the acquisition/CAC report | `router.go:2933-2935`, `:3161`; `AddCustomerModal.tsx:1596-1598` |
| Referrer | A customer → customer link on the record; plus an affiliate invite code per customer and a "who referred whom" report (no reward logic) | `CustomerReferrerField.tsx`; `drease-v4-backend/internal/controller/affiliate/handler.go:1-22`; `router.go:1327-1332` |
| RFM segment | Champions … lost_cheap, used as recall targets | `recallaudience/rfm.go:21-25` |
| Population analytics | Active, inactive, never visited, new per month, returning rate, acquisition mix, tenure, segments | `drease-v4-backend/internal/controller/patientoverview/types.go:26-113` |
| Cost / commission | Course cost and staff fees need finance rights; fees are recorded per usage; sellers split per line; commission rules; top-customers report | `drease-v4-frontend/DECISIONS.md:29`; `DeductCourseModal.tsx:51-58`; `courseSellers.ts:1-6`; `router.go:2164`, `:2569` |

---

## 4. What to copy, and what is clinic-specific

### Copy (fits villa/resort + POS)
- **Profile as rearrangeable cards around one money card.** The first question at the desk is "what does this guest hold with us?" Show deposit, gift card and points together, scoped by branch/property (`CustomerProfilePanel.tsx:1741-1760`).
- **Derived "to chase" card** (outstanding bills, expiring packages, open quotes), each row with one action that goes to the till with the bill already loaded. It is not stored, so it cannot drift (`:1166-1172`, `:1210-1250`).
- **One unified business timeline** (buy / use / pay / deposit / refund / quote) with filter chips and month headings. Keep operational notes off it.
- **KPI strip**: LTV, AOV, visits, frequency, plus recency tags (drifting/lost) and the urgency dot in the list. These are cheap to compute from receipts.
- **Package/credit ledger pattern** for villa packages (e.g. "5 spa sessions", "3 nights midweek pass", F&B credit): balance, expiry countdown, use (idempotent, multi-item, with staff fee) / share / void, and history of who did what (`CourseLedgerModal.tsx:45-53`; `coursebought/handler.go:374-392`).
- **Deposits as lots** with expiry, nearest-expiry-first spending and an append-only ledger. A booking-deposit policy and refund on cancellation map directly to villa booking deposits (`deposit/handler.go:438`; `router.go:1285`, `:1308`).
- **Tiers on lifetime spend, never demoted, promoted at checkout**, with labels the business can rename (`tier/handler.go:1-15`).
- **Lead-source chips + customer type + referrer** at registration, kept optional, with the taxonomy editable in place (`AddCustomerModal.tsx:1596-1639`).
- **Daily surfaces**: today strip + alerts (outstanding, expiring packages, pending bookings), a check-in/queue board with "done only via payment or redemption", a tomorrow-planning desk with owner-claimed contact rows, and a follow-up task board with status, assignee and last outcome.
- **Directory smart tabs** (recall / upcoming stay / VIP / new) as server-side filters with the thresholds written down.
- **Multi-tender checkout** with stored value applied before tender, partial payment creating a collectable outstanding balance, and multi-seller commission split per line.
- **Recall filters**: birth month, last visit days, bought item, package remaining. Templates: birthday, win-back, review.

### Adapt
- "Visit" means *stay*: count stays and nights, not receipts. Next appointment means next arrival.
- The queue board's `wait/active/pay/done` becomes the stay lifecycle `booked → checked-in → in-house → checked-out/settled`. A guest can also be in-house across several days.
- The Dr.Ease VIP rule (≥ ฿100k hard-coded) should become a configurable tier threshold.
- Course sharing becomes "transfer a package or voucher to a companion or room-mate".

### Clinic-specific, do not copy
- Allergy, drug/food allergy, congenital disease, blood group, pregnancy, surgery, insurance/SSO tenders, treatment-right alert (`AddCustomerModal.tsx:1592-1741`). For a resort, keep only a free-text "guest preferences / dietary" note.
- OPD/SOAP visit records, signatures/amendments, vitals/labs, prescriptions, drug labels, clinical photo pins and before/after gallery (`router.go:2185-2324`).
- Procedure consents bound to a bill or visit (`consent/service.go:1-8`). A resort may need simple T&C or waiver signing at check-in instead.
- Material/lot consumption per treatment, unless spa services need stock BOMs.
- OCPB course-expiry refund duty (`coursebought/handler.go:625-634`). Check what Thai law requires for prepaid packages first; do not copy it blindly.
- Doctor-fee matrix, doctor rota and room/assistant slotting. Replace with a simple staff-commission model.
