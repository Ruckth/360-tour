# Customers

Staff use Customers to identify the right person, see what they have paid for, and move a stay or follow-up to its next step. Hotel bookings, Staff bookings and Checkout remain the places where staff change bookings, deliver services and collect payment. The admin uses English labels, displays amounts in Thai baht and groups dates by resort time (UTC+7).

## A. Staff operations

**Exists today / reuse** means the workflow or records already exist. **Small add** means a new view, query or handoff over existing records. **Needs new data** means a durable relationship, event or record is missing. Each label describes the capability named in its row, including whether the view can reliably associate it with a customer.

[Current state (CS)](../../research/customer-pages-current-state.md) · [Dr.Ease workflows (DE)](../../research/customer-pages-drease-flows.md)

| Staff | Moment | What they need | Status | Evidence |
| --- | --- | --- | --- | --- |
| Front desk / cashier | Contracts | Open a booking to check deposit received, paid/refunded amounts and balance before quoting or collecting. | Exists today / reuse | [CS §1, §4](../../research/customer-pages-current-state.md#1-data-model) · [DE §1a](../../research/customer-pages-drease-flows.md#1a-contracts-value-a-customer-holds-with-the-business) |
| Front desk / cashier | Contracts | See eligible package uses and voucher balances with expiry and branch at settlement. | Small add | [CS §1, §4](../../research/customer-pages-current-state.md#4-data-available-for-customer-value) · [DE §2](../../research/customer-pages-drease-flows.md#2-customer-profile-page-customers-customerprofilepaneltsx) |
| Front desk / cashier | Contracts | Check prepaid credit, membership benefits and the terms or cancellation policy the guest agreed to. | Needs new data | [CS §4](../../research/customer-pages-current-state.md#4-data-available-for-customer-value) · [DE §1a](../../research/customer-pages-drease-flows.md#1a-contracts-value-a-customer-holds-with-the-business) |
| Front desk / cashier | Service | Find an arrival, open the booking, take POS orders against the correct payer and settle the stay in Checkout. | Exists today / reuse | [CS §1–2](../../research/customer-pages-current-state.md#2-reusable-queries-and-mutations-convexposcustomersts) · [DE §1b](../../research/customer-pages-drease-flows.md#1b-service-delivery-check-in-treatment-checkout) |
| Front desk / cashier | Service | Identify the confirmed guest and see actual check-in/out, in-stay appointments, and outstanding settlement from one view. | Needs new data | [CS §1, §5](../../research/customer-pages-current-state.md#5-gaps-and-risks) · [DE §4](../../research/customer-pages-drease-flows.md#4-what-to-copy-and-what-is-clinic-specific) |
| Front desk / cashier | Daily | See scheduled arrivals/departures, due balances and expiring packages/vouchers; open the underlying record for action. | Small add | [CS §1, §4](../../research/customer-pages-current-state.md#4-data-available-for-customer-value) · [DE §1c](../../research/customer-pages-drease-flows.md#1c-daily-workflows-what-staff-open-each-morning) |
| Front desk / cashier | Daily | Know who is physically in-house and who owns each operational call or reminder; record the outcome and next attempt. | Needs new data | [CS §1, §5](../../research/customer-pages-current-state.md#5-gaps-and-risks) · [DE §1c](../../research/customer-pages-drease-flows.md#1c-daily-workflows-what-staff-open-each-morning) |
| Manager / owner | Contracts | Review booking deposits/refunds and the available package and voucher liabilities by the instruments’ recorded branch. | Small add | [CS §1, §4](../../research/customer-pages-current-state.md#4-data-available-for-customer-value) · [DE §1a](../../research/customer-pages-drease-flows.md#1a-contracts-value-a-customer-holds-with-the-business) |
| Manager / owner | Contracts | Set membership eligibility and benefit terms, review credit adjustments, and verify the version of a guest’s accepted terms or cancellation exception. | Needs new data | [CS §4–5](../../research/customer-pages-current-state.md#5-gaps-and-risks) · [DE §1a](../../research/customer-pages-drease-flows.md#1a-contracts-value-a-customer-holds-with-the-business) |
| Manager / owner | Service | Review POS orders, corrections and refunds, and act on a missed service or unsettled departure from its source record. | Exists today / reuse | [CS §1–2](../../research/customer-pages-current-state.md#2-reusable-queries-and-mutations-convexposcustomersts) · [DE §1b](../../research/customer-pages-drease-flows.md#1b-service-delivery-check-in-treatment-checkout) |
| Manager / owner | Service | Reconcile the booking guest, service attendee and payer, then see paid stay and POS activity in one timeline. | Needs new data | [CS §4–5](../../research/customer-pages-current-state.md#5-gaps-and-risks) · [DE §2](../../research/customer-pages-drease-flows.md#2-customer-profile-page-customers-customerprofilepaneltsx) |
| Manager / owner | Daily | Triage arrivals, departures, actual occupancy, unsettled stays and expiring balances across authorized branches; reassign overdue follow-ups. | Needs new data | [CS §1, §5](../../research/customer-pages-current-state.md#5-gaps-and-risks) · [DE §1c](../../research/customer-pages-drease-flows.md#1c-daily-workflows-what-staff-open-each-morning) |
| Housekeeping / guide / service staff | Contracts | Check the scheduled service and whether this guest can use an assigned bundle or voucher for it. | Small add | [CS §1, §4](../../research/customer-pages-current-state.md#4-data-available-for-customer-value) · [DE §1b](../../research/customer-pages-drease-flows.md#1b-service-delivery-check-in-treatment-checkout) |
| Housekeeping / guide / service staff | Contracts | Receive an operational instruction for a relevant accepted term, waiver or exception. | Needs new data | [CS §1, §4](../../research/customer-pages-current-state.md#4-data-available-for-customer-value) · [DE §4](../../research/customer-pages-drease-flows.md#4-what-to-copy-and-what-is-clinic-specific) |
| Housekeeping / guide / service staff | Service | Open the assigned experience or service appointment for room, slot and delivery details. | Exists today / reuse | [CS §1](../../research/customer-pages-current-state.md#1-data-model) · [DE §1b](../../research/customer-pages-drease-flows.md#1b-service-delivery-check-in-treatment-checkout) |
| Housekeeping / guide / service staff | Service | See room handoff after real check-in/out, approved guest preferences and redemption outcome for the assigned task. | Needs new data | [CS §1, §5](../../research/customer-pages-current-state.md#5-gaps-and-risks) · [DE §4](../../research/customer-pages-drease-flows.md#4-what-to-copy-and-what-is-clinic-specific) |
| Housekeeping / guide / service staff | Daily | See assigned arrivals, in-house services, departure turnovers and near-expiry uses relevant to their assigned service. | Needs new data | [CS §1, §5](../../research/customer-pages-current-state.md#5-gaps-and-risks) · [DE §1c](../../research/customer-pages-drease-flows.md#1c-daily-workflows-what-staff-open-each-morning) |
| Marketing | Contracts | See aggregate acquisition, coupon redemptions and package/voucher uptake for offer planning. | Small add | [CS §1, §4](../../research/customer-pages-current-state.md#4-data-available-for-customer-value) · [DE §3](../../research/customer-pages-drease-flows.md#3-customer-value-signals) |
| Marketing | Contracts | Segment by earned benefit or membership, eligible package/credit and consented channel. | Needs new data | [CS §4](../../research/customer-pages-current-state.md#4-data-available-for-customer-value) · [DE §1c](../../research/customer-pages-drease-flows.md#1c-daily-workflows-what-staff-open-each-morning) |
| Marketing | Service | Use completed stays to trigger review requests and track responses; suppress return offers for in-house guests. | Needs new data | [CS §1, §4](../../research/customer-pages-current-state.md#4-data-available-for-customer-value) · [DE §1c](../../research/customer-pages-drease-flows.md#1c-daily-workflows-what-staff-open-each-morning) |
| Marketing | Daily | See count-only audiences for review requests, return offers, birthdays/anniversaries and expiry reminders; assign approved outreach and track outcomes. | Needs new data | [CS §4–5](../../research/customer-pages-current-state.md#5-gaps-and-risks) · [DE §1c](../../research/customer-pages-drease-flows.md#1c-daily-workflows-what-staff-open-each-morning) |

## B. Information architecture and access

| Route | Purpose | Entry points |
| --- | --- | --- |
| `/admin/customers` | Directory and saved views. Store tab, branch and sort in the URL; keep contact search text in page state. | **Customers** beside Checkout in `ADMIN_NAV`, with the same entry in the tablet rail and phone Menu. |
| `/admin/customers/$id` | Full record and role-appropriate actions. `$id` is an opaque customer ID. | Directory, manager’s **View / edit** in Checkout, and **View customer** on a stay linked to a customer (auto or staff). |
| `/admin/customers/today` | Branch/property shift board and To chase queue. | **Today** on the directory, plus a link from the directory’s To chase tab to the queue. |

Register Customers with the TanStack admin routes, `ADMIN_NAV` and `adminPageAllowed`. Use `caps.customers` plus company scope in the shell and `staffQuery`/`staffMutation` with `capability: 'customers'` and a company-scope check for standalone management endpoints. **Until branch attribution ships, the standalone pages are company-wide only (owners today); branch-scoped managers don't get the nav item, route or endpoints.** Checkout's shared customer endpoints keep their existing owner/manager access, a known gap recorded in the access inventory. Apply branch scope and field projection on the server, including deep links and counts. [Current routing and access](../../research/customer-pages-current-state.md#3-admin-navigation-routing-ui-kit-i18n)

| Audience | Allowed surface | Contact and financial visibility |
| --- | --- | --- |
| **Management** · owner or manager with `customers` | Directory, profile, Today, create/edit/archive and duplicate review. Owners see company-wide data. Managers see verified records for their permitted branches once branch attribution ships; until then the pages are company-wide staff (owners) only. | Masked phone and email in the directory and scan views. Reveal full contact through **Contact** on an authorized profile for an operational task. Lifetime spend and in-scope balances are operational data. Full edit audit is management-only. |
| **Finance** · owner or manager with approved finance access in scope | Management plus value score, VIP and financial detail. Reuse existing service-finance permission checks for cost inputs; authorize the customer finance projection explicitly. | Raw costs/margin, Margin bar, composite score, earned value tier, explanation, VIP membership and value sorting are returned together under this gate. |
| **Desk** · front desk/cashier with `checkout` | Checkout payer lookup in MVP. Later, a branch-scoped mini-profile and Today handoff from a booking or till, via dedicated desk queries. A staff member with a manager grant can use Management surfaces. | Masked customer contacts in the new mini-profile; reveal only for an authorized booking contact task. Show current booking/order balance and eligible instruments. Keep lifetime spend, whole history, internal notes and merge out of this projection. |
| **Service** · assigned housekeeping, guide or service staff | Assigned stay/service panel and shift list, after assignment scoping is available. | Guest display name, room, time, service instructions and task-specific eligibility. Exclude direct contact, amounts and internal notes. |
| **Marketing** · marketing-only grant | Aggregate audiences and approved outreach via Marketing permission checks. | Counts by eligible segment and channel; return neither named profiles nor raw contact or margin. Dispatch through a scoped workflow once consent is available. |

For unassigned historical rows, show **Branch unassigned** to owners and omit those rows from branch-scoped manager, Desk and Service results. A staff member sees events in permitted branches and contact fields allowed for their role. Lifetime spend in a scoped view covers the selected branches. Label that scope on the Money card and state the approved finance scope alongside the score and tier.

## C1. Customer directory

![Desktop customer directory with saved views, search and value-score sorting](mockups/directory-desktop.png)

1. Title, **Today** and **New customer**. Start the create form with Name, Phone (optional), Email (optional) and Notes (management only). Offer active matches and archived/restore before adding a new record.
2. Saved views, then **Name, phone or email**, branch/property selector and filter sheet. Filter by stay dates, tag, acquisition source and, for Finance, earned tier. For names use text search; for phone/email use normalized exact lookup when possible. Keep search terms out of URLs and analytics.
3. Table order is **Customer**, **Stay status**, **Last stay**, **Lifetime spend**, **Outstanding**, **Value score**. Customer name opens the profile. Sort over the whole filtered list once a supporting index exists; render scored rows first and missing scores last. During a text search use search order until an indexed combined sort is available. Cursor controls use **Previous** and **Next**.

| Saved view | Filter |
| --- | --- |
| All / Archived | Active canonical profiles / archived profiles. Mark merged rows as **Merged** and offer **Open kept customer**. Ordinary archived rows can be restored. |
| In-house | Verified check-in with no completed checkout. |
| Arriving | Confirmed arrival on the selected resort day, awaiting check-in. |
| To chase | A collectible balance, usable instrument nearing expiry or open follow-up due in scope. One customer per row. |
| VIP | Earned tier at or above the configured VIP threshold. Default proposal is Gold. Finance only. |
| Lapsed | Lifecycle state Lapsed or Lost: last completed linked stay more than 365 days ago, with no linked future stay or current stay ([metrics.md §3](metrics.md#3-tier-rules--resort-lifecycle-states)). |

Show a dot with a text date and accessible recency label. Resort guests typically return yearly, so the defaults follow the annual cycle in [metrics.md §3](metrics.md#3-tier-rules--resort-lifecycle-states): green for 0–180 days (Active), amber for 181–365 (Drifting), muted red beyond 365 (Lapsed/Lost), and grey when there is no completed linked stay. Thresholds are configurable in settings. Use **No past stay** for a linked first stay and **No linked stay** when there is no verified booking relationship. Resolve simultaneous status labels by showing **Departing today**, then **In-house**, then **Arriving**.

| Field | Source / query | Who can see it |
| --- | --- | --- |
| Name, initials, contact hint | `customers`; reuse `browseCustomers` lookup rules with a masked projection | Management |
| Archived / merged state | `customers.archivedAt`, `mergedInto`, `customerMergeJobs` | Management |
| Branch, stay status and next arrival | `branches`, `bookings`; new verified links, branch assignment and stay status projection | Management |
| Last stay and recency | New indexed summary of completed linked `bookings`; rule above | Management |
| Lifetime spend, outstanding | New indexed customer summary over authoritative booking, paid POS and service records; see C2 | Management |
| Score, earned tier and VIP filter | New indexed, finance-scoped score projection | Finance |
| Tags, source and To chase flag | New tags, profile acquisition source and chase summary; verified `bookings.source`/attribution can supply derived source | Management |

## C2. Customer profile

![Desktop customer profile with Money, To chase, linked stays, timeline and score breakdown](mockups/profile-desktop.png)

1. **Identity header** with breadcrumb, name, masked contact, earned tier/score when authorized, tags, source and branch. **Open checkout** opens an authorized active bill or a customer-prefilled checkout; if several bills are open, select one. Add **Edit profile** and a menu for archive and duplicate review.
2. **Money** and **To chase** sit side by side. Money shows lifetime spend, outstanding, prepaid credit and voucher balance, with booking deposits shown in the stay detail. To chase sorts overdue balances and follow-ups first, then upcoming actions. It shows a reason, amount or date and a single action per row, such as **Open checkout**, **View ledger** or **Log outcome**. The settled or redeemed state comes from the source record.
3. **Stays & bookings** opens with the current stay or next arrival and links to payment, cancellation and check-in/out records. **Timeline** below it gives a reverse-chronological history grouped by month, with filters for stays, payments, services, redemptions and more. Rows link to their source, show resort time and use signed amounts where relevant. The desktop value score panel sits beside this stack.
4. Below the overview, detail sections appear in this order. **Orders**, **Packages & vouchers**, **Conversations**, **Reviews**, **Notes**, then **Duplicates & history**. Fetch the deeper list on demand. Notes show staff author/time when available; customer edits and their snapshots live in Duplicates & history.

| Field | Source / query | Who can see it |
| --- | --- | --- |
| Name, phone, email, edit revision | `customers`, `convex/pos/customers.ts:getCustomer` and `updateCustomer` | Management; Desk gets display name and masked contact in context |
| Tags, source, branch context | New customer tags and branch relationship; verified first booking `source`/attribution can supply source with provenance. Show **Unknown** until known. | Management; Desk gets current branch only |
| Score, earned tier, four bars, explanation | New score projection (see D) | Finance |
| Lifetime spend | Net eligible paid POS, verified booking and service transactions. Use `orders`, `bookingPayments`, `bookingRefunds` and verified `appointments`; new aggregate. Count a POS settlement once via its linked payment/order. | Management |
| Outstanding, deposit, refund and terms | Booking payable balance from `bookings` and authoritative payment/refund records; include independently collectible POS balances only once. New accepted terms version and cancellation exception history. | Management; Desk gets current booking/order only |
| Prepaid credit and voucher balance | Phase 3 ledger, not the MVP: a balance must follow the selling branch Checkout enforces and resolve vouchers through every merge to the kept customer. New credit ledger; `vouchers.by_customerId_and_status` for usable balance, expiry and branch. Show **No ledger** until the credit feature ships and ฿0 for a known empty balance. | Management; Desk gets eligible instruments for the active transaction |
| To chase items | New projection of collectible payments and eligible unspent instruments nearing expiry; new follow-up task status and due date | Management; Desk gets assigned operational items |
| Stay reference, property/room, dates, nights, status | `bookings` plus verified guest link and confirmed lifecycle events; preserve booking guest snapshot | Management; Desk gets current stay; Service gets assigned subset |
| Order reference, status, net paid, return/refund | `listCustomerOrders`, `orders`, existing refund totals and corrections; label links as payer activity | Management; Desk continues to see permitted till records |
| Package and voucher ledger | `sessionGrants`, `grantServices`, `sessionUses`, `vouchers`; new customer/expiry indexes and any missing durable voucher events. Show purchase, redemption/reversal, actor/source, balance, expiry and branch. | Management; Desk gets eligible balance and expiry; Service gets task eligibility only |
| Conversation channel, last contact, thread link | `conversations` plus new verified identity link; LINE, WhatsApp and Messenger (`facebook`) deep-link to Chats with its own access check | Management with Chats access |
| Review rating, date and status | `reviews` plus new verified review/booking link and request outcome; link from review or post-stay request token, never by author name | Management |
| Business timeline | New paginated projection of verified booking, POS, appointment, payment, refund and redemption events | Management |
| Notes, preferences, edits | `customers.notes`, `recordChanges` via `customerHistory`; new authored operational preferences if shared with Service | Management; Service gets only approved task instructions |
| Duplicate candidates, review, progress | `phoneDigits`/`emailNormalized`, `mergeCustomers`, `resumeCustomerMerge`, `customerMergeJobs`; canonical resolution for broader links is new | Management within merge scope |

Keep **paid spend**, **still due**, and **usable balance** distinct. Canonical financial facts handle voids, refunds and amendments; booking deposit payments count toward the stay only once. Lifetime Spend reads **POS spend** while checkout is its sole source. Before a merge, review both profiles, identify the kept record, capture a reason and show the affected references. Reuse the existing resumable order move and archived source link. Add canonical resolution for booking, conversation, appointment and entitlement links before cross-domain merge is offered.

## C3. Today / To chase

![Daily shift board with arrivals, occupancy, settlement and a prioritized To chase list](mockups/today-to-chase-desktop.png)

1. Header shows the selected branch/property and date, defaulting to the current resort day. Summary strip shows **Arrivals**, **In-house**, **Departures** and **Unpaid stays**. Each count opens the corresponding scoped list.
2. Board lanes **Arriving**, **In-house**, **Departing / settlement** show booking cards ordered by local time. Today's departure takes precedence over In-house on the board. A checkout today with a remaining collectible balance stays in settlement. Use **Open booking**, **Open stay** or **Open checkout**. Booking actions and settled payments update the board. On narrow screens, use stacked or switchable lists.
3. **To chase** filters **All**, **Balances**, **Expiring** and **Follow-ups**. Show guest, reason, due date, owner and next action. Put overdue first, then due today, then upcoming. Proposed default expiry window is 14 days for instruments with usable value. Balance and expiry rows are derived from current records; persist claim, snooze and contact outcomes against the source key. A payment, redemption or expiry updates queue eligibility. Review invitations, return offers, birthdays and anniversaries require eligible consent/channel data before any outreach.

| Field | Source / query | Who can see it |
| --- | --- | --- |
| Branch/property selector, local date | `branches`, `staffGrants.branchIds`, booking property and new property-to-branch mapping; UTC+7 | Management; Desk/Service in their own scope |
| Arrivals/departures, room/property, local time, references | `bookings` by scoped date and selected status; new bounded shift query | Management; Desk in scope; Service gets assigned rows |
| In-house, check-in/out times, occupancy count | Verified stay lifecycle data and indexed projection, new where source events are absent | Management; Desk in scope; Service gets assigned rows |
| Unpaid count, invoice/booking due and collect action | `bookingPayments`, `bookingRefunds`, `bookings`, collectible POS order where applicable; new scoped due projection | Management and Desk in scope |
| Expiring balance, instrument, due date | `grantServices`/`sessionGrants`, `vouchers`; new indexed expiry projection | Management and Desk in scope; Service gets task eligibility only |
| Queue owner, status, snooze, last outcome and next attempt | New keyed follow-up task/activity data | Management and assigned Desk; approved marketing outreach stays in Marketing |
| Review / return / birthday / anniversary eligibility | Verified completed stays, new communication permissions, review links and optional guest dates | Management and assigned Desk for approved operational tasks; Marketing gets eligible counts |

The Today view can show authorized bookings with no profile link. **Open booking** remains available. Once a stay is linked (auto or staff), add the profile link alongside it. If actual check-in/out is unavailable, show **Scheduled arrivals** and **Scheduled departures** and omit the In-house count until it has authoritative events.

## C4. Phone profile

![Single-column phone profile with Money, To chase, current stay and sticky desk actions](mockups/profile-phone.png)

1. Back to the previous directory or Today context. Show identity, contact hint, branch/source, and authorized tier/score. Put edit, archive and merge review in overflow.
2. Stack **Money**, **To chase**, **Current stay** or **Next arrival**, then collapsed **Customer value score**. Keep checkout/balance action close to its amount. Wrap long strings, retain tabular numbers and use touch targets at least 44 CSS px high.
3. Stack labeled links for Timeline, Stays & bookings, Orders, Packages & vouchers, Conversations, Reviews and Notes. Open each on demand. Use a sticky safe-area bar for **Contact** and **Open checkout** where authorized. Hide or replace the checkout action with **Open stay** for read-only tasks. Desk/Service handoffs render only their allowed sections.

| Field | Source / query | Who can see it |
| --- | --- | --- |
| Name, contact hint, branch/source/tags, edit menu | Same masked `customers` and profile projection as C2 | Management; Desk gets scoped identity only |
| Money and To chase rows, filtered shortcuts | Same payment, instrument and chase queries as C2 | Management; Desk gets current/assigned items |
| Current/next stay, room, dates and status | Same verified `bookings` link and lifecycle as C2 | Management; Desk in context; Service gets assigned stay |
| Tier, score, component bars and why | Same finance projection as C2; fetch details on expand | Finance |
| Contact / Checkout actions | Server-authorized reveal and existing Checkout routing | Management or Desk with the corresponding action grant |

## D. Customer value score

- **Directory** shows `82` plus a **Gold** badge in a single sortable column. Profile header shows `82 / 100` next to the earned tier. Selecting the score opens or jumps to its panel. Use accessible text values for all bars and a visible sort direction.
- **Panel** shows current score, earned tier, data coverage and last calculated date. Equal-length labeled tracks show **Revenue**, **Margin** (revenue minus cost), **Referrals** and **Retention**. One plain-language explanation identifies the strongest verified drivers, for example “Repeat stays and high paid revenue.” Display partial components as **Limited data** and unavailable components as **Unavailable**; use **Not scored** when the scoring contract returns no score.
- **Earned tier** is persisted (proposed Bronze, Silver, Gold, Platinum) and promotes only under the approved scoring rules. Current score may fall while earned tier remains. Show the tier’s earned date in its detail. VIP uses earned tier, and sorting uses current score. Customer value tier represents business history; paid membership benefits have their own policy and record.
- The separate score specification supplies the formula, thresholds, raw component signals, missing-data behavior and recalculation rules. The illustrated scores, tiers and bar lengths are sample data.

## E. Build order, risks and decisions

| Phase | Deliverable | Dependency / acceptance |
| --- | --- | --- |
| 1 · MVP | Directory and responsive POS customer profile. All/Archived, find/create/edit/archive, recent orders and history, Checkout link, and reviewed merge when the current safety flag allows it. | Reuse behavior from `convex/pos/customers.ts` and the Checkout detail/picker. Owner-only for unscoped legacy records; add scoped manager access after the branch boundary ships. Verify archive/restore, receipt lookup, direct-route authorization and partially empty pages. |
| 2 · Linked stays and desk | Add explicit guest-to-customer linking, branch/property attribution and lifecycle events. Add Stays, scheduled Today, then actual occupancy, branch-scoped management, and operational Desk/Service projections. Add outstanding and expiry views as indexed source facts are available. | Verify a guest and a payer can differ; preserve guest/receipt snapshots. Support undecided legacy matches and validate that the board follows recorded lifecycle events. |
| 3 · History and value | Summaries, cursor sorts, linked timeline, package/voucher ledger, score, earned tier/VIP and finance access. Add canonical merge behavior for every linked domain. | Review score specification and reconcile paid, refunded, voided, corrected and POS-settled cases. Validate branch and finance access on reads, counts and sorts. |
| 4 · Follow-ups and instruments | Claims/outcomes, consent-aware review/return/occasion flows, conversation/review linking, optional credit, memberships and accepted terms. | Consent, retention and instrument rules are decided (README, Phase 4 defaults). Checkout and the authoritative ledgers handle all financial changes. |

- **Identity and merge.** Booking contact, staying guest, service attendee and payer can be different people. Offer normalized email/phone matches for confirmation with provenance and unlink history. Shared contacts, ambiguous matches and old phone formats go to review. Decide whether to link only the lead guest or support multiple staying guests. Resolve merged aliases consistently before summary backfill, and prevent double counts while moves are in progress.
- **Branch and privacy.** Confirm ownership of legacy records and which scopes may get contact reveal, finance access or cross-branch merge. Separate operational instructions from private notes, define where audit snapshots can be retained, and avoid logging contact search or reveals’ raw values. Occasions are month and day only, and consent evidence and withdrawals are kept for the life of the profile (README, Phase 4 defaults).
- **Financial semantics.** Decide which amounts are collectible before arrival or after departure. Guest credit stays at its selling branch, and cancellation exceptions and credit adjustments need a manager (README, Phase 4 defaults). Keep booking deposits tied to their booking. Approve reopening, effective expiry and refund rules before enabling transferable instruments. Determine stay-level cost coverage before exposing Margin as a complete component.
- **Read limits.** The research flags 32k scanned documents, 4,096 index ranges and 16 MiB per call. Page identities, ledgers and timeline independently. Add indexed customer/branch summaries for last stay, spend, value and chase eligibility. Update from settle/refund/reversal/link/archive/merge, with idempotent bounded backfill and reconciliation. Add missing grant/use indexes. Avoid per-row refund reads and post-filter pagination surprises; an empty nonterminal page can still continue. [Current limits and query gaps](../../research/customer-pages-current-state.md#5-gaps-and-risks)
- **Operating defaults.** Confirm what counts as confirmed arrival, late departure and complete stay, which site controls property → branch, and which team owns each follow-up. Recency windows, the Gold VIP cutoff and the 14-day expiry window are design proposals. The mockups show a later-phase Finance-authorized view with fictitious data and abbreviated lists.

<details>
<summary>Built-in image generation prompts</summary>

Each generation used the shared prompt followed by the applicable desktop and screen prompts. Refinements used the initial screenshot as the reference.

**All images**

```text
Use case ui-mockup. Generate a genuine high-fidelity native web app screenshot for a Thai villa and resort staff
admin named Auralis. English-only. Edge-to-edge UI fills the raster, front-facing, pixel-sharp, restrained and
functional, no mockup frame, no perspective, no watermark, no additional captions. shadcn style with Geist-like
sans typography, neutral near-white main background and white panels, hairline gray borders, 8px radius, dark slate
primary buttons, minimal Lucide-style icons, no gradients or shadows. Teal/green and amber used sparingly for
states, restrained blue score bars. No photos; initial avatars. Fictitious data only. Prioritize verbatim titles,
faithful currency glyph ฿, readable text, simple structure and realistic spacing; omit unspecified filler.
```

**Desktop images add**

```text
Landscape 3:2 canvas. Fixed white sidebar 16% width with small Auralis wordmark and bootstrapped nav: Chats, Hotel
bookings, Staff bookings, Checkout, Customers (highlighted), Business facts, Properties, Leads, Marketing,
Settings. Main content with 32px padding.
```

**directory-desktop.png**

```text
Main title “Customers”, supporting actions “Today / To chase” (outline) and “New customer” (dark). Across one
horizontal row of saved tabs “All”, “In-house”, “Arriving”, “To chase”, “VIP”, “Lapsed”, “Archived” with All
selected. Below put a large “Name, phone or email” search box, “Phuket Villas” branch button and “Filters”. One
crisp bordered table with left-aligned text and right-aligned money; columns “Customer”, “Stay status”, “Last
stay”, “Lifetime spend”, “Outstanding”, “Value score”. First row “Nicha Sutham” with small sublabel “Phone ending
4821”, “In-house”, green dot “14 days ago”, “฿86,400”, “฿8,500”, “82 · Gold”. Additional rows “Daniel Weber”,
“Pimchanok Kittisak”, “Amelia Brooks”, “Krit Chaiyasit”, “Aisha Rahman” with plausible masked contact, recency
words or dates and amounts; mix “Arriving today”, “In-house”, and em dashes in the stay column, and include one “No
linked stay” recency row. Tiny sort icon beside Value score. Simple preceding/next pagination at foot. Plenty of
white space; avoid all extra KPI cards.
```

**profile-desktop.png**

```text
Manager with financial access. Breadcrumb “Customers / Nicha Sutham”. Profile identity header with NS initials
avatar, “Nicha Sutham”, “Gold”, and small pill “82 / 100”. Second and third lines “Phone ending 4821” and “Phuket
Villas · Direct web · Repeat guest”. Header buttons “Edit profile” and “Open checkout”. Immediately below,
equal-height “Money” and “To chase” cards side by side. Money has exactly “Lifetime spend ฿86,400”, “Outstanding
฿8,500”, “Credit · No ledger”, “Voucher balance ฿2,000”. To chase has “Checkout balance · ฿8,500” with “Open
checkout” link and “Spa Escape · Expires 5 Dec” with “View ledger” link. Next area in a 65/35 split: left “Stays &
bookings” with “Pool Villa 04 · In-house · 26–29 Nov”, then “Timeline” with filter chips “All”, “Stays”,
“Payments”, “Redemptions” and rows “Booking deposit received · ฿10,000”, “Spa visit · 26 Nov”; right “Customer
value score” card with “82 / 100”, “Gold”, four horizontal tracks exactly “Revenue”, “Margin”, “Referrals”,
“Retention”, plus why line “Repeat stays and high paid revenue.” At bottom of screenshot show small links “Orders”,
“Packages & vouchers”, “Conversations”, “Reviews”, “Notes”. Build a legible design with roomy spacing and
consistent alignments.
```

**today-to-chase-desktop.png**

```text
Breadcrumb “Customers”. Title “Today / To chase”, date “Sat, 28 Nov 2026”, controls “Phuket Villas” and “Today”.
Four quiet single-line or small strip cards “Arrivals 3”, “In-house 8”, “Departures 2”, “Unpaid stays 2”. A compact
horizontal board with three clearly titled lanes “Arriving”, “In-house”, “Departing / settlement”. Example cards
“Daniel Weber · Garden Villa 02 · 14:00 · Open booking”, “Pimchanok Kittisak · Bay Villa 03 · 16:00”, “Nicha Sutham
· Pool Villa 04 · Leaves 29 Nov · Open stay”, “Amelia Brooks · Pool Villa 01 · ฿2,600 due · Open checkout”. No drag
handles. Below a “To chase” heading and pills “All”, “Balances”, “Expiring”, “Follow-ups”, then short table with
“Guest”, “Reason”, “Due”, “Owner”, “Action”. Rows “Nicha Sutham | Checkout balance · ฿8,500 | 29 Nov | Front desk |
Open checkout”, “Krit Chaiyasit | Voucher expires | 5 Dec | Unassigned | View ledger”, “Aisha Rahman | Review
request | Today | Mali | Log outcome”. Keep labels crisp and dense, with ample white gutters.
```

**profile-phone.png**

```text
Portrait aspect ratio, single 390 CSS px phone profile viewport scaled up in raster, full bleed UI with no phone
chassis, sidebar, browser chrome or device status bar. A simple top app bar with back arrow and “Customers” plus
overflow icon. Under it an NS initials avatar, “Nicha Sutham”, inline “Gold” and “82 / 100” badges, then “Phone
ending 4821” and “Phuket Villas · Direct web · Repeat guest”. Primary task hierarchy then shows white “Money” card
full width with 2x2 grid “Lifetime spend ฿86,400”, “Outstanding ฿8,500”, “Credit · No ledger”, “Vouchers ฿2,000”.
Below a “To chase” card with “Checkout balance · ฿8,500” and “Spa Escape · Expires 5 Dec” and small right chevrons.
Below an upcoming stay card “Current stay”, “Pool Villa 04”, “In-house · 26–29 Nov”. Below one collapsed “Customer
value score” accordion row with “82 / 100”, then section shortcuts “Timeline” and “Packages & vouchers” if room. A
sticky bottom action bar with outline “Contact” and dark “Open checkout”. One column, 16px side margins, readable
English, no horizontal clipping, realistic touch targets, consistent manager authorized view.
```

**Directory refinement**

```text
Use case ui-mockup. Edit the attached Auralis Customers directory screenshot. Keep the same full-bleed landscape
screenshot, table geometry, white and grey shadcn design, text hierarchy, exact people, dates and baht amounts.
Correct only these sample states and fit the text in existing cells: Daniel Weber “Arriving today”, grey dot “No
past stay”; Pimchanok Kittisak “Arriving today”, green dot “3 days ago”; Amelia Brooks “Departing today”, grey dot
“No past stay”; Krit Chaiyasit “—”, muted red dot “18 Jan 2025”; Aisha Rahman “—”, grey dot “No linked stay”; Nicha
Sutham stays exactly “In-house” and green dot “14 days ago”. Make each Value score cell a compact black numeric
score and small colored tier badge labelled Gold or Silver, with no horizontal bar. Replace top-right outline
button “To chase” with only “Today” beside “New customer”, with exactly two buttons total. Keep “To chase” among
the seven saved tabs. Simple cursor pagination at foot with “Previous” and “Next” only, no total count or page
number. Preserve all other layout and copy. Emphasize exact text and date coloring.
```

**Today board refinement**

```text
Use case ui-mockup. Edit the attached Auralis “Today / To chase” screenshot in the same 1536×1024 desktop layout.
Change exactly two rows to align the sample guest records with the directory. In the Departing / settlement lane,
preserve “Amelia Brooks” and change her card to “Pool Villa 01 · Leaves 11:00” with an “Open stay” action. In the
To chase table, change “Aisha Rahman” to “Elena Martins” and its avatar initial from A to E; preserve “Review
request”, “Today”, “Mali” and “Log outcome”. Keep the placement, styling and all other text exactly, including
every tab and table row, Nicha’s ฿8,500 balance, the four summary counts, the sidebar and wordmark. Produce a crisp
crop to all four original edges with the entire table visible.
```

</details>
