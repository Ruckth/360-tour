# Customer pages — plan

Status: plan from 2026-11-28. Phase 1 (directory + profile) shipped in #122, Phase 2 (linked stays + Today) in #132, Phase 3a (customer value: score, tier, directory views) in #138, Phase 3b (timeline, package/voucher ledger, live Unpaid amount) in #139. Phase 4 ships as four PRs: 4a (To chase, follow-ups, Today link, chat and review linking) shipped in #141; 4b (consent, occasions, outreach) is implemented on `feat/customers-consent`; 4c (prepaid credit) and 4d (memberships, accepted terms) follow the Phase 4 defaults below.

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

## Decided

- **Phase 4 defaults (decided 2026-11-30).** The user chose "all of Phase 4 with my defaults"; 4b–4d follow these.
  - **Consent (PDPA):**
    - Opt-in per channel (email, phone/SMS, LINE, WhatsApp, Messenger), off by default.
    - Each grant or withdrawal records the channel, source, staff member or guest form, time, and the wording or version shown.
    - Withdrawals are recorded, never deleted.
    - Marketing outreach needs active consent for that channel. Operational messages about an existing booking or bill don't.
    - Consent records live as long as the profile, and follow merges to the kept customer.
  - **Occasions:** birthday and anniversary are optional and stored as month and day only, never a year.
  - **Outreach (4b):** it creates staff tasks in To chase plus count-only audiences for marketing. Nothing is sent automatically in Phase 4. The triggers are:
    - a review request within 14 days after a completed stay, once per stay;
    - a return offer when a customer becomes Lapsed;
    - a birthday or anniversary, 14 days before.
  - **Credit (4c):** prepaid guest credit.
    - It belongs to one customer and one branch (the selling branch) and isn't transferable.
    - It's added by a Checkout top-up sale or a manager-approved adjustment with a reason, and spent as a Checkout tender at that branch only.
    - It has no expiry.
    - A refund to the original payment needs manager approval.
    - It follows merges.
  - **Memberships (4d):** a simple paid membership.
    - A plan has a name, price, duration in months and one benefit: a percent discount on chosen categories at Checkout.
    - It's sold at Checkout, one active membership per customer, with no auto-renew.
    - The benefit ends at expiry.
    - It's separate from the earned value tier.
  - **Accepted terms (4d):** each booking records the terms and cancellation-policy version the guest accepted. A cancellation exception needs a manager, a reason and an audit row.

- **Customer value (Phase 3a), decided 2026-11-30:**
  - **Score 0–100:** Revenue 35, Retention 30, Margin 20, Referrals 15, with capped log scaling on **fixed anchors** (Revenue full at ฿300k from a ฿15k scale; Referrals would cap at ฿200k). Components without data drop out and the rest are re-weighted. Referrals aren't recorded yet, so they always drop out today. No auto-calibration.
  - **Revenue goes to the payer** (`orders.customerId`), including the receipt's stay share. Money with no payer goes to the staying guest (`bookings.customerId`): a `bookingPayments` row without `orderId`, and a stay payment on a receipt with no payer. A receipt is resolved to its stays through its `bookingPayments` rows (`orderId`), not the order header, which can be unset. Every receipt is classified once at line level (`orderNet` `classifyReceipt`) into stay shares by booking, room money no stay payment covers (a villa sold from the catalog and not linked yet), and non-room money, each net of its own refunds. Room lines are read through their own `by_orderId_and_kind` ranges, up to Checkout's 100-line limit, so a line cap can never turn room money into non-room money; a room line's money is its paid share, else its price less the deposit paid before (as the booking ledger's receipt charge); every rule below comes from that. A payerless receipt's non-room money goes to the guest only when it paid exactly one stay; with several stays it stays unattributed (counted once, for nobody), and its uncovered room money always does. Direct service payments go to the visit customer whatever the visit's status (a payment for a visit later marked no-show still counts); delivery only gates visit days and margin. Each payment counts once.
  - **Retention goes to the staying guest.** A stay share never counts toward the payer's retention or lifecycle. A receipt counts as its customer's visit only when the non-room money credited to them is still paid (above 0 net), so a villa sold at Checkout, or one beside a fully refunded extra, isn't a visit. Completed paid services count too.
  - **Auto links count.** They are made only on an exact E.164 phone or exact email match; there is no Confirm action. The score explanation says how many counted stays were linked automatically.
  - **Visit attribution is `attendeeId ?? reportCustomerId`.** Nothing in production writes `attendeeId`; no capture is added for it.
  - **Margin covers services only**, from recognized service revenue and tax as the service finance projection works them out (`services` `visitRecognizedRevenue`: package use or the paid price, later package events, refunds), against recorded or scheduled direct costs (the schedule in force that day: the latest one starting on or before it, one indexed read). A visit never paid contributes nothing; a fully refunded visit was still delivered, so its cost stays. Stay cost schedules are a later step. Margin counts in proportion to the share of spend it covers.
  - **Tier:** Bronze / Silver ฿25k / Gold ฿75k (VIP) / Platinum ฿200k on the **tier basis**: lifetime net spend, except that a partly refunded payment counts at what was paid. For a receipt the rule applies to the whole receipt: while any of it is still paid, every share credited from it (stay or extras, to the payer or a guest) counts at what was paid. A receipt whose records weren't all read (a capped read) counts toward spend at its known net and adds nothing to the tier basis, so a refund that wasn't read can't raise the tier. **A booking's money counts toward the tier only once the stay has started** (attendance recorded, or check-in today or earlier), for the guest's payments and a receipt's stay share alike: a prepayment months ahead doesn't confer a tier, and spend still shows it. The row is recomputed on the check-in day, and check-in, cancel and reopen also queue the payers of the booking's receipts. **A cancelled booking's money counts at net, never at gross** (the guest's own payments and a receipt's stay share for it alike): money kept under a cancellation policy isn't a stay paid for, so a ฿100k payment with ฿90k refunded on cancellation adds ฿10k. Voids, full refunds and link or payer corrections lower the basis; partial refunds don't. The tier is the highest reached. Within 30 days of a promotion, if the basis falls below that tier, it returns to the tier the basis supports, never below the tier held before that promotion. Falling back to that earlier tier restores its own promotion date and floor, and the clawback continues down while each step is still inside its own window, in one recompute. A partial recompute (read cap or budget reached) never lowers the tier.
  - **Merging tiers:** the kept customer keeps the higher tier. When the merged customer's higher tier can still be taken back, its floor becomes the higher of the kept customer's own tier and the merged one's floor. Between equal tiers, the stronger protection stays: the one whose window has expired, or else the older promotion.
  - **Lifecycle:** New (no completed stay or paid visit yet), Active ≤180 days (or staying, or a stay booked), Drifting 181–365, Lapsed 366–730, Lost >730, from the later of the last completed stay and the last paid non-room visit. A checked-in stay is in house until its check-out is recorded, even past its check-out date (recorded attendance first, as in Phase 2).
  - **One currency (THB).** Other currencies are left out and flagged, as on the Phase 1 Money card.
  - **Access:** everyone who can see the booking Customer card or Today's View customer link (company-wide staff with `customers`) sees the tier badge, without the word VIP. VIP, the score, its components and margin need company scope plus service finance (`marketingAccess` `serviceFinance`); the server returns them to no one else.

