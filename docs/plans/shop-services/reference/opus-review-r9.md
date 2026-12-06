# Auralis Cove prototype: final review r9 (flow completeness and reference fidelity)

**Scope.** I read all of `src/prototype.src.html` (r9 build, identical to the current `class-studio-prototype.html`), `round9-plan.md`, `round8-plan.md`, `opus-review-r8.md`, `main-account-reference.md`, `flow-spec.md`, and the relevant parts of `origin/main` @ 84513b9b. Since r8 (b7f7a497), main has changed only admin navigation, the unsaved-changes guard and chat drafts (#165–#167). `convex/` and the guest account are untouched, so the r8 references hold; two line numbers moved (noted in §2).

**Checks run.**
- `flow-test.mjs`: 104/104 PASS.
- `invariant-fuzz.mjs --seeds 1-4 --steps 80`: 0 failed.
- 10 journeys of my own across all four surfaces, as guest, desk and owner. They covered:
  - every booking type × payment term: Fixed time × deposit/full, Day pass × shop/deposit, Open pass × full/shop;
  - the member discount; vouchers, including a balance paid by voucher, two vouchers on one booking, and `Voucher all` on a voucher-paid booking;
  - open-pass validity, expiry, Extend and the extended pass;
  - staff move; `+ New booking` for later today and for another day;
  - both kinds of request with Decline; the settle sheet; no-show; the queue and a not-seated guest;
  - Takings; the customer record's To chase; two tabs.
- Evidence is in `review/shots-audit-r9-opus/` (`j1`–`j9`, `e1`–`e5`). In the seed, new bookings start at AC-115.

**r8 status: all 3 Majors and all 6 Minors are fixed.**

| r8 item | Status | Evidence |
|---|---|---|
| M1 record `Mark refund sent` / `Decline` | Fixed: both work in the record and show a status line | `j4` (record → "Refund sent: ฿100 PromptPay… Receipt R-0016", To chase clears) |
| M2 later session today | Fixed: `+ New booking` books 13:00 at 09:00 ahead, seat held, pay now or at the shop | `j3-01` |
| M3 open-pass validity before purchase | Fixed: type help, visit line, cancel line and "No expiry" | `j6` |
| m1 closed-queue guest | Fixed: To chase, Takings "Not seated, to settle", guest sees "Not seated" | `j5-02`, `j5-03` |
| m2 refund timing | Fixed: "…PromptPay refunds within 3 days; cash is handed back at the front desk." | `j4-01` |
| m3 voucher on `Pay ฿x online` | Fixed | `j8` |
| m4 `Voucher all` on a voucher-paid booking | Fixed: ฿1,000 goes back on V-0001 (its own end date), a new voucher only for the ฿80 card part; Takings "Vouchers issued ฿80" | `j2-01`, `j2-02` |
| m5 stale sheets across tabs | Fixed: the guest's open cancel sheet closes with "This booking is cancelled."; a second tab's record drops the refund already sent | `j9-01` |
| m6 Settings late-rule error | Fixed: names Refund in full, Voucher for the full amount, or Keep everything | `j8` |

**Owner decisions from today (B8), as implemented:**
- Member discount: Shop, confirmation, booking detail, POS pay and walk-in drawers, receipts; snapshotted (`j1`, `j2`). One desk gap: Minor 3.
- Staff move keeps `freeUntil`: verified both ways (`j4-01`).
- Extended pass is request-only: verified (`j6-01`); the settle sheet opens with "Pass extended by the resort…, so you decide case by case."
- Card refund wording: "Card refund started; it reaches your card in a few days." on every surface I checked.
- Online PromptPay stays the target. No change.

In every journey, these agree with each other: seats, balances, receipts, Takings totals, the demo-bar due count, the To chase count, the record's Money block, the Wallet and the booking detail. The one exception is Minor 2.

## 1. Flow completeness

### Major

None.

### Minor

1. **Fixed-time check-in opens only an hour before the session, against the applied default "fixed-time check-in is open all day".**
   - **Repro:** At 09:00, POS → 15:00 Thai massage → Leo Morgan (AC-111, paid).
   - **Result:** "Check-in opens at 14:00, an hour before the 15:00 session." `Check in` isn't offered; only `Collect` is (`e1`).
     - The guard is `checkinBlock` (line 1048), added in r8 for sol-r7 M7.
     - opus-r7 decision 4 ("open all day") was never withdrawn, and r8 listed it as applied.
     - So the prototype and the defaults list disagree. Engineers will build whichever one they read.
   - **Main:** `Mark arrived` is offered from `booked` at any time (`src/components/admin/AppointmentSheet.tsx:76-90`).
   - **Fix:** pick one rule and write it in the handoff (decision 2 below).
     - Recommended: keep the 60-minute guard for check-in, since payment is already possible all day through `Collect`, and correct the defaults list.
     - Otherwise: drop the `isOpen` test for `b.sessionId` bookings in `checkinBlock`.

2. **Takings "Missed, to settle" shows balances, not what was paid, and leaves out fully paid missed bookings.**
   - **Repro:** Set the clock to 12:00 and open POS → Takings.
   - **Result** (`e2a`–`e2c`):
     - The list shows AC-105 Nina Park ฿1,200, and its help text says "settle what was paid (keep, refund or voucher)". Her settle sheet then says "Settle ฿600 paid".
     - Ken Watanabe's AC-110 (฿1,200 paid in full, roster pill "Missed") appears in neither this list nor To chase.
     - The section just below, "Not seated, to settle", uses what was paid ("Amounts are what they paid"). So the drawer's two "to settle" lists use opposite amounts.
   - **Cause:** `takings()` (line 1069) builds `missedList` from `owing`, which keeps only bookings with `balanceOf(b)>0`, and the drawer prints `balanceOf`.
   - **Owner rule:** for no-shows, staff choose keep, refund or voucher. That applies most to bookings that are fully paid.
   - **Fix:** build `missedList` from every `phase(b)==='missed'` booking today and show "Paid ฿x · Due ฿y". Alternatively, rename the section "Missed, not collected" and add paid missed bookings to To chase, as r9 did for unseated guests.

3. **`+ New booking` can attach a member to the booking at the non-member price.**
   - **Repro:** At 09:00, POS → `+ New booking` → Thai massage → Sun 6 Dec → 10:00. Type the name "Maya Chen" and the phone "+66 81 234 5678". Don't press `Use` on the "Matching guests already on file" row. Choose `Pay at the shop` → `Book · pay ฿1,200 at the shop`.
   - **Result:**
     - The drawer never showed a member line or the voucher toggle (`e3a`).
     - The booking is saved to Maya (c1) for ฿1,200, and her My account shows it with no member line (`e3b`, `j8-01`). The same session in the Shop costs ฿1,080.
     - If the phone is typed as "081 234 5678", no record matches. A second "Maya Chen" customer (c10) is created instead, so the booking never reaches her account (`j3-01`).
   - **Cause:** `wi-collect` prices from `o.cid` (line 2007). Its exact-digits phone fallback (lines 2013-2014) then attaches the booking to that customer after pricing.
   - **Main:** member prices apply only once the order has a payer (`convex/pos/private/membershipModel.ts:80-84`), and duplicate customers are merged from the profile `⋯` menu.
   - **Fix:** when the typed phone matches a customer at confirm, don't attach silently. Either:
     - stop with "This phone belongs to Maya Chen. Use her record?", or
     - set `o.cid`, re-quote (member line, voucher) and refuse once with the existing "price changed" message.

     Also normalise `+66` and a leading `0` before matching.
4. **A staff-move notice goes stale: "Free cancellation still ends…" stays after the deadline has passed.**
   - **Repro:** At 09:00, POS → AC-102 `•••` → `Change date or time…` → Mon 7 Dec 08:00 → `Move booking`. Set the clock to 10:30 and open AC-102 in My account.
   - **Result:** The notice still reads "…Free cancellation still ends Sat 5 Dec 10:00.". The policy text right below says "Free cancellation ended Sat 5 Dec 10:00", and Change or cancel is request-only (`e4`). The notice also stays, unchanged, on the booking after it is cancelled (`j4-04`).
   - **Cause:** `resched-confirm` (line 1943) writes the tense into the stored `b.notice` text.
   - **Fix:** store a tense-neutral fact, "Your free-cancellation deadline stays Sat 5 Dec 10:00.", or build that sentence at render time from `freeUntil(b)`, as `currentStaffText` already does for settlements.
5. **Seed bookings are created after their first receipt; AC-103's validity is two days late.**
   - **Repro:** My account → AC-103.
   - **Result:** The receipt R-0003 is dated Tue 1 Dec 18:40, but the pass reads "valid until Wed 3 Mar 2027". 90 days from purchase is Mon 1 Mar 2027 (`e5`).
     - `seedState` gives every booking without `made` a `createdAt` of Thu 3 Dec 00:00 (line 809), and validity counts from `createdAt` (`setValidity`, line 907).
     - AC-104 (R-0004, Wed 2 Dec) and AC-108 (R-0009, Wed 2 Dec) are also "paid" before they were booked.
   - **Fix:** give AC-103, AC-104 and AC-108 a `made` at or before their first payment, as gemini-r8 m3 did for AC-101.

## 2. Reference-fidelity risks (for engineers)

1. **No session model on main.** Unchanged. Services are one-to-one staff appointments: `convex/services/tables.ts:122-127` (`staffIds`, `bufferMin`, no capacity), with one `staffId` per appointment. Seats, session limits, room plans, Day and Open passes, the queue and "Not seated" are all new.
2. **Cancellation terms are structured here, free text on main.** `convex/pos/private/guestBookingPolicy.ts:10` says every refund is a request. `:45` and `:61` send anything paid to `request('money')`.
   - The prototype needs a terms snapshot per booking: `freeUntil`, `depositTotal`, `passDays`/`validUntil`, `discount`, `extended`.
   - It also needs new modes:
     - paid self-cancel and self-change inside the window;
     - request-only after an Extend;
     - a `pass` request kind and a closed-queue request.
   - The "Suggested" late rule is live and only pre-fills the sheet.
3. **Online PromptPay doesn't exist on main.** The owner chose Card + PromptPay QR as the target. Service checkout is card only (`convex/services/payments/stripe.ts:457`), so this needs a provider and a refund path.
4. **Card refunds are final in the prototype.** The wording is fixed ("Card refund started…"). But the prototype still writes a settled negative receipt and takes it off Takings at once. Main's `appointmentRefunds.status` is `recorded | pending | confirmed` (`services/tables.ts:37`).
   - Map `Mark refund sent` to `pending → confirmed` for PromptPay and cash.
   - Keep card refunds `pending` until the provider confirms.
5. **The prototype keeps a parallel ledger.** Unchanged. Main collects through Checkout orders or `markAppointmentPaid`, and charges no-show and late fees as order lines (`pos/commands/addAppointmentFee.ts:36`). The settle sheet's "Keep" means keeping part of what was paid, not charging a fee. Decide how "Keep" and "Turned into a voucher" are recorded on main.
6. **Statuses differ.** Main's guest statuses are in `convex/pos/guestAccount.ts:77`.
   - Added by the prototype: In queue, Checked in (before the start), Not seated, Expired, "Expired · settled" and "Completed (late check-in)". It also adds the staff pills "Queue closed", "Asked about expired pass" and "Refund pending ฿x".
   - Missed and Completed are derived from the clock.
   - "Awaiting payment" can't be reached in the prototype.
7. **Requests work differently.** Main keeps one follow-up per kind, `open` or `in_progress`, and shows the guest no outcome (`pos/guestBookingActions.ts:99-109`).
   - The prototype adds outcomes the guest can see, `Decline` with a reply, the `pass` kind, and To chase in both the POS and the record.
   - It also adds stored staff notices on booking detail (see Minor 4).
   - It has no `in_progress` state.
8. **Seats aren't held during payment.** Unchanged. Main holds for 30 min (`APPOINTMENT_HOLD_MS`, `shared/serviceRange.ts:5`).
9. **The snapshot boundary, as one list.**
   - **Snapshotted:** desk methods (`terms.shop`), the deadline, the deposit total, the pass validity, the member discount, each voucher's end date.
   - **Live:** the online methods for `Pay ฿x online` (`onlineNow`), the queue rule, the Suggested late rule, the member %, and voucher months (both only at the moment of sale or issue).
10. **Vouchers versus main's vouchers and Resort credit.** Unchanged, and decision 1 below.
    - Main has:
      - `vouchers` with paid and goodwill balances and `effectiveExpiresAt` (`commerce/tables.ts:213`);
      - the `refund_credit` source (`commerce/validators.ts:88`);
      - a shop-wide `voucherValidityDays` of 365 (`shared/commerce/settings.ts:31`).
    - The prototype's "Vouchers valid for 6 / 12 months" now sits in a Shop-wide block on the service Settings page. Main keeps it in commerce settings.
11. **Guests redeem vouchers online.** This now includes the balance sheet (r9). Main's Wallet says "Wallet items are applied by the team at checkout." (`messages/en.json:1151`), and a booking covered by a benefit is request-only (`guestBookingPolicy.ts:62`). The prototype self-cancels voucher-paid bookings and puts the value back at once.
12. **Open passes versus session packages.** `sessionGrants` (`commerce/tables.ts:155`) and `appointments.coverage` (`services/tables.ts:221`) already model "prepaid, use by a date". Decide whether an open pass is a one-session grant, and whether Extend is a benefit extension (now request-only to cancel).
13. **Desk bookings.**
    - Main has staff `New appointment` at any date and time (`AdminStaffBookingsView.tsx:716-726`, line moved since r8), with source `admin`. Its sources are web, whatsapp, messenger, line, instagram and admin (`services/tables.ts:248`).
    - The prototype instead has:
      - `+ New booking` with `walk-in` and `phone` sources ("Phone" also labels an in-person booking for later today). The rule "walk-ins are refunded in full" keys off that source.
      - Only Fixed-time sessions: the sound bath, which sells only Day and Open passes online, is sold at the desk as "Phone · Fixed time".
      - Within the open check-in hour, only a walk-in sale that checks the guest in on payment; the desk can't hold a seat for a caller then.
    - Staff move corresponds to `RescheduleDialog` (`AppointmentSheet.tsx:332`, line moved since r8).
14. **Concurrency.** The prototype records a basis when a sheet opens and refuses with "This booking changed. Check the amounts." Main uses `expectedRevision` (`pos/guestBookingActions.ts:139-146`), with the copy "This booking changed since you opened it. Check the details above and try again."
15. **Label drift.**
    - **Fixed since r8:** started, finished, points, not found, "· member until {date}", the masked code in `Show at checkout`, and "Reason or message (optional)".
    - **Still different:**

      | Where | Main | Prototype |
      |---|---|---|
      | Wallet kinds | "Gift voucher", "Resort credit", "Membership" (`en.json:1118-1121`) | "Voucher", "Spa voucher", "Member card" |
      | Wallet section | "Used up and expired" | "Used and expired" |
      | Voucher codes in Wallet | Not shown | Full codes ("Voucher · V-0002") on Wallet cards and rows and in settle notices ("A ฿80 voucher (V-0002)…") |
      | Change-request field | "Anything the resort should know (optional with dates)" | "Message (optional)" |
      | Request sheet bodies | `askCancelBody`, `askChangeBody` | Shorter |
      | Self-cancel done | "Your booking is cancelled." | "Booking cancelled." |
      | Receipt member line | "Member discount" (`ReceiptView.tsx:432`) | "Member 10%" |
      | Desk entry | "New appointment" | "+ New booking" |
16. **New in r9: the member discount.**
    - **Main:** a percent per membership plan, limited to the plan's categories and behind a sales switch (`convex/shared/membership.ts:19-27`).
      - It applies only to open POS orders: recomputed until payment, then frozen (`pos/private/membershipModel.ts:11-16`).
      - Online service checkout has no member price.
      - A plan's percent can't be edited later (`MembershipPlans.tsx`).
      - The Wallet copy is "Tell the team you're a member at checkout…" (`en.json:1143`).
    - **Prototype:** one shop-wide, editable member %, applied automatically in the Shop and at the desk, and snapshotted on the booking. Seeded member bookings (AC-102) carry no discount, and the desk collects their balance at list price.
    - Main's open-order recompute must not re-price a booked balance, or the snapshot rule breaks.

## 3. Owner decisions still open

Answered since r8: online payment (Card + PromptPay QR), member discount in Shop and POS, staff move keeps the deadline, extended pass is request-only, and card refund wording. All are implemented. The applied defaults are unchanged, except the conflict in decision 2.

| # | Decision | Recommend | Why |
|---|---|---|---|
| 1 | **Carried (opus-r8 #5):** what a settle-sheet voucher is on main | A `refund_credit` voucher on main's `vouchers`, using commerce `voucherValidityDays` (365, about 12 months; drop the 6-month option), and Wallet's "Gift voucher" label | It matches what the prototype shows: a guest balance with an end date, redeemable later. Resort credit has no end and is desk-only, so it would change the guest copy. |
| 2 | **New:** fixed-time check-in. The defaults say "open all day", but the prototype opens it 60 min before (Minor 1). | Keep the 60-min opening for check-in; payment (`Collect`) stays open all day. Record it in the handoff. | It's one opening rule for the queue, passes, walk-ins and Fixed time. An early "Checked in" would otherwise mark a guest present hours before they arrive, and main's `Mark arrived` timing can follow. |
| 3 | **New:** where the member % comes from | Use the payer's active membership plan percent (main's `customerMemberships.discountPercent`, Services category), not a shop-wide Settings value. Keep the r9 snapshot at booking. | Main already sells plans with their own percent and categories. A second, shop-wide % would compete with them. |

**Verdict: 0 Major, 5 Minor, 16 reference risks, 3 owner decisions (1 carried, 2 new). Ready to hand to engineers as the reference: Yes.**

Why:
- Every r8 Major and Minor is fixed, and every owner decision so far behaves as decided, end to end on all four surfaces.
- 104/104 flows and the fuzzer pass.
- My own journeys found no dead end, no state a user can't leave, and no money that disagrees between the guest, the desk and Takings, apart from the Takings list in Minor 2.
- The five Minors are small and local: a check-in rule to confirm, one Takings list, a phone-match guard, a notice tense, and seed dates. None blocks a journey.

Hand it over with §2 attached. Fix the Minors in a short polish round, or list them in `engineering-handoff.md` as known deviations. Get decisions 1–3 answered before engineers start the voucher, check-in and membership PRs.
