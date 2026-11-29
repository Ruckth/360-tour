# Customer pages — plan

Status: plan from 2026-11-28. Phase 1 (directory + profile) shipped in #122. Phase 2 (linked stays + Today) is implemented on `feat/customers-stays`. Phases 3–4 are still plans.

| Deliverable | Where | Author |
| --- | --- | --- |
| Research: Dr.Ease v4 customer flows | [customer-pages-drease-flows.md](../../research/customer-pages-drease-flows.md) | Claude subagent |
| Research: what 360-tour has today | [customer-pages-current-state.md](../../research/customer-pages-current-state.md) | Claude subagent |
| Staff operations, page design, data fields | [design.md](design.md) §A–C | Codex `gpt-6.2-sol` |
| Mockups (built-in image gen) | [directory](mockups/directory-desktop.png) · [profile](mockups/profile-desktop.png) · [today / to chase](mockups/today-to-chase-desktop.png) · [phone profile](mockups/profile-phone.png) | Codex `gpt-6.2-sol` |
| Customer value score, tiers, lifecycle | [metrics.md](metrics.md) | Gemini 4 Neon |

## Summary

- **Pages:** `/admin/customers` (directory, 7 saved views), `/admin/customers/$id` (profile: Money + To chase first, then stays, timeline, ledgers, score), `/admin/customers/today` (arrivals / in-house / departures board + To chase queue). Nav entry beside Checkout, gated by the `customers` capability plus company-wide scope (owners today): branch-scoped managers don't see Customers until customers, orders and bookings carry a branch.
- **Score:** 0–100 = Revenue 35% · Retention 30% · Margin 20% · Referrals 15%. Capped log scaling (works for a few hundred guests), missing components drop out and the weights rebalance. Stored in a separate `customerMetrics` table, recomputed on settle/refund/merge/booking events plus a nightly cron.
- **Tier:** Bronze / Silver (฿25k) / Gold (฿75k, VIP) / Platinum (฿200k) on lifetime net spend, never demoted. Score can fall while the tier stays.
- **Lifecycle:** New · Active (≤180d) · Drifting (181–365d) · Lapsed (366–730d) · Lost (>730d), set for once-a-year resort guests rather than Dr.Ease's monthly clinic cadence. design.md has been updated to match.

## Build order

1. **MVP (Phase 1, shipped):** directory + profile on existing `convex/pos/customers.ts` (search, edit, archive, merge, orders, history), company-wide staff only. The Money card shows POS spend and how many bills are open (not what they owe). No score, tier or `customerMetrics` yet; voucher and package balances arrive with the Phase 3 ledger, branch-aware and resolved to the canonical (kept) customer.
2. **Linked stays (implemented, see Phase 2 notes):** `bookings.customerId` with unambiguous phone/email auto-link + staff review, profile Stays, merge moving stays, and the existing Today board linking to profiles. No Checkout payer default. Property→branch is deferred until branch attribution lands.
3. **History & value:** `customerMetrics`, score and tier (with finance gating), indexed sorts, timeline, package/voucher ledger, unpaid amounts from Checkout's live pricing.
4. **Follow-ups:** claims/outcomes, consent-aware review/return/birthday flows, conversation and review linking, credit, memberships.

## Decisions needed

1. **Tier badge for front desk / ops managers?** design.md hides tier behind finance access, while metrics.md says it is spend-only, reveals no margin, and helps VIP hospitality at check-in. *Recommend: show it.*
2. **Who gets the credit when payer ≠ guest?** Revenue to the payer (`orders.customerId`), Retention to the staying guest (`bookings.customerId`)?
3. **Stay costs:** property-level cost schedules (cleaning, per-night, OTA fee %) or per-booking entry? Until one exists, Margin covers spa/services only.
4. **Tier clawback:** revert a promotion only on void or a full refund within 30 days?
5. **Score anchors:** keep fixed (฿300k revenue cap, ฿200k referral cap) or auto-calibrate once there are 100+ customers?