- **What Unpaid counts (Phase 3b), decided 2026-11-30:** Unpaid is the live amount still owed on open bills. A bill is left out only when **its amount is uncertain**: a payment in flight or needing a check, rows changed (a stay, appointment, product or package that no longer matches), a coupon needing review, or a pending manager approval. A bill that is only **blocked from collection right now** (the payments cutover pause, a branch or stock problem, a row limit) still counts, because the money is still owed.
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

- **The header shows Balance due during a payment recovery.** While a payment is being recovered, the order header shows the bill's Balance due, but the recovery panel asks for the smaller remainder kept aside. Pre-existing on main (found in the Customers Phase 3b review).
- **Approval sends can hide an item-save error.** Sending a custom-item approval runs through `run`, which clears the page error when it starts, so an earlier item-save error that fails while the prompt is open can be hidden behind the modal or cleared (as on main). Fix: keep item-save errors across approval writes and show them inside the prompt.
- **A stale approval success can close a newer prompt.** Pressing Escape while an approval request is sending, then opening another prompt on the same sale, lets the first request's success close the newer prompt. Fix: guard the close with a prompt instance id as well as `saleId`.

## Phase 2 notes

What shipped (`convex/bookings/guestLinks.ts`, `convex/bookings/private/guestLinks.ts`):

- **Link fields.** `bookings.customerId` is the staying guest (orders.customerId stays the payer). `customerLink` records the source (`auto` or `staff`), when and by whom; `customerLinkReview: 'pending'` flags stays for review. Indexes: `by_customerId_and_checkIn` (profile stays, merge queue) and `by_customerLinkReview_and_checkIn` (review queue). Link history uses `recordChanges` with entityType `bookingCustomer` (kinds `linked`, `unlinked`, `left_unlinked`, `review`, `merged`, `undone`), not the booking history, which managers can read.
- **Contact rule.** Runs when a booking is created, when a stay becomes eligible again (reopen, restore), and when `editBooking` changes who the guest is: the canonical phone (E.164, Thailand by default; its digits when it can't be parsed) or the normalized email. A reformat such as 0812345678 → +66812345678 doesn't re-run it. Candidates are found by any stored digit form of the phone (`phoneLookupDigits`: every Thai shape, and the `+`, `00` and bare country-code forms of international numbers) or the normalized email, among active customers (not archived or merged). For a cancelled booking or an unpaid online hold past its deadline the outcome is "no auto link and no pending review". The status-change hook in `writeBooking` acts on eligibility only:
  - **Becomes ineligible** (cancel, hold expiry, deadline lapse): any auto link and pending review are cleared, with no customer reads. Staff decisions stay. So a hold that expires, or a stay staff cancel, leaves Needs review.
  - **Becomes eligible again** (reopen, restore): the contact rule runs normally.
  - **Stays eligible** (confirm, payment recovery): nothing happens, with no customer reads and no writes, so a confirmation never undoes a completed merge or a staff decision.
  - **Auto-link needs canonical identity:** exactly one candidate, whose phone parses to the same E.164 as the guest's, or whose email is exactly the guest's. Both phone fields must be wholly a phone number (Unicode dashes and spaces read as ASCII, then `looksLikePhone` on the whole trimmed value, then parse), so free text such as "Do not use 0812345678" on a booking or an older profile confirms nobody. A digit-form match that doesn't confirm goes to review (for example, a Thai profile saved as `687751234` against a New Caledonian `+687751234`).
  - More than one candidate, including a phone and an email that name different customers, also goes to review. No candidate leaves the stay unlinked.
  - When the rule re-runs on an auto link and the linked customer still confirms the new contact, the link is kept. A staff decision (link, unlink, or leave unlinked) is never changed by the rule.
- **Accepted risk: auto links come from unverified booking contacts.** They are marked `auto`, shown only to company-scope staff, and staff can unlink. Phase 3 metrics must treat auto links as unconfirmed where it matters.
- **Existing bookings.** `bookings/guestLinks:linkExistingBookings` is an operator command. It checks 100 bookings a batch, oldest first, skips any already decided and any cancelled booking or lapsed hold, and schedules the next batch. Rerunning from any cursor is safe. A stopped chain resumes from its last returned or scheduled cursor. It is not run automatically (see the deploy checklist below).
- **Review surface: a "Needs review" view in the directory** (`/admin/customers?view=review`, tab count up to "99+"). This was simpler than a new route, because it needs no new access sub-path. It lists stays checking in today or later first (soonest first), then earlier stays (newest first; the first page starts there when nothing checks in today or later), and pages with manual Previous/Next and a fixed server page of 10, like the directory, because production Convex ignores row caps with a reactive end cursor and each row reads its contact matches. An emptied later page offers Back to the first page. Each stay shows its dates, guest contact, why it waits ("2 possible customers", or "Phone doesn't match exactly" with both numbers as "+66 …1234" so the difference is visible) and masked matches (with View in a new tab). The page is kept in the tab's session while staff open a booking and come back, for that Bangkok business date only (its cursors belong to that day's ranges). Staff can Link a match, use Other or new customer (the directory's masked search with Previous/Next and the guest's own masked contact for comparison, or New customer prefilled from the guest, whose duplicate check offers "Link to this customer" / "Link kept customer", once per customer, and no archived matches or archived kept customers), or Leave unlinked. Each choice shows a toast with Undo, and focus moves to the next stay (or the list heading); Undo lands back on the restored stay.
- **Staff link/unlink.** The profile's Stays section reads two bounded index ranges: upcoming (check-in after today, soonest first) and earlier (latest first), so the next arrival is always on the first page. Recorded attendance decides the group first in both ranges, so a stay checked in early shows under Staying now. Each stay shows booking and stay status and link source, with Open booking and Unlink. Link a stay offers up to 10 stays matching the profile's phone or email (read 50 per contact form, leaving out the profile's own and stays staff unlinked). It is hidden for archived and merged profiles. Taking a stay from another customer asks first, naming them with their masked contact and link source. A successful link closes the dialog, so the page toast shows, and focuses the stay; dismissing the dialog returns focus to Link a stay, as Choose customer and Other or new customer return it to their buttons. The booking detail has a Customer card for company-wide staff only: View customer, Unlink, Change/Choose customer, Leave unlinked, and a Needs review badge linking to the queue; focus returns to Choose/Change customer after each change. Writes send the link state the screen showed (customer, source, review), so a change made meanwhile, including another tab's Leave unlinked, is refused instead of overwritten.
- **Undo is server-side and audited.** Every link change's history row stores the exact fields before and after (customer, source, linked at/by, review) and the guest identity it was decided for (identity phone, normalized email and normalized guest name; the rule itself stays contact-based). Each write also points the booking at its row (`customerLinkChangeId`), in the same transaction, from every writer: the contact rule, staff link/unlink, merge moves, the existing-bookings job and Undo. `undoGuestLinkChange({ bookingId, changeId })` restores the fields from before that change: an auto link comes back auto, and an untouched stay comes back undecided. It is refused:
  - unless the change was made by staff (link, unlink, leave unlinked, a review resolution); system rows (the contact rule, lifecycle cleanup, merge moves, the existing-bookings job) carry `origin: 'system'` and can't be undone;
  - unless `changeId` is the booking's `customerLinkChangeId` (so A→B→A can't be overwritten by an old Undo);
  - when it would put an auto link or pending review back on a cancelled or expired stay;
  - when the stored snapshot is incomplete;
  - when the guest changed since ("The guest on this stay changed since; link it again instead.");
  - when the earlier customer was archived ("Restore <name> first.") or merged ("<name> was merged into <kept>; link the stay there instead.").

  It writes its own `undone` row.
