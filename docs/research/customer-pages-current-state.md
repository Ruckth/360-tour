# Customers area: current state (2026-11-28)

What exists today for a standalone admin Customers list + profile. Read-only research on branch `perf/app-and-ci`. Line refs are `file:line`.

## TL;DR

- One reusable `customers` table already exists (POS payer profiles), with search, browse, profile, orders, history, edit, archive and a durable merge. All of it lives behind the Checkout "Customer" dialog. No admin route.
- Bookings, appointments, chats and reviews do **not** link to `customers`. They each hold their own guest name/phone/email copy. Orders link by `customerId`, but the schema says that is the payer, not the booking guest.
- A `customers` staff capability is already defined (owner + manager) but nothing uses it yet.
- The building blocks for value metrics exist (orders, booking payments, appointment revenue, costs, attribution). None are rolled up per customer except the profitability LTV over service visits.
- The admin UI is shadcn-style (Radix + Base UI + Tailwind v4) and English-only. The guest site and Commerce copy use next-intl-style messages (including Thai).

## 1. Data model

### `customers` (convex/pos/tables.ts:200-227)
- Fields: `name`, `phone`, `phoneDigits`, `email`, `emailNormalized`, `notes`, `revision`, `archivedAt`, `mergedInto/mergedAt/mergeKey/mergeReason`, `createdBy/createdAt/updatedAt` (:203-221).
- Indexes: `by_mergedInto`, `by_phoneDigits`, `by_emailNormalized`, `by_archivedAt`, plus the search index `search_name` (filter `archivedAt`) (:222-226).
- Design rule: "nothing is matched or merged by name, so two people with the same name stay two customers" (:200-202, also customerModel.ts:9-13).
- No `branchId`, tags, source, consent, birthday or address fields. The table is company-wide.
- `customerMergeJobs` (:230-239): a bounded merge queue that keeps before-snapshots and `movedOrders`.

### Tables that reference `customers` by id
| Table | Field | Index | Ref |
|---|---|---|---|
| `orders` | `customerId` ("the payer… Not the booking's guest") | `by_customerId_and_updatedAt`, `by_customerId_and_status` | pos/tables.ts:103-104, :192-193 |
| `orders` | `customerSnapshot` (frozen at pay), `amendedCustomer`, `customerRevisionAtPayment` | — | pos/tables.ts:114, :148, :154 |
| `orderCorrections` | `customerIdBefore/After` | — | pos/tables.ts:389-390 |
| `orderAudit` | `customerId` (customer_linked/unlinked) | `by_orderId_and_at` only | pos/tables.ts:445-467 |
| `appointments` | `attendeeId` (operational, packages), `reportCustomerId` (finance-verified) | `by_attendeeId_and_start`, `by_attendeeId_and_status_and_end`, `by_reportCustomerId_and_status_and_end` | services/tables.ts:153-155, :218-222 |
| `sessionGrants` (packages) | `ownerId` | **no ownerId index** (only `by_lineId_and_contentKey`) | commerce/tables.ts:126-146 |
| `grantServices` | `ownerId` | `by_ownerId_and_serviceId_and_branchId_and_usable_and_expiresAt` | commerce/tables.ts:170-174 |
| `sessionUses` | `beneficiaryId` | none on beneficiary | commerce/tables.ts:160 |
| `vouchers` | `customerId` (optional) | `by_customerId_and_status` | commerce/tables.ts:186-190 |
| `recordChanges` | `entityType:'customer'`, `entityId` | `by_entityType_and_entityId_and_recordedAt` | settings/tables.ts:12-19 |