## Decided

- **Unpaid amount deferred to Phase 3; it needs Checkout's live pricing.** The Phase 1 Money card shows POS spend and how many bills are open, not what they owe.
- **Score, tier and `customerMetrics` move to Phase 3 (needs finance gating).** Phase 1 ships no score or tier.
- **Phase 1 deviations Phase 3 must account for:**
  - POS spend follows the marketing report's order rule (`orderNetPaid`, shared `projectTender`): it leaves out the stay share (counted as `bookingPayments`) and voucher tenders. Receipts from before stay payments were itemised (no `bookingPayments` row) may still include stay money.
  - Voided receipts count unless voided as never received (`voidUnreceived`).
  - Voucher-funded returns stay in spend; the voucher holds the value.
  - Only the latest 100 receipts are counted, with partial flags (older receipts, capped refund or stay-payment rows, other currencies, a merge in progress).
  - The profile's Orders list keeps Checkout's amount rule (total minus `orderRefundTotal`); the Money card is the one net-spend figure.
  - "Show contact" is visual only; the profile query already returns the full contact to company-wide staff.
  - Phone search returns one bounded page of exact matches (a phone can be stored in several digit forms).

## Checkout follow-ups (not blocking)

Pre-existing on main or rare timing cases, from the final review:

- **Approval sends can hide an item-save error.** Sending a custom-item approval runs through `run`, which clears the page error when it starts, so an earlier item-save error that fails while the prompt is open can be hidden behind the modal or cleared (as on main). Fix: keep item-save errors across approval writes and show them inside the prompt.
- **A stale approval success can close a newer prompt.** Pressing Escape while an approval request is sending, then opening another prompt on the same sale, lets the first request's success close the newer prompt. Fix: guard the close with a prompt instance id as well as `saleId`.

## Phase 2 notes

What shipped (`convex/bookings/guestLinks.ts`, `convex/bookings/private/guestLinks.ts`):