- **Checkout approvals.** The approval fingerprint leaves out the booking's guest-link fields (other fields keep their format), so resolving a link or running `linkExistingBookings` never makes a pending room-line approval stale.
- **History access.** `bookingCustomer` history in the generic `settings/recordHistory:list` requires the `customers` capability plus company scope, with or without an entity id.
- **Merge.** `moveMergeBatch` moves up to 100 orders per batch, then (once orders are done) up to 100 stays, keeping each link's provenance. The job records `movedBookings`. Each stay is on exactly one customer at all times, so it is never counted twice or lost mid-merge. Archived and merged profiles are refused for new links. Archiving a customer is refused while a merge into it is running ("Finish the merge into this customer first."); if the kept customer is somehow archived or a profile changed anyway, the worker stops without moving anything, records why on the job, and the progress says so in plain words (e.g. "Merge stopped: the kept customer is archived. Restore it, then Resume merge."). Resume returns that reason rather than throwing, so the record commits and the profile shows it. Starting or resuming a merge whose source still has linked stays needs the `customers` capability plus company scope. Staff without company scope don't see `movedBookings` in the shared profile's merge progress or in customer history. Accepted: the refusal itself reveals that a source has linked stays.
- **No payer default from the staying guest:** booking contacts are unverified and drafts can be shared; staff choose the payer. Checkout's payer stays an explicit staff choice, as in Phase 1.
- **Today: extended the existing board, no new route.** `/admin/today` and Hotel's Today strip already cover Arriving, Leaving and In house (from recorded `stayStatus`, otherwise booked dates) with Open booking. Company-wide staff now also get "View customer" for linked guests (`todayCustomerLinks`, at most 200 ids). `/admin/customers/today` is not built, so no branch sub-path exceptions were needed. No new unpaid amounts were added; the existing Balance due tile is unchanged.
- **Access.** All new endpoints are `staffQuery`/`staffMutation` with `capability: 'customers'` and `requireCompanyScope`. `getForAdmin`, `listForAdmin` and the booking history return no link fields.
- **Money unchanged.** Stays show no amounts and the Money card is unchanged. There is no Stays count, to keep the reads bounded and simple.

**Deploy checklist (required):**

1. After the production deploy, run once:
   ```sh
   npx convex run --prod bookings/guestLinks:linkExistingBookings '{"cursor":null,"chain":true}'
   ```
   **The Needs review queue fills up after it runs:** every existing stay whose contact matches several customers, or whose match doesn't confirm, lands there.
2. **Rerun it periodically.** The rule runs only when a booking is created or its guest contact changes. A customer profile created later (for example at Checkout) doesn't pick up that guest's earlier stays until the job runs again. Reruns only look at stays that are still undecided.

Deferred:

- Branch attribution (property→branch) and branch-scoped manager access: needs the multi-branch foundation.
- The design's dedicated `/admin/customers/today` board, To chase queue (Phase 4), balance and expiry rows (Phase 3 ledgers), score and tier (Phase 3).
- Directory views In-house, Arriving and Lapsed: these need indexed per-customer summaries (Phase 3 `customerMetrics`).
- A visible link-history list per stay: the audit rows exist (`recordChanges`, `bookingCustomer`); the UI shows only the current link's source and time.
- Multiple staying guests per booking: only the lead guest is linked.
- Desk and Service projections (design §B/§E): the pages stay company-wide staff only.
- The directory's Stay status and Last stay columns: they need Phase 3 per-customer summaries.

## Phase 3a notes

What shipped (`convex/shared/customerValue.ts` rules, `convex/pos/private/customerValue.ts` computation, `customerValueQueue.ts` queueing, `convex/pos/customerValue.ts` endpoints):