### Guest identity held as copies (no customerId)
- **bookings** (convex/bookings/tables.ts:15-141): `guestName/guestEmail/guestPhone` plus the normalized `guestPhoneDigits/guestEmailNormalized` (:17-23), `source` channel enum (:24-33), `chatSessionId` → conversations (:34), money `total/amountPaid/amountRefunded` (:41-48), `promotion` coupon (:56-62), `marketingAttribution` (:64), `affiliateSnapshot` (:65), `adminNotes` (:108). Indexes: `by_guestPhoneDigits`, `by_guestEmailNormalized`, `by_guestPhone` and the search index `search_guestName` (:137-141). There is **no `customerId` field**.
- **bookingPayments / bookingRefunds** (bookings/tables.ts:150-211): keyed by `bookingId`. A POS settlement sets `orderId` (`by_orderId`, :176, :207).
- **appointments** (services/tables.ts:176-189): the same guest copy fields, `bookingId`, `chatSessionId` and `source`. Indexes `by_guestPhoneDigits_and_paymentStatus`, `by_guestEmailNormalized_and_paymentStatus` and the search index `search_guestName` (:235-240).
- **conversations** (messaging/tables.ts:37-171): `channel` web/whatsapp/line/facebook/instagram (:45-51), `visitorId` (external channel user id, `by_visitor` :160), `visitorName/Email/Phone`, `visitorContactApp/Handle` (:52-65), `referrer`, `marketingCapture` (:66-68). The AI booking draft holds `guestName/guestPhone` and `bookingId` (:106-127). There is no customer link.
- **leads** (messaging/tables.ts:11-24): `email` + `source` (tour_completion/chat/booking_abandonment) only.
- **reviews** (catalog/validators.ts:52-64): `authorName/City/Country`, `rating`. There is **no booking or customer link**, so reviews can't be tied to a person.

### Marketing / acquisition
- `marketingAttributionValidator` (convex/shared/marketingAttribution.ts:40-56): `first`/`last` touch (campaign, source, medium, entry, placement), the session cohort and `evidence` tracked/current_link. It is set once at creation on web and web-chat bookings, never on admin bookings (bookings/tables.ts:63-64).
- `marketingSessions` hold "No personal data". They are keyed by `visitorKey` and deleted after retention (marketing/tables.ts:140-154).
- `couponRedemptions`: `bookingId` XOR `orderId` (marketing/tables.ts:222-239). `orders.promotion` (pos/tables.ts:166-180).
- `affiliateCredits`: `bookingId/orderId` + `snapshot` (marketing/tables.ts:57-73). There is no `bookingId`/`orderId` index (only sourceKey/affiliate/state).

### Branches
- `branches` (branches/tables.ts:5). `branchId` appears only on commerce rows (stock, grants, vouchers) and on `staffGrants.branchIds` (auth/tables.ts:8).
- Properties, bookings, orders and customers have **no branchId**. A sale's branch is `defaultPaymentBranch` (pos/private/paymentCommerce.ts:98).

### How a booking guest links to a customer
- Directly: never. Indirectly: `orders.bookingId` + `orders.customerId` (pos/tables.ts:103-106), so customer → orders → bookings. That join is semantically the **payer**.
- Checkout "Add booking" and the new-booking form match guests by phone digits/email over bookings and appointments (pos/private/sourceModel.ts:51-101, bookings/admin.ts:207-265). This produces suggestions only. It doesn't link anything.
- Appointments: `attendeeId` is read by profitability and packages, but grep finds **no production writer**, only tests (paymentCommerce.ts:308-314 checks it). `reportCustomerId` is set manually via profitability `identifyCustomer` (marketing/profitability.ts:303-334).

## 2. Reusable queries and mutations (convex/pos/customers.ts)

| Function | Wrapper / role | Notes |
|---|---|---|
| `browseCustomers` :13 | `staffQuery` capability `checkout` | Paginated. Cashiers get nothing unless query ≥2 chars and not archived (:18). Empty query → `by_archivedAt`; `@` → email index; ≥4 digits → phone index; else name search. Post-filters archived (:33), so a page can come back short. Page size 1–50 (customerModel.ts:80-82). |
| `searchCustomers` :38 | staff `checkout` | Phone + email + name union, max 20 (`SEARCH_LIMIT`), hides archived/merged. |
| `getCustomer` :59 | `adminQuery` (= `operations`: owner/manager) | Profile + 10 latest orders (all statuses incl. draft/discarded) with net-of-refund totals, `mergeProgress`. Calls `orderRefundTotal` once per order (N+1). |
| `listCustomerOrders` :92 | admin | Paginated `by_customerId_and_updatedAt`, refund lookup per row. |
| `customerHistory` :108 | admin | `recordChanges` audit trail (created/edited/archived/merged). |
| `createCustomer` :116 | staff `checkout` | Cashiers can't set notes (:121). |
| `updateCustomer` :138 | admin | Optimistic `expectedRevision`. Merged profiles are read-only. |
| `setCustomerArchived` :155 | admin | Revisioned. |
| `mergeCustomers` / `resumeCustomerMerge` / `continueMerge` :183/:173/:167 | admin / internal | 100-order batches via the scheduler (customerModel.ts:93-151). Moves **only orders**. Vouchers, grants and appointments keep the source id; profitability resolves merges itself (services/private/profitHistory.ts:5-90, profitVisits.ts:113-121). |
| `linkCustomer` / `unlinkCustomer` | staff `checkout` | pos/commands/linkCustomer.ts:11. |
| `marketing.profitability.findCustomers` :288 | `marketingQuery` `serviceFinance` | Returns name + phone last 4 only. |
| `bookings.admin.findGuests` :207 / `searchBookings` :169 | admin | Guest dedupe by E.164 phone, `stays` count + `lastCheckIn`. This is the closest thing to a "guest profile" today. |