- **Link fields.** `bookings.customerId` is the staying guest (orders.customerId stays the payer). `customerLink` records the source (`auto` or `staff`), when and by whom; `customerLinkReview: 'pending'` flags stays for review. Indexes: `by_customerId_and_checkIn` (profile stays, merge queue) and `by_customerLinkReview_and_checkIn` (review queue). Link history uses `recordChanges` with entityType `bookingCustomer` (kinds `linked`, `unlinked`, `left_unlinked`, `review`, `merged`), not the booking history, which managers can read.
- **Contact rule.** Runs when a booking is created and when `editBooking` changes the guest phone or email. It links only when exactly one active customer (not archived or merged) matches the phone or the normalized email. Phone matching uses `phoneLookupDigits`: every Thai stored shape, and the `+`, `00` and bare country-code forms of any recognized international number, both ways. More than one match, including a phone and an email that name different customers, sets review. No match leaves the stay unlinked. A previous auto link follows the new contact. A staff decision (link, unlink, or leave unlinked) is never changed by the rule.
- **Accepted risk: auto links come from unverified booking contacts.** They are marked `auto`, shown only to company-scope staff, and staff can unlink. Phase 3 metrics must treat auto links as unconfirmed where it matters.
- **Existing bookings.** `bookings/guestLinks:linkExistingBookings` is an operator command: `npx convex run bookings/guestLinks:linkExistingBookings '{"cursor":null,"chain":true}'`. It checks 100 bookings a batch, oldest first, skips any already decided, and schedules the next batch. Rerunning from any cursor is safe. A stopped chain resumes from its last returned or scheduled cursor. It is not run automatically.
- **Review surface: a "Needs review" view in the directory** (`/admin/customers?view=review`, tab count up to "99+"). This was simpler than a new route, because it needs no new access sub-path. It pages with manual Previous/Next and a fixed server page of 10, like the directory, because production Convex ignores row caps with a reactive end cursor and each row reads its contact matches. Each stay shows its guest contact and masked matches (with View in a new tab). Staff can Link a match, use Other or new customer (the directory's masked search, or New customer prefilled from the guest with Phase 1's duplicate check, then link), or Leave unlinked. Each choice shows a toast with Undo, which puts the stay back in review, and focus moves to the next stay (or the list heading).
- **Staff link/unlink.** The profile has a Stays section (Staying now, Upcoming soonest first, Past; booking and stay status, link source, Open booking, Unlink with Undo) and Link a stay (up to 10 stays matching the profile's phone or email, read 50 per contact form before leaving out its own; hidden for archived and merged profiles). Taking a stay from another customer asks first and names them. The booking detail has a Customer card for company-wide staff only: View customer, Unlink with Undo, Change/Choose customer, Leave unlinked, and a Needs review badge linking to the queue. Writes send the link state the screen showed (customer, source, review), so a change made meanwhile, including another tab's Leave unlinked, is refused instead of overwritten.
- **History access.** `bookingCustomer` history in the generic `settings/recordHistory:list` requires the `customers` capability plus company scope, with or without an entity id.
- **Merge.** `moveMergeBatch` moves up to 100 orders per batch, then (once orders are done) up to 100 stays, keeping each link's provenance. The job records `movedBookings`. Each stay is on exactly one customer at all times, so it is never counted twice or lost mid-merge. Archived and merged profiles are refused for new links. Starting or resuming a merge whose source still has linked stays needs the `customers` capability plus company scope. Staff without company scope don't see `movedBookings` in the shared profile's merge progress or in customer history.
- **No payer default from the staying guest:** booking contacts are unverified and drafts can be shared; staff choose the payer. Checkout's payer stays an explicit staff choice, as in Phase 1.
- **Today: extended the existing board, no new route.** `/admin/today` and Hotel's Today strip already cover Arriving, Leaving and In house (from recorded `stayStatus`, otherwise booked dates) with Open booking. Company-wide staff now also get "View customer" for linked guests (`todayCustomerLinks`, at most 200 ids). `/admin/customers/today` is not built, so no branch sub-path exceptions were needed. No new unpaid amounts were added; the existing Balance due tile is unchanged.
- **Access.** All new endpoints are `staffQuery`/`staffMutation` with `capability: 'customers'` and `requireCompanyScope`. `getForAdmin`, `listForAdmin` and the booking history return no link fields.
- **Money unchanged.** Stays show no amounts and the Money card is unchanged. There is no Stays count, to keep the reads bounded and simple.

Deferred:

- Branch attribution (property→branch) and branch-scoped manager access: needs the multi-branch foundation.
- The design's dedicated `/admin/customers/today` board, To chase queue (Phase 4), balance and expiry rows (Phase 3 ledgers), score and tier (Phase 3).
- Directory views In-house, Arriving and Lapsed: these need indexed per-customer summaries (Phase 3 `customerMetrics`).
- A visible link-history list per stay: the audit rows exist (`recordChanges`, `bookingCustomer`); the UI shows only the current link's source and time.
- Multiple staying guests per booking: only the lead guest is linked.

## Risks

- **`appointments.attendeeId` may never be set in production** (research found only tests writing it). Phase 3's service margin and retention fallback depend on it, so confirm this before Phase 3.
- Bookings link to customers from Phase 2 (lead guest only); chats and reviews still don't, so Referrals stays partial.
- Customers, bookings and orders have no branch field yet, so legacy records are owner-only until then.
- Merge moves orders and stays. Vouchers, grants and appointments keep the source id, so totals must follow `mergedInto` until merge covers every linked domain.
- **Phase 3, pre-existing:** `listCustomerOrders`: Convex ignores maximumRowsRead/maximumBytesRead when an end cursor is set, so a reactive page can grow (e.g. a merge moving many orders into an open profile) and read every row's refunds. Same as main; the Phase 3 timeline should replace it with server-bounded ranges.