- **`customerMetrics` stores facts, not results:** spend and the tier basis, the earned tier, completed stays and the last one, the last day with paid non-room activity, the stay in house or next booked when computed (the *held* stay), and the margin inputs. Stay status, lifecycle, recency and the score depend on today, so they are worked out when read, for the caller's resort date; none of them goes stale. A held stay that has ended since counts as completed when read. One row per canonical customer (merged customers have none), recomputed from the source records, never adjusted by deltas, and kept off `customers` so a recompute never bumps the revision Checkout reviews.
- **One read budget per recompute.** Every read (receipts, stays, their payments and receipts, the merge chain, visits and their service finance) counts against one shared budget (`lib/readBudget`, about half of Convex's limits). When it runs out, the recompute stops and marks the row partial ("Counts the latest 100 receipts, stays and visits only."); it doesn't continue in another transaction. Single ranges are still capped as on the Money card. A test with Convex's transaction limits enforced checks this.
- **Merge chains:** visits (which keep their profile id after a merge) are read for the customer and every profile merged into it, however long the chain (A→B→C), as the profit report's history does.
- **Queueing a recompute:** a change marks the affected rows `stale` and schedules one recompute each (nothing more while a row is already queued). A receipt queues its payer and the guests of the stays it paid, found through its stay payment rows: both voids, line refunds, payment corrections (both payers), linking or unlinking a paid line, return payouts, appointment refunds from a receipt, and stay refunds of receipt money. Settle queues only the payer (each stay's guest is queued by its stay payment, through `writeBooking`). `writeBooking` queues the guest only when a field the value reads changes (status, attendance, dates, currency, stay money), so notes and refund evidence don't; recorded check-in/out queues the guest; `writeLink` queues the customers before and after; appointment changes queue the visit customer; create, archive and restore queue the customer (archive also leaves the views at once). Merge start removes the merged customer's row, carries its earned tier to the kept customer and queues it; each merge batch that moves receipts queues the kept customer again.
- **Nightly refresh** (cron 00:15 resort time, `refreshNightly` then `refreshNext`): each step claims one row (marks it attempted: not queued, due again tomorrow) and schedules its recompute (`refreshOne`) apart from the next step (paced 250 ms apart, so a run over every customer doesn't start all their recomputes at once), so a recompute that fails or aborts can't hold up the rows behind it. First queued rows, then rows whose stays moved on by date (`refreshOn`: the earlier of the day after the held stay's check-out, unless it is checked in and waits for its recorded check-out, and the day after the next check-in, when `nextIn` moves to the stay after it; unset when neither is a calendar date), then the **100 least recently computed rows** (`by_computedAt`). That rolling part recomputes every row within a few days, which picks up backdated cost schedules and any change no hook queued. A customer whose recompute fails is tried again the next night; it keeps its last computed time, so a customer never counted still shows only "Updating…".
- **Arriving uses its own field** (`nextIn`, the next check-in not yet arrived), separate from the held stay, so a guest moving villas on the same day is both departing (In house) and arriving.
- **Directory:**
  - Views: In house (soonest check-out first; checked-in guests stay until their check-out is recorded, overdue ones included), Arriving (today), Lapsed (most recent visit first) and, for finance, VIP (highest spend first). All can be sorted by Last stay or Lifetime spend.
  - Each view is one `customerMetrics` index range compared with today (In house scans at most 200 rows a page, so a page can come back short), with fixed manual Previous/Next pages of 20 and the view in the URL (`?view=inHouse`, `?sort=spend`).
  - Paging and saved cursors are keyed by business date, so a page from before midnight reopens at page one.
  - A text search keeps search order and hides the sort.
  - A VIP link shows All until finance access is confirmed (no refused VIP query is sent); without access it switches to All in the URL too.
  - A customer with no value row yet shows "Updating…", like one not yet counted.
  - Columns: Customer (with the tier badge), Stay status (Departing today, In house, Arriving today, Arriving <date>), Last stay and Lifetime spend. The Phase 1 Last order column (two order reads a row) is gone.
  - A row being recomputed shows "Updating…", and a row never counted yet shows only that.
- **Profile:** a Value card under Money: tier (with how much more to the next), lifecycle with the last visit, last stay with how many stays were linked automatically, and lifetime spend, each with a plain-words line. Finance also sees the score, each part with what it means for this customer, VIP, and "Margin covers services only". Until the first calculation lands the card shows only that it is updating.
- **Tier badge** on the booking Customer card and beside Today's View customer link.

Simplifications, and why:

- **One customer per recompute transaction:** with the read budget at about half of Convex's limits, two heavy customers in one transaction could pass them. The rows themselves are the work queue, as in the merge job.
- **A budget, not chained pages:** a customer whose records don't fit one recompute is marked partial rather than paged across transactions. Tiers keep their highest level outside the clawback window, so a partial recompute can't demote anyone after 30 days.
- **Clawback by basis, not by receipt:** within 30 days of a promotion, the tier follows the basis down; the receipt behind the promotion isn't traced.
- **Retention's Commitment counts booked stays only** (not upcoming appointments or active vouchers), and Reviews aren't linked, so Retention's 90 available points scale to 100.
- **Refunds with no payment and no receipt** come off the guest; a refund recorded on a receipt but not against a payment follows the receipt's own rule (Money card).

**Deploy checklist (required):**

1. After the production deploy, write the rows for existing customers once:
   ```sh
   npx convex run --prod pos/customerValue:writeCustomerValues '{"cursor":null,"chain":true}'
   ```
   It queues 100 customers a batch (adding missing rows), then starts the refresh chain. Until a customer's row is first computed, the directory and profile show "Updating…". Rerunning from any cursor is safe. If the chain stops, run `npx convex run --prod pos/customerValue:refreshNext '{}'` to restart it (the nightly cron also does).
2. Run it after Phase 2's `linkExistingBookings`, so linked stays count from the first recompute (a later link queues the customer anyway).

## Phase 3b notes

What shipped (`convex/pos/customerHistory.ts` endpoints; `private/customerTimeline.ts`, `customerLedger.ts`, `openBills.ts`, `customerReads.ts`):

- **Timeline** (`customerTimeline`), replacing the profile's Orders list (`listCustomerOrders` stays for Checkout's customer dialog). One list, newest first, grouped by month, for the customer and every profile merged into it (the reverse merge chain, as 3a reads visits):
  - stays (`bookings.by_customerId_and_checkIn`, at the check-in's resort midnight);
  - receipts, paid or voided, at their receipt time (new index `orders.by_customerId_and_paidAt`), each with its refunds from the one receipt classification (`classifyReceipt`: money in less what is still paid), a commerce receipt's returns at their recorded value with voucher credits (`rowsReturned`, as Checkout's receipt), or Voided / no money received;
  - completed and no-show visits (`attendeeId ?? reportCustomerId`, at their end);
  - package and voucher ledger events (`sessionUses`, `voucherEntries`) of the instruments the profiles own;
  - stay link changes (`recordChanges` `bookingCustomer`, read for each profile's latest 100 stays) and profile changes (`recordChanges` `customer` of every profile in the chain: created, edited, archived, restored, merges with the other profile's name and what moved; a merge is written to both profiles, so a merged-in profile's copy as the merged one is left out).
- **Paging:** fixed pages of 20 rows with Older / Newer. Every row has a position: its time, then its source (a fixed order of source names), then its `_creationTime` (Convex appends it to every index); the cursor is the last row's position. Each source reads just after it, at most 21 rows, with `.take` (no `.paginate()`, no reactive end cursor): a later source's rows at the cursor's time, the cursor's own source's rows at that time with an earlier `_creationTime`, then older ones. A row shows once every source that stopped early has read past it, so no row is skipped or repeated however many share an instant. A row that isn't the customer's to show (another attendee's visit, an unpaid order) still takes its place, so a page can show fewer than 20. Everything counts against one read budget; when it runs out the page is shown with "some events on this page may be missing".
- **Packages & vouchers** (`customerBalances`): each package grant (`sessionGrants.ownerId`, new index `by_ownerId_and_expiresAt`) and voucher (`vouchers.customerId`, index now `by_customerId_and_status_and_effectiveExpiresAt`) the customer and its merged-in profiles own. Per profile, the ones not yet ended are read first through those indexes (at most 50 of each), then up to 50 ended or closed ones, so old ones never crowd out what can be spent. Each row: what is left (the stored balance Checkout spends from, paid plus goodwill), when it ends (valid through the day before its exclusive end), when it was last used (latest `use` / `spend` entry), the selling branch, and its state. Whether it can be spent is Checkout's own rule (`benefitUse` `voucherSpendable` / `grantUsable`, which funding, recovery and package coverage now call too): active, not paused, not held by a return in progress, not ended. Paused and held balances stay on their rows; usable ones ending within 30 days are marked. Ends are worked out for the caller's resort day (`today`, validated as in 3a), so a voucher ends at midnight without a refresh. The Money card's **Balances** tile sums only what can be spent now and says "May be more" when a cap or the read budget hid a spendable one.
- **Unpaid** (`customerUnpaid`) on the Money card, replacing the Open bills count: "Unpaid ฿X across N open bills" for the latest 20 open bills, each priced exactly as Checkout's order view (`receiptTotals` over the bill's rows: discounts, the coupon's row shares and deposits paid elsewhere), less what a payment in progress has taken (shared `stillToCollect`, which Checkout's pay panel and now its order header use too). Each bill links to Checkout. Only bills Checkout would take payment on as they stand are added up; the rest are listed with why:
  - **Check payment:** Checkout would ask staff to check or recover a payment first: a part whose outcome isn't known (`needsPaymentCheck`), a refused or recovering payment, or, once the payments cutover started, any registered direct pay panel (`directPanelsHold`, the rule `openDirectPanel` uses for `previous.check`).
  - **Waiting for approval:** a manager request is still pending (`pendingApproval`, which Checkout's `assertNoPendingApprovals` now calls).
  - **Coupon needs review:** the coupon no longer fits or its saving changed (`couponCheck`, which Checkout's payment check now calls), or the order stores a coupon problem. Its dates are checked for the caller's resort day (`today`, required and validated, as Balances), so a coupon ending tonight is flagged from midnight.
  - **Rows changed:** a stay, appointment or fee row changed since it was added (Checkout's `sourceIssue`, through budgeted reads), or, in attempts mode, a product, package or voucher row no longer matches the catalogue: the sale review that starts a payment (`prepareCommercePayment`, planning, read-only) refuses it with a row refusal (`catalogue_changed`, `handover_changed`, `package_review_required`, `sale_disabled`, `voucher_face_value`, `coverage_changed`). Its other refusals only block collection, so the bill still counts.
  - **Not checked:** the read budget ran out first. Bills in other currencies aren't added up either; more than 20 bills is said in plain words.
- **Access:** all three need the `customers` capability plus company scope. None returns finance-only fields (no paid/goodwill split, score, margin or VIP).

Simplifications, and why:

- **Refunds and voids are part of their receipt's row,** not separate rows at their own time: refund rows have no customer index, and a per-customer refund range would need a new index on several refund tables.
- **Vouchers count only when they carry an owner** (`vouchers.customerId`). Checkout sells vouchers as bearer instruments without an owner today, so most sold vouchers don't show on a profile; package grants always have one (the payer). Linking a voucher to its buyer would be new data, not a projection of existing records.
- **Stay link changes are read for the profile's latest 100 stays.** A stay since unlinked from the customer is no longer on its index, so its unlink shows only while the stay is on a merged-in profile.
- **Unpaid covers the customer's own bills**, as the Money card does; during a merge, bills still on the merged profile show there until moved (the card already says a merge is moving orders).
- **getOrder shows a payment's vouchers as one amount** (`voucherAmount`): voucher ids authorize spending, so only the owning till's resume sees each voucher.
- **No voucher or package id reaches a Customers screen:** ledger rows are keyed by their place (`voucher:0`), and timeline cursors name a package or voucher source by its creation time in base 36.
- **A payment already collecting counts at what it still has to collect:** its amount was fixed when it started, so only a pending manager request holds it; the coupon and the sale review aren't run again.
- **The sale review plans as the viewer at manager level,** so who is looking never changes Unpaid: a switch open to managers only, or a cashier limit, only blocks collection. `coverage_changed` (a package session that no longer covers its visit) is a row refusal too.
- **The ledger lists what it read when the budget runs out:** rows for instruments already read are kept (without their branch, last use and masked code once the budget is spent), and the list says "Not every package or voucher could be read."

- **The timeline keeps a quarter of its read budget to show the page it found:** finding rows stops at three quarters, alias and instrument discovery included (keeping what they found), and the kept profile's own rows are read before any merged-in profile. A receipt whose refunds can't all be read (a capped read, or the budget) still shows, with "refunds couldn't be read here".
- **Spendable ignores the branch:** Checkout also requires the selling branch; the profile is company-wide, so each row names its branch instead.

Risks:

- **An unlink drops off the former customer's timeline once the stay moves:** link changes are read per stay from the customer's stays. A real fix needs an index on link changes by customer (a later step).
- **A stay whose check-in is moved across a page boundary between page loads can show twice** (or not at all): its position is its check-in.
- **Rows of one source with exactly the same `_creationTime` (for example from an import) can drop out of paging:** the cursor resumes strictly after the last shown row's `_creationTime`. Likewise two packages (or two vouchers) with the same creation time would share a source name in the cursor.

**Deploy checklist (Phase 3b):** the new indexes (`orders.by_customerId_and_paidAt`, `vouchers.by_customerId_and_status_and_effectiveExpiresAt`, `sessionGrants.by_ownerId_and_expiresAt`) are built at deploy. If `convex deploy` asks to confirm a synchronous index build on a large table, confirm it. Nothing needs running afterwards.

## Phase 4b notes

What shipped (`convex/pos/customerConsent.ts`, `convex/pos/customerOutreach.ts`; `private/consentModel.ts`; `shared/customerConsent.ts` for the channels, sources, wording and occasion dates):

- **Consent (PDPA).** `customerConsents` is append-only: one event per channel each time staff record a grant or a withdrawal, with the source (in person, phone call, written form, message from the guest), the staff member, the time and the wording version shown (`MARKETING_CONSENT_V1`, shown in the dialog). A channel's state is its latest event; with none it is Not asked, which is off. Recording a channel already in that state adds nothing. Withdrawals are recorded, never deleted. A merge re-points the merged profile's events to the kept customer (their content never changes), so each channel's state is the latest event across both. The profile's Marketing consent card shows each channel's state, when, how and by whom, Record consent, Withdraw (agreed channels only) and the latest 20 events.
- **Occasions.** `customers.birthday` and `customers.anniversary` as `MM-DD` (29 Feb allowed; it falls on 28 Feb in other years), edited in the profile's Edit dialog and shown under the contact line. Written by `setOccasions` (Customers plus company scope, audited as `customerOccasions`), not Checkout's shared `updateCustomer`, so they never reach Checkout's customer screens and don't move the revision Checkout's edits check. A merge fills occasions the kept customer lacks.
- **Outreach tasks.** Nothing is ever sent. A nightly run (00:30 resort time) makes `followUps` tasks of the new kind `outreach` (with a `trigger`), once per `sourceKey`, only for a customer with at least one agreed channel: a review request for each stay completed in the last 14 days (`review_request:<stay>`, until 14 days after check-out); a return offer for a Lapsed customer (`return_offer:<last visit>`, so once per lapse; open 30 days); a birthday or anniversary 14 days ahead (`birthday:<date>`, once a year; open until the day). They show in To chase under a new **Outreach** filter (and All) and on the profile card, with the channels the guest agrees to now. Log outcome asks for the channel used and refuses one without active consent at that moment; outreach offers "Message sent" instead of "Paid", and can be marked done. A withdrawal that leaves no agreed channel closes the customer's open outreach. The nightly run first closes outreach past its last day.
- **Audiences (Marketing, count-only).** The same run counts, per channel with active consent and for any channel: review-request eligible, return-offer eligible (Lapsed), birthdays and anniversaries in the next 14 days, and packages or vouchers ending within 14 days. Stored in `outreachAudiences`; `pos/customerOutreach.audiences` (Marketing `view`) reads only the latest ready snapshot and returns no names, contacts or ids. Shown as an Audiences card below the Marketing dashboard.
- **Bounds.** The run is a chain of calls, each one page of at most 50 source rows (one `.paginate()`), five consent reads per customer, at most 400 calls (then the snapshot is marked partial). Task creation updates that customer's To chase row at once.
- **4a leftovers.** `markCustomerValueStale` marks To chase only when it schedules, so a rerun of `writeCustomerValues` can't leave rows stale with nothing queued. To chase rows record `staleAt`; the refresh chain claims only rows marked more than 10 s ago (or by the operator job, `staleAt` 0), so it doesn't race a recompute a hook just scheduled. The review picker filters by villa (`by_property_date`). Today's link reads "To chase: N due now".

Decisions and deviations:

- **No guest-facing consent capture.** Staff record consent; a checkbox in the multilingual guest booking flow is left for later.
- **No review-request token link.** The app has no guest review submission path (reviews are added by staff; the post-stay email asks the guest to reply), so per the brief none was built: a review request task records its outcome, and review linking stays staff-only.
- **One task kind with a trigger**, not four kinds: To chase keeps one index range for outreach per customer and per queue filter.
- **Allowed channels are read live**, not stored on the task, so a later grant or withdrawal shows at once. Consent recorded today makes a task the next night.
- **Return offers cover every Lapsed customer once per lapse**, not only those who became Lapsed that night, so a guest who agrees to marketing while Lapsed gets one. They close after 30 days if not done.
- **Audiences count customers**, not stays: a guest with two stays in the review window counts once.

Risks:

- **The existing post-stay email** (`queue review emails`, sent when guest emails are on) asks the guest to reply about their stay without checking marketing consent. It is a booking lifecycle message, unchanged here; decide whether it needs consent.
- **Small audiences can single out a guest** (a count of 1 for a channel). Marketing sees counts only, but no minimum is applied.
- **A merged profile's consent moves in the merge's last batches**, after orders, stays and follow-ups; until it has moved, the kept customer's channels may show Not asked.

**Deploy checklist (Phase 4b):**

1. The new tables and indexes (`customerConsents`, `outreachAudiences`, `customers.by_birthday`, `customers.by_anniversary`, `customerChase.by_active_and_outreachDue`, `customerChase.by_stale_and_staleAt`, `followUps.by_customerId_and_sourceKey`, `followUps.by_outreachUntil`) are built at deploy. Confirm a synchronous index build on `customers` if `convex deploy` asks.
2. Nothing to run once: no customer has consent at deploy, so the first nightly run (00:30 resort time) makes no tasks and writes the first audience snapshot. To see the card before then: `npx convex run --prod pos/customerOutreach:outreachNightly '{}'`.

## Phase 4a notes

What shipped (`convex/pos/customerFollowUps.ts`, `convex/pos/customerLinks.ts`; `private/customerChase.ts` (recompute and writes), `private/followUpModel.ts` (tasks, due fields, merge moves), `private/customerChaseQueue.ts` (queueing)):

- **To chase summary (`customerChase`, one row per canonical customer).** Kept off `customerMetrics`, so a follow-up write never recomputes value. It stores what is due, worked out from the source records:
  - **Balance:** the bills Unpaid adds up, read by Unpaid's own reader (`openBills` `readUnpaid`, shared with the Money card), planned company-wide at manager level as Unpaid plans for any viewer. Only bills that still owe something count (a comped ฿0 bill doesn't). It is due from the day the bill was opened, or the latest check-out of the stays it charges when that is later (from the bill's header and its stay rows, which Unpaid's reader already reads, so a stay attached to a cart whose header names no booking still counts), so an in-house guest's bill isn't overdue before departure. The row keeps the bill to open first (an order id, which Checkout already shows).
  - **Expiring:** the soonest usable package or voucher (the ledger's rows, so Checkout's own spend rule) whose last day is within 14 days, with its name and how many end in that window.
  - **Follow-ups:** open manual follow-ups and the earliest due date. They are read in the order they are due (`openDue`: the due date, or the snooze date when later; indexed), at most 50, so a cap (a merge can bring more) never hides the soonest. The profile card lists the 10 soonest and says how many more.
  - Each filter (All, Balances, Expiring, Follow-ups) is one index range on its own due field, set only while its reason applies; ascending order is overdue, then today, then upcoming. A snoozed balance or expiry is due when its snooze ends.
- **Queueing.** `markCustomerValueStale` also marks the To chase row (so every 3a hook: settle, void, refunds, corrections, links, visits, merge, create, archive), plus: every draft-bill edit (`editableOrder`, the one gate for line, coupon and customer edits), payer links, discard and restore, every payment attempt write that changes its status or parts (start, cancel, recovery, swap, a refused settlement or review, parts instructed or recorded, plan changes), each reusing the order the command already read, manager approval requests and their resolution, a direct pay panel registered or removed (closed, reconciled, retired), every commerce effect on an order (`bumpOrderCommerceRevision`: instruments sold, used, returned or voided, queueing the selling order's payer), and a voucher spent or package session used (queueing its owner). One recompute per stale row is scheduled, 5 s after the first change, so a burst of edits on one customer (a bill being built, a merge) shares one recompute; the marks in between find the row already stale and schedule nothing. The nightly chain (00:20 resort time) claims queued rows, rows whose instrument entered the 14-day window or ended (`refreshOn`), and then the 100 least recently computed rows (as 3a, moving past each by its computed time and creation time, so rows computed in the same millisecond are each taken once), which picks up time-based changes no hook sees (a coupon ending at midnight) and any missed hook.
- **Follow-ups (`followUps`).** One table for manual tasks and the staff state of derived items: customer, kind (`manual`, `balance`, `expiring`: the source key), status (open, snoozed, done), owner, due date (manual), snooze-until, last outcome with its time and author, and a revision. A derived item gets its task the first time staff act on it, and the recompute closes it (`cleared`) only once the item is known to be over: no bill counts, none is blocked for now (a pending approval, a payment to check, a coupon or rows to review, not checked), there aren't more than 20 open bills and the reads weren't cut short; for an expiry, nothing usable ends within 14 days, nothing is paused or held by a return in progress, and the instrument reads weren't cut short. A payment still collecting, even with nothing left to take, isn't settled yet. While blocked, the item leaves the queue but its task keeps its owner and comes back with it. The next balance after a cleared one starts fresh. Derived items can't be marked done: the source record decides. Every change appends a `customerFollowUp` row to `recordChanges` (the outcome history). Writes send the revision the screen showed (null: no task yet) and are refused when it moved ("Someone changed this. Review it again."); the screen sends the task's own id with its revision, so a write meant for a task since closed never lands on its replacement; a dialog sends the task and revision it was opened on. A snooze moves the due date to a day after today and after the current due date (checked on the server too): the item stays in To chase under Upcoming. Logging an outcome wakes a snoozed item. A customer may have at most 50 open manual follow-ups. Merge moves follow-ups after stays (up to 100 a batch); a derived task the kept customer already has is closed as `merged`. The merged customer's row is removed at merge start.
- **Screens.** The directory's To chase tab (`?view=chase&filter=`), fixed pages of 20 with Previous/Next. Each row: guest, reason with amount or last day, due (Overdue · date, Today, date), owner, and one next action (Open checkout, View ledger, or Log outcome), plus a menu (Assign to me, Snooze…, Log outcome…, Mark done for manual tasks). The profile's To chase card sits beside Money, with Add follow-up. Today (`/admin/today`) and Hotel's Today strip link "To chase: N due today" (due today or overdue, up to 99+) for company-wide staff with Customers. No `/admin/customers/today` board.
- **Chats (decided after the audit: no automatic linking).** `conversations.customerId` with a staff-only `customerLink`. Nothing links by itself. A WhatsApp chat nobody has decided yet (never linked or unlinked) shows a one-tap suggestion, "Phone matches Mia Chen · Link", in the chat details, and the profile's Chats section lists the WhatsApp chats its phone suggests. It appears only when the sender's own number (the channel's wa id, as E.164) is exactly one active customer's phone and no other active profile holds that number in any stored digit form (`phoneMatchDigits`: the lookup forms plus an international number saved with its trunk zero, `+44 (0)20 …`). Staff confirm with one tap (`confirmChatSuggestion`, which checks the match again and refuses if it changed), which writes a normal audited staff link. Chats' own inbox and chat detail never return a chat's customer link. Web chat contacts are typed by the guest and LINE, Messenger and Instagram give no phone or email, so those are linked from the chat details (search customers) or the profile (chats from the profile's phone or email, or a search). Once staff link or unlink a chat, its number suggests nobody. History: `conversationCustomer`.
- **Reviews.** `reviews.customerId`, linked and unlinked by staff only; the villa review editor (`catalog/adminReviews.list`, open to branch managers) returns catalog fields only, never the link, from the profile, never by author name (the dialog says a matching name isn't enough). The link dialog pages reviews with fixed Previous/Next pages (no reactive end cursor). The profile lists rating, date, villa and status (verified stay or not; reviews have no other status). History: `reviewCustomer`. The token link arrives with 4b's review request.
- **Timeline.** Linked chats (`h-chat:<profile>`, at the chat's start) and reviews (`i-review:<profile>`, at the review date's resort midnight) are new sources under the 3b cursor rules, validated against the exact source names.
- **3b leftovers.** Unpaid: a payment with nothing instructed yet falls through to the coupon, sale and source checks with what it still has to collect. `ownedBenefits` fills a caller-owned list, so instruments read before a budget stop part way through a merge chain keep their rows. `ledgerRows` stops at 8,000 rows and reports the ledger cut.
- **Access.** Every endpoint is `customers` plus company scope; nothing returns finance-only fields; no voucher, grant or credit id reaches a Customers screen (derived items are addressed by kind, manual ones by their own follow-up id). Follow-up and chat or review link history in `settings/recordHistory:list` needs the same access.

Simplifications, and why:

- **A sibling table, not `customerMetrics` fields:** value recomputes are heavy and follow-up writes are frequent; keeping them apart means a claim or snooze patches its due fields at once without a recompute.
- **One task per derived item per episode, keyed by kind:** no instrument id is needed as a source key (ids authorize spending), and a cleared balance or expiry closes its task, so a later one starts unclaimed.
- **The 14-day window moves with the nightly chain:** the All and Expiring ranges are exact after 00:20 resort time; for up to twenty minutes after midnight an instrument that just ended can show as overdue.
- **Chats and reviews stay on the profile they were linked to after a merge:** the timeline reads the whole merge chain, so they still show on the kept customer; the Chats and Reviews sections list the kept profile's own links.
- **No automatic chat links:** a number matching two profiles saved in different forms could link the wrong one, so the match is only ever a suggestion staff confirm.

Risks:

- **A balance can lag behind a change no hook covers** (for example, a stay or appointment edited so a bill's row needs review, or a coupon ending at midnight) until the next hook on that customer or the nightly run (its rolling part recomputes the 100 least recently computed rows), and by up to 5 s after an edit; the Money card's Unpaid is always live.
- **Phase 2's booking contact rule has the same trunk-zero gap** (`phoneLookupDigits` doesn't find `+44 (0)20 …`); To chase suggestions use `phoneMatchDigits`, the booking rule is unchanged here.
- **An unusual national format can escape the suggestion's ambiguity check** (for example Argentina's `011 15 …` mobile form): two active profiles holding the same number in such a form may not both be found. The suggestion still names a customer who has that number, and staff confirm every link.
- **Owner names are taken from the staff member's sign-in name when they act** (else the first part of their email), so a later rename doesn't change past rows.

**Deploy checklist (Phase 4a):**

1. The new tables and indexes (`customerChase` with `by_computedAt`, `followUps` with `by_customerId_and_kind_and_openDue`, `conversations.by_customerId_and_createdAt`, `reviews.by_date`, `reviews.by_customerId_and_date`) are built at deploy. Confirm a synchronous index build on `conversations` if `convex deploy` asks.
2. After the production deploy, write the To chase rows once:
   ```sh
   npx convex run --prod pos/customerFollowUps:writeChaseRows '{"cursor":null,"chain":true}'
   ```
   It queues 100 customers a batch, then starts the refresh chain. Until a customer's row is computed, the profile card says "Updating…" and the customer isn't in the queue. Rerunning from any cursor is safe; the nightly cron also restarts the chain.

## Phase 3 notes

Resolved in 3a: (a) by the payer/guest credit rule, (b) auto links count (no Confirm action), (c) `writeLink` queues both customers.

- **(a) Revenue rule conflict.** Within metrics.md, §1 counts every `bookingPayments` row through `bookings.customerId`, the `netStayRev` formula counts only `!orderId` rows, and open question 3 credits the payer. With no payer default, POS stay orders often have no payer. Resolve Decision needed 2 (payer vs guest credit) before Phase 3.
- **(b) Auto links are unconfirmed.** If Phase 3 excludes them, almost all links drop out. Either add a "Confirm" action that turns an auto link into a staff link, or treat auto-linked stays as **Limited data**.
- **(c) One hook for staleness.** `writeLink` (bookings/private/guestLinks.ts) is the single place every link change goes through: mark `customerMetrics` stale there for both the before and after customers.
- **(d) Per-customer timeline.** Link history is keyed by booking, so a customer timeline must start from `bookings.by_customerId_and_checkIn` (or add a new index).

## Risks

- **`appointments.attendeeId` is never set in production** (only tests write it), so visits count through `reportCustomerId`. Decided in 3a: no capture is added.
- **Tiers never drop after 30 days**, so a stay auto-linked to the wrong customer and unlinked later leaves its tier behind. Spend, the score and the views do follow the unlink.
- **Cost schedule edits reach margins within a few days**, through the rolling refresh, not at once.
- **A return that refunds only a catalog room** is charged wholly to non-room money. Checkout doesn't offer such a return today.
- **During a multi-batch merge,** a recompute between batches can claw back a tier (the kept customer's basis is low until every receipt has moved), and the final recompute awards it again with a new date.
- **Rolling ties:** the rolling refresh moves past a row by its computed time, so rows computed at exactly the same millisecond as one it has passed wait until the next night.
- **In house sorts checked-in guests last.** A checked-in stay's index key is "until checked out" so overdue departures stay in the view; sorting by the actual check-out date would need a second range, so it isn't done.
- **Value is partial for very heavy customers** (over 100 receipts or stays, or more records than one recompute's read budget): spend may be low, and the card says so.
- **A guest's next stay is held from 00:15 the day after the current one ends.** Between that midnight and the refresh, a guest with back-to-back stays shows their ended stay as completed and the next one isn't in the Arriving view yet.
- Bookings link to customers from Phase 2 (lead guest only); chats (by staff, with a one-tap suggestion from a WhatsApp number) and reviews (staff only) from Phase 4a. Referrals still aren't recorded, so they stay partial.
- Customers, bookings and orders have no branch field yet, so legacy records are owner-only until then.
- Merge moves orders and stays. Vouchers, grants and appointments keep the source id, so totals must follow `mergedInto` until merge covers every linked domain.
- **Phase 3, pre-existing:** `listCustomerOrders`: Convex ignores maximumRowsRead/maximumBytesRead when an end cursor is set, so a reactive page can grow (e.g. a merge moving many orders into an open profile) and read every row's refunds. The profile no longer uses it (Phase 3b's timeline reads bounded ranges); Checkout's customer dialog still does, as on main.