**Auth model** (convex/auth/model.ts:50-62, auth/private/staffAccess.ts:17-26)
- `staffCapabilities`: `checkout` for every role. `operations/bookings/customers/orders/reports…` for owner + manager. `manageTeam/settings` for owner only.
- `adminQuery` = `requireStaff('operations')` (auth/private/adminAuth.ts:5-10).
- The **`customers` capability exists but is unused**. A new page should use `staffQuery({capability:'customers'})`.
- Marketing grants are separate: `marketingQuery({permission})` (auth/model.ts:64-70).
- Branch scope: owners are company-wide. Managers and cashiers have `branchIds` (staffAccess.ts:102-115). Customer queries are not branch-filtered.

## 3. Admin navigation, routing, UI kit, i18n

- **Routes**: TanStack file routes in `src/start-app/routes/admin.*.tsx`. A page is a thin wrapper, e.g. `admin.leads.tsx:1-12` (`createFileRoute("/admin/leads")`, `errorComponent: StartAdminViewError`). The layout is `admin.tsx` (AdminShell + CommerceMessages). Unknown paths go through `admin.$.tsx` → `resolveAdminRedirect`.
- **Registry**: `src/components/admin/admin-routes.ts`. `ADMIN_NAV` :74-105 holds href, label, shortLabel, lucide icon, keywords and children. `ADMIN_TAB_BAR` :107 is the phone bar. `adminRedirectPath` :136-148 sends unknown sections to `/admin/chats`, so a new `/admin/customers/$id` needs a nav entry (and sub-path handling like `receipt`).
- **Access gate**: `admin-access.ts:24-32` `adminPageAllowed`. Checkout → `caps.checkout`, marketing → `caps.marketing`, everything else → `caps.operations`. A Customers page would default to operations unless a `caps.customers` branch is added. `adminNavFor` :40-46 filters the sidebar.
- **Shell**: `AdminSidebar.tsx` (desktop), `AdminNav.tsx` `AdminRail` :80 (iPad) and `AdminTabBar` :97 (phone), all fed by `useAdminNav()` (staff-access.ts:39).
- **UI kit**: shadcn config (`components.json`, Tailwind v4 `src/app.css`, lucide). Primitives are in `src/components/ui/*` (dialog, sheet, sidebar, combobox, entity-picker, stat, skeleton, sticky-action-bar…) on Radix + `@base-ui/react` (package.json:84-96).
- **Existing customer UI to lift**: `CustomerPicker` and `CustomerResults` (OrderStrip.tsx:232-370; cashiers cannot "View / edit", :257-288). `CustomerDetails.tsx` covers the profile, edit, archive, merge and review, orders and history (:17-173). Both go through the checkout backend abstraction (convex-backend.ts:274-344) with a fixture backend (fixture-backend.ts).
- **i18n**: the guest site uses `messages/{locale}.json` (th, en, +9 more; no Admin namespace). Checkout refusals use the `Commerce` namespace (`messages/commerce/*.json`, `useCommerceCopy` commerce-copy.tsx:10). The admin UI has **0 `useTranslations` calls**: nav labels and copy are hard-coded English (admin-routes.ts:74-105).

## 4. Data available for customer value

| Metric | Source | Status |
|---|---|---|
| POS revenue per customer | `orders` `by_customerId_and_status` ('paid') + `orderRefundTotal`, `returnedTotal` | Available. No stored per-customer aggregate, so it's computed on read. |
| Stay revenue | `bookings.amountPaid − amountRefunded`, `bookingPayments` | Available per booking but **not linked to a customer**. Watch for double counting: a POS-settled stay has both a `bookingPayments` row with `orderId` and a paid order (bookings/tables.ts:159, :176). |
| Service revenue + LTV | profitability `profitVisits` / `periodCustomerHistory`: `lifetime`, `firstDay` per canonical customer (services/private/profitVisits.ts:124-195; shared/profitability.ts:57, :140-168) | Available, but only for appointments with `attendeeId`/`reportCustomerId`. Names are tokenised unless `named` (marketing/private/serviceFinanceFacts.ts:83-95). |
| Cost / margin | `appointments.actualCosts`, `serviceCostSchedules`, `serviceFinanceMonths`, `marketingSpend` (marketing/tables.ts:12-27, :169-184) | Service-level only. There's no stay cost per guest. |
| Packages / vouchers balance | `grantServices` by ownerId, `vouchers` `by_customerId_and_status` | Available. `sessionGrants` needs an `ownerId` index for a full list. |
| Acquisition source | `bookings.source` channel, `marketingAttribution.first/last`, `affiliateSnapshot`, `couponRedemptions`, `conversations.referrer/marketingCapture` | Exists per booking or chat only. Nothing on `customers`. |
| Retention (repeat stays, last stay) | `findGuests` phone dedupe: `stays`, `lastCheckIn` (bookings/admin.ts:240-262). Appointments `by_attendeeId_and_status_and_end` | Booking side works by phone match only. Appointment side depends on attendeeId, which has no production writer. |
| Communication history | conversations by `visitorId`/channel | Not linked to customers. |
| Reviews / NPS | reviews | No person link, so unusable per customer. |
| Missing entirely | consent / do-not-contact, tags/segments, customer source field, birthday, LINE/WhatsApp identity binding, a customer↔booking-guest link, branch on customer | The competitor benchmark lists these as present in Dr Ease / Ease POS (docs/research/feature-comparison-customers.md §Tags, §Acquisition, §Consent, §LINE linking). |

## 5. Gaps and risks

**Identity fragmentation**
- There are four identity silos: `customers` (POS payer), booking guest copies, appointment guest copies, and chat visitors (+ leads by email). They are joinable only by `phoneDigits`/`emailNormalized` heuristics. The codebase deliberately refuses name matching and payer=guest assumptions (customerModel.ts:9-13, profitVisits.ts:124).
- Old bookings may hold national-format phones without digits. `findGuests` probes several forms for this (bookings/admin.ts:214-232).
- Merge moves only `orders.customerId`. Vouchers, grants, `reportCustomerId` and `orderAudit` keep the source id, so every customer roll-up has to follow `mergedInto` the way profitHistory does (`by_mergedInto`).
- `getCustomer` lists draft and discarded orders. Value metrics must filter `status:'paid'` (and consider voids and `amendedCustomer` re-attribution).

**PII**
- `customers.notes` are hidden from cashiers on create, but `getCustomer` is admin-only, so cashiers never see profiles.
- `recordChanges.before/after` stores full name, phone, email and notes. The history view shows these.
- Profitability already pseudonymises names unless `named`, and `findCustomers` exposes phone last 4 only. A Customers page should keep this split: operations sees contacts, marketing sees aggregates.
- The marketing plan forbids personal data in URLs and QR payloads (docs/plans/marketing-tracking-plan.html). Use ids in `/admin/customers/$id`, never phone or email.
- The profitability plan says "Decide who can read margin, customer names and exports" (docs/plans/profitability-implementation.html). That decision is still open for per-customer margin.

**Performance (Convex limits: 32k docs scanned, 4,096 index ranges, 16 MiB per call, per docs/plans/convex-query-optimization-review.md:16)**
- A name list with no query uses `by_archivedAt` and paginates fine. Sorting by "last visit", "lifetime value" or "created" has **no index**: `customers` has no `by_updatedAt` or `by_createdAt`, and there are no aggregate fields. Value columns need denormalized fields on `customers` (or a summary table) maintained on settle, refund and merge.
- `browseCustomers` post-filters archived rows for searches, so a page can come back short or empty while `isDone=false` (by design, :12).
- Per-row refund reads (`orderRefundTotal`, budgeted via convex/lib/readBudget.ts:64) make wide order tables N+1. Prefer stored net totals.
- Missing indexes for profile tabs: `sessionGrants.ownerId`, `sessionUses.beneficiaryId`, `affiliateCredits.bookingId/orderId`, and anything customer → booking or customer → conversation.
- There's no branch scoping on customers or orders. If managers should only see their branch's customers, the schema has nothing to filter on.

**Product/UX**
- The only create path is Checkout (CustomerAssignment.tsx:83: "Customer profiles can be created in Checkout"). Profitability's assign dialog would link to the new page.
- The admin copy is English-only. Adding Thai would be a first for the admin, so decide it before building the page, not during.
