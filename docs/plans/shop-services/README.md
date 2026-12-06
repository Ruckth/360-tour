# Auralis Cove shop prototype: engineering handoff

> **About this folder.** This is the reference for building shop service bookings on main. The prototype was built and audited in a gitignored local folder, `output/shop-experience/`.
>
> **In this PR:**
> - `README.md`: this handoff.
> - `prototype.html`: the built prototype. It is one self-contained file that opens offline.
> - `tests/`: the flow suite, the invariant fuzzer, the screenshot harness and its states.
> - `reference/`:
>   - the flow spec;
>   - main's account reference;
>   - the Opus reviews with file and line references into main;
>   - the round 13 audit.
>
> **Not in this PR, still local:** the prototype source (`src/prototype.src.html`, `tools/build.py`), the round plans, the older audits and the screenshot sets (`review/shots-*`).
>
> In this PR, the prototype is edited only through that local source. Don't hand-edit `prototype.html`.

**Status (2026-12-06): FINAL. Ready as the engineering reference.**
- Round 12 verified: flow 144/144, fuzz clean, 235 screenshot states. Final Opus re-check: 0 Major, 1 Minor. That Minor, the no-show close wording, is fixed since. See `reference/opus-review-final.md` §5.
- **Round 13 applies the owner's answers of 2026-12-06** (§3–§5): 365-day gift vouchers, member price from the membership plan, online PromptPay refunds through Stripe. All defaults are confirmed. Verified: flow 153/153, fuzz clean, 260 screenshot states (`review/shots-r13/`). Independent Opus audit and re-check: 0 Major, 0 Minor (`reference/opus-audit-r13.md`).
- Main references re-checked at `origin/main` 04732f07.

**What this is.** A complete, clickable reference for service bookings (classes, massage, sound bath) across four surfaces that share one state:
- **Shop**, where the guest buys;
- **My account**, which extends main's guest account;
- **POS**, the front desk;
- **Settings**, for the owner.

It shows what the product should do and say, end to end. It is not code to port: it keeps its own ledger and data model (§6 lists where main differs).

## 1. How to open and drive it

- **File:** `docs/plans/shop-services/prototype.html`.
  - It is one self-contained file and opens offline.
  - Its source is local, in `output/shop-experience/src/prototype.src.html`; `tools/build.py` there rebuilds it (see the note above).
- **Demo bar:**
  - Guest: Shop · My account. The My account count is Maya's upcoming bookings.
  - Staff: POS · Settings. "{n} due" counts today's bookings with a balance, not counting missed ones.
  - The clock runs 07:00–19:00 on Saturday 5 Dec. Reset restores the seed.
- **Two tabs share state.** Open POS in one tab and My account in the other to see cross-tab updates and "This changed…" refusals.
- **Seed:**
  - Maya Chen is a member with a ฿1,000 spa voucher.
  - Bookings AC-101 to AC-114 cover every configured type × payment term. They don't cover every phase:
    - nothing starts queued, cancelled or no-show; create those in the demo;
    - missed, closed-queue and completed bookings appear as you move the clock.
  - New bookings start at AC-115.

## 2. What the prototype shows

**Products and terms (Settings):**
- Each service sells one or more types:
  - **Fixed time**: a session and a seat.
  - **Day pass**: any session that day, seated by queue or straight in.
  - **Open pass**: any day until the pass's validity ends.
- Each type has its own payment term: pay in full, deposit, or pay at the shop.
- Online and desk payment methods are set per **service** and shared by all its types.
- Settings also holds:
  - the free-cancellation window;
  - a suggested late-cancel outcome (it only pre-fills the settle sheet);
  - the queue rule;
  - open-pass validity;
  - capacity and the room/staff plan.
- A shop-wide area explains, read-only, where vouchers and member prices come from:
  - settle-sheet vouchers are 365-day gift vouchers;
  - member prices come from the guest's membership plan.
  - A "Demo only" box changes Maya's membership, so the snapshot behaviour can be shown.
- **Saving re-checks** every affected session against the new limits, and also every paid party that has no session yet.
  - Under No queue, paid day-pass parties must fit into the remaining sessions together, each party whole.
  - A save that would strand a paid booking is blocked, and the message names the booking to move or settle.
- **If another tab saved the same service first,** the user's unsaved changes are re-applied on top of the new version, and they check and save again. *(Round 12)*

**Shop (guest, phone first):**
- Choose the service, then the type, day and slot, then the guests.
- The summary shows the member line ("Member discount 10% −฿x"). The percent is the guest's membership plan percent on Services.
- The Pay step of Your details has a voucher toggle, "Use voucher · ฿x available". It shows no code.
- Pay by Card or PromptPay QR.
- The confirmation shows the check-in code, the paid/due split and the cancellation terms in plain words.
- The confirmation follows the booking. Once the booking is cancelled, missed, checked in, queued, completed, settled, expired, or its queue has closed, the page changes to a status summary, with the refund outcome where there is one.

**My account (main's IA):** Overview · My bookings · My points · Wallet · Settings, with a phone bottom nav.
- **Booking detail adds:**
  - the check-in code (the open code sheet also follows the booking's status);
  - the queue position;
  - "Pay ฿x online", with a voucher option;
  - receipts;
  - cancel or change.
- **When the guest can cancel or change it themselves:**
  - An **unpaid** booking: until the start.
  - A **paid** booking: only inside the free window. After it, the booking is request-only, even when the suggested rule is "Refund in full".
  - An **open pass**: cancel only (there is no change), until it is used or expires.
  - Request-only in every case: queued, not-seated and extended passes.
- **Requests:** "Ask to cancel" and "Ask to change date or time" go to staff To chase. The guest sees the outcome and the staff reply.
  - Ask to change offers only sessions that haven't started. *(Round 12)*
- **Voucher codes are masked for guests** (V-••02): in Wallet, Show at checkout, the payment-received sheet and settle notices. Staff see full codes.

**POS (desk, 820 and 1280):**
- **Search** by reference, name or phone. It also matches the contact stored on the booking. Phones are normalised (+66 or a leading 0, spaces). *(Round 12)*
- **Roster per session:** check in (it opens 60 minutes before), collect the balance, voucher tender, multi-voucher receipts.
- **Queue:** call next, remove. A waiting queue keeps priority even after the rule is switched to No queue.
- **Day-pass and open-pass arrivals.**
- **"+ New booking":** book ahead (later today or another day), or a walk-in.
  - It sells Fixed-time sessions only. A walk-in who is queued becomes a Day pass.
  - The sound bath, which sells only Day and Open passes online, is booked at the desk as "Phone · Fixed time".
  - Within the open check-in hour, only a walk-in can be sold: a caller can't be booked ahead.
  - A phone that matches an existing guest shows "Using {name}'s record", with the member price and voucher. "Not this guest" undoes it.
- **Staff move:** it never changes the free-cancellation deadline. Only the latest move is shown to the guest.
- **Settle sheet:** used for every staff cancel (inside the window it is pre-filled with a full refund), late cancels, no-shows of paid bookings, "Not seated" guests, queue removals and expired passes.
  - It splits the amount into refund + voucher + keep.
  - Card refunds start at once.
  - **Online PromptPay** refunds go through Stripe. They stay pending until the guest gives Stripe their bank account, so staff get no "Mark refund sent" for them.
    - If the guest doesn't answer before Stripe's deadline, the refund fails. It then becomes a staff item: "Stripe couldn't refund ฿x…", then Mark refund sent.
    - The demo has "Simulate: guest replied" and "Simulate: no reply".
  - Desk PromptPay and cash refunds stay pending until staff press "Mark refund sent" or "Mark refunded".
  - An unpaid no-show is marked directly, without the sheet.
  - Walk-ins are locked to a full refund. *(Round 12)*
- **Expired open pass:** Extend or Settle. An extended pass can be cancelled by request only, and its terms never promise a full refund again.
- **To chase:** one item per request or pending refund. A missed or not-seated booking folds its requests into one item. It is the same list in the POS and in the customer record.
- **Takings:** collected by method, refunds, vouchers issued and redeemed, "Missed, to settle" (Paid/Due), "Not seated, to settle".

**Cross-cutting:**
- Every write is serialized (Web Locks).
- Every confirm, including the Settings save, captures what the user saw. If the state changed before the commit, it refuses with "This changed. Check the details and confirm again."
- Open sheets close or update when another tab changes the booking, and say the true reason (for example "marked as missed", not "already paid").
- "Updated in another tab" is announced once and clears on the next local action, including opening a row menu.

## 3. Owner decisions (made)

| Topic | Decision |
|---|---|
| Cancel/change policy | Hybrid. Self-service inside the free window, including paid bookings. Outside it, main's request flow. |
| Late cancellation | Staff decide case by case on the settle sheet (refund + voucher + keep). Settings holds only a suggested default. |
| No-show | Same sheet: staff keep, refund or turn the money into a voucher. |
| Open-pass validity | Set per service in Settings. On expiry, staff Extend or Settle. |
| Extended pass | Request only: the guest can "Ask to cancel" and staff settle it. |
| Staff move | Never changes the free-cancellation deadline, neither later nor earlier. A guest's own move may shorten it. |
| Refund status | Card refunds start at once ("Card refund started; it reaches your card in a few days."). Desk PromptPay and cash stay pending until staff mark them sent, including refunds from staff cancels. Online PromptPay waits on Stripe (next row). |
| Online payment | Card + PromptPay QR, both through Stripe, if the resort's Stripe account is eligible (registered in Thailand). If it isn't, card ships first. *(2026-12-06)* |
| Online PromptPay refunds | Through Stripe: Stripe emails the guest for the bank account they paid from, then sends the refund. If the guest doesn't answer before Stripe's deadline, the refund fails and staff send it themselves. Desk PromptPay and cash stay staff-sent. *(2026-12-06)* |
| Member discount | Applied automatically in Shop and POS as its own line, and snapshotted on the booking. Receipts, deposits, refunds, the settle sheet and Takings use the discounted price. |
| Member % source | The guest's active membership plan: `customerMemberships.discountPercent` on the Services category. Main allows one active membership per customer. *(2026-12-06)* |
| Settle-sheet voucher | A new gift voucher on main's `vouchers`, labelled "Gift voucher". Its expiry follows the resort's voucher setting (`voucherValidityDays`, 365 days by default), like a voucher sold at Checkout. *(2026-12-06)* |
| Walk-in refunds | Strict: always a full refund, locked on the settle sheet. *(2026-12-06)* |

## 4. Defaults (confirmed by the owner, 2026-12-06)

1. The free-cancellation deadline is fixed at booking. A move never extends it.
2. The queue opens 60 minutes before a session (shop-wide for now; per service later).
3. **Walk-ins are always refunded in full.** It is enforced: the settle sheet is locked to Refund all for walk-in sales.
4. **Check-in opens 60 minutes before the session for every booking type, Fixed time included.** Collecting payment is possible all day.
5. **Self-service rules:**
   - unpaid bookings until the start (cancel and change);
   - paid bookings only inside the free window;
   - after the window, a paid booking is request-only, even when the suggested late outcome is "Refund in full";
   - open passes cancel only, until used or expired, and never after an Extend.
6. Guests see request outcomes and staff replies (main shows none).
7. To chase is one queue, shown in both the POS and the customer record.
8. A Day pass's free cancellation counts back from that day's last session.

The former defaults 9 (voucher months) and 10 (shop-wide member %) are replaced by the decisions in §3.

## 5. Owner checks before the matching PRs

No decisions are open. One check remains:

| Check | Why it matters | If yes | If no |
|---|---|---|---|
| Is the resort's Stripe account registered in Thailand? | Stripe offers PromptPay only to Thai-registered accounts: THB, domestic payers, ฿10 to ฿999,999.99. | Ship Card and PromptPay together, both through Stripe. | Ship card first. Online PromptPay waits for another provider and its refund path. |

## 6. Where the prototype differs from main (read before building)

Read `reference/opus-review-r9.md` §2, then `reference/opus-review-final.md` §2 for its updates. Both have file and line references into `origin/main`. The final review checked them at dd1d83a4; round 13 re-checked them at 04732f07, where only layout changed (#170 removed the admin top bar). Summary:

1. **No session model on main.** Services there are one-to-one staff appointments. New here:
   - seats, session limits, room/staff plans;
   - Day and Open passes, the queue, "Not seated";
   - three capacity rules:
     - cross-session room and staff conflicts block a sale;
     - under No queue, paid day-pass parties must pack into the remaining sessions, each party whole (Settings saves, POS plan saves, "Keep as a day pass");
     - an existing queue keeps priority after a rule change.
2. **Cancellation terms are structured.** Each booking needs a terms snapshot: `freeUntil`, `depositTotal`, `passDays`/`validUntil`, `discount`, `extended`.
   - `guestBookingPolicy` needs new modes:
     - paid self-cancel and self-change inside the window;
     - request-only after an Extend;
     - a `pass` request kind and a closed-queue request.
3. **Online PromptPay** doesn't exist on main. Add it as a Stripe payment method next to card (§3, §5).
   - Stripe needs THB and at least ฿10. A balance under ฿10 can't be paid by PromptPay online.
   - The prototype's QR text says "valid for 10 minutes". Use the expiry Stripe gives the PaymentIntent.
4. **Refunds.**
   - The prototype settles card refunds at once. On main, keep `appointmentRefunds` `pending` until the provider confirms.
   - Online PromptPay refunds are Stripe refunds, and they are asynchronous.
     - Stripe statuses: `requires_action` while it emails the guest for their bank account, then `pending`, then `succeeded`. If the guest doesn't answer before the deadline in `next_action.display_details.expires_at`, `failed` (event `refund.failed`). Stripe documents 45 days for bank-transfer refunds; read the deadline from each refund, don't hard-code it. A refund cancelled while waiting is `canceled`.
     - Map `requires_action` and `pending` to main's `pending`, and `succeeded` to `confirmed`, from the Stripe refund webhooks. Staff never confirm a Stripe refund by hand.
     - Main's `appointmentRefunds.status` is only `recorded | pending | confirmed` (`convex/services/tables.ts:37`). Add a failed state. On `failed` or `canceled`, the refund becomes a staff payout in To chase: "Stripe couldn't refund ฿x. Send it by PromptPay, then Mark refund sent." Stripe's docs say a failed refund must be returned outside Stripe.
   - "Mark refund sent" moves desk PromptPay and cash refunds `pending → confirmed`, and failed Stripe refunds `failed → confirmed`.
5. **Parallel ledger.** The prototype keeps its own receipts. On main, decide how "Keep" (keeping part of what was paid, not a fee) and "Turned into a voucher" are recorded. Main charges no-show and late fees as order lines.
6. **Statuses.**
   - New:
     - In queue, Checked in (before the start), Not seated, Expired, "Expired · settled", "Completed (late check-in)";
     - the staff pills "Queue closed", "Asked about expired pass" and "Refund pending ฿x".
   - The Shop confirmation and the code sheet carry live status titles. Main's booking success page is static, so it needs a live booking query.
7. **Requests.**
   - New: guest-visible outcomes, Decline with a reply, the `pass` kind, To chase in both places.
   - Missing: an `in_progress` state.
8. **Seats aren't held during payment.** Main holds for 30 minutes (`APPOINTMENT_HOLD_MS`). Keep main's hold.
9. **Snapshot boundary.**
   - Snapshotted: desk methods, the deadline, the deposit total, the pass validity, the member discount, each voucher's end date.
   - Live: online methods for "Pay ฿x online", the queue rule, the suggested late rule, and the guest's membership at sale. A voucher's validity is taken when it is issued.
10. **Vouchers.** A settle-sheet voucher is a **new** gift voucher, labelled "Gift voucher" (§3).
    - Main's `vouchers` has paid and goodwill balances and `effectiveExpiresAt`.
    - Don't reuse `refund_credit`. That source needs the original `voucherId` it replaces (`convex/commerce/validators.ts:88`). Its only creator, `replacementVoucher` (`convex/pos/private/returnEffects.ts:146-178`), fixes 90 days.
    - Add a `voucherSource` kind for settlements, for example `{kind:'settlement', appointmentId, refundId}`.
    - Set the expiry the way Checkout-sold vouchers do: `benefitExpiresAt(issuedAt, 'voucher', settings)` (`convex/pos/private/paymentCommerce.ts:233`). That is 365 days by default, and never if `voucherValidityDays` is null.
    - The prototype has no voucher setting. It shows the rule read-only, and its 365 days is the default.
11. **Guests redeem vouchers online**, including on the balance sheet. Main's Wallet says the team applies them at checkout, and a benefit-covered booking is request-only there.
12. **Open passes versus session packages.** Decide whether an open pass is a one-session `sessionGrants` grant, and whether Extend is a benefit extension.
13. **Desk bookings.**
    - Main has staff "New appointment" (source `admin`) at any date and time. The prototype has "+ New booking" with `walk-in` and `phone` sources.
    - The prototype's desk sales:
      - are Fixed-time only;
      - sell the sound bath as "Phone · Fixed time";
      - inside the open check-in hour, sell only walk-ins.
    - The walk-in refund rule keys off the source.
    - Phone matching normalises +66 and a leading 0. Main has no match (it uses the Checkout payer picker and the profile ⋯ merge). Use one normaliser for search, suggestions and match.
14. **Concurrency.**
    - The prototype captures each submission and refuses on change.
    - Main uses `expectedRevision`:
      - booking actions (`guestBookingActions.ts`), with "This booking changed since you opened it. Check the details above and try again.";
      - the catalogue: `updateService` (`convex/services/commands/updateService.ts:13-20`).
    - Port the refusal, plus the refetch and rebase of unsaved Settings edits.
15. **Label drift.** Use main's wording:
    - Wallet kinds "Gift voucher", "Resort credit", "Membership" (the prototype now uses "Gift voucher" and "Membership");
    - "Used up and expired";
    - "Anything the resort should know (optional with dates)" for the change request;
    - main's `askCancelBody` and `askChangeBody` (the prototype's are shorter);
    - receipt line "Member discount" (the prototype says "Member discount 10%");
    - PassCard back: main says "10% off", with the categories under "Applies to"; the prototype says "10% off services";
    - desk entry "New appointment".
    - Voucher codes: masked for guests here; main shows none.
16. **Member discount.** The guest's membership plan percent on Services (§3).
    - Main applies a plan percent only to open POS orders, recomputed until payment and then frozen. Online service checkout has no member price yet. The Shop must add it, using the signed-in guest's active membership.
    - Snapshot `{pct, amount, plan}` on the booking. Main's open-order recompute must not re-price a booked balance.
    - Reuse main's rules rather than re-deriving them:
      - `membershipCategory` and `memberShares` (`convex/shared/membership.ts`): services and appointments are Services; stays (`bookingId`) never get a member price. After a merge, two memberships can be active, and main takes the best covering percent.
      - `quoteMemberShares` and `activeMemberships` (`convex/pos/private/membershipModel.ts`): member prices apply only while Memberships is switched on in Checkout rules, and only for memberships that have started, haven't ended, and whose sale still stands.
    - `customerMemberships.discountPercent` is in **basis points** (1000 = 10%). The prototype's snapshot `pct` is a whole percent, so divide by 100.
    - With Memberships switched off, the Shop must show no member price, the same as POS Checkout.
    - The Settings deposit check uses the highest membership percent held. On main, either check against the highest Services percent among the plans on sale, or cap the deposit below the discounted total at checkout.
17. **Check-in gate.** Default 4 is built here. Main offers `Mark arrived` at any time from `booked` (`AppointmentSheet.tsx:76-90`). The services PR must add the 60-minute gate and keep payment (`markAppointmentPaid` or Checkout) open all day.

## 7. Known deviations and residual risk

**Known deviations.** Some are on purpose, others are demo conveniences. Don't port them as they are.
- **Own ledger, instant card refunds.** Card refunds show "started" at once. On main, keep `appointmentRefunds` pending until the provider confirms (§6.4–6.5).
- **No seat hold during payment.** Keep main's 30-minute hold (§6.8).
- **Demo-only mechanics:**
  - one day with a stepped clock and Reset;
  - localStorage plus Web Locks instead of Convex;
  - pass expiry can only be shown with a test probe;
  - "Awaiting payment" can't be reached.
- **Label drift (§6.15).** "Message (optional)", "Used and expired", "+ New booking", the shorter request bodies, masked voucher codes. Use main's wording.
- **Requests** have no `in_progress` state.
- **Demo-only controls:** the "Demo only" box for Maya's membership in Settings, and "Simulate: guest replied" and "Simulate: no reply" on a Stripe refund in To chase. Don't build them. Memberships are sold in Checkout, and Stripe reports the refund by webhook.
- **Polish still open (not blocking):**
  - the Shop's "Visit completed" summary drops a balance that is still due;
  - the "In queue" summary doesn't show the queue number.

**Residual risk for the build on main:**
1. **Session model.** Seats, plans, passes, the queue and the three capacity rules (§6.1) are new. Enforce each in the same server mutation as the sale or save, not only in the UI.
2. **Concurrency.** Use `expectedRevision` on every booking action and on `updateService`. Add the client-side rebase of unsaved Settings edits.
3. **Policy modes.** Paid self-service inside the window, request-only after an Extend, and the `pass` and closed-queue request kinds.
4. **Check-in gate.** Main allows `Mark arrived` at any time; add the 60-minute gate (§6.17).
5. **Live Shop confirmation.** Main's success page is static; it needs a live booking query.
6. **Phones.** Use one E.164 normaliser for search, suggestions and match. The prototype handles only +66 and a leading 0.
7. **Stripe eligibility and refunds.** Online PromptPay depends on a Thai-registered Stripe account (§5). Check it before the payments PR.
   - A PromptPay refund waits until the guest answers Stripe's email, up to the refund's `expires_at`.
   - After that it fails, and staff must repay outside Stripe (§6.4). Build the failed state and its To chase item with the first PromptPay refund, not later.
8. **Test assets** are acceptance criteria to port, not code to copy. On a heavily loaded machine, a single run can time out once (Playwright's 4-second click wait) and pass on re-run. Treat a lone timeout as environmental unless it reproduces.

## 8. Test assets

Run these from the repo root. They need Playwright's Chromium (`bunx playwright install chromium`).
- **Flow suite:** `node docs/plans/shop-services/tests/flow-test.mjs`, 153 scenarios.
  - The original flow-spec scenarios (1–34, H1–H8, R6, S1–S2) also carry the round 7 checks.
  - Rounds 8 to 13 add one scenario per audited item.
  - `ONLY=<regex>` filters it.
- **Invariant fuzzer:** `node docs/plans/shop-services/tests/invariant-fuzz.mjs docs/plans/shop-services/prototype.html --seeds 1-10 --steps 80`.
  - It is seeded and random. Its oracles cover money, seats, receipts, the queue, capacity (including party packing), request state, ticket status and cross-surface agreement.
  - It also runs two-tab shared-storage and held-lock fixtures.
  - `--phone` runs five seeds at 390 px on the guest surfaces.
- **Screenshots:** `node docs/plans/shop-services/tests/shoot.mjs <page> docs/plans/shop-services/tests/states-v3.json <outdir>` produces every named state at 390, 820 and 1280.
  - Mutations are async. In a state's `js`, `await writes` after each action.

These scenarios are the acceptance criteria for the real PRs. Port the flows that apply.

## 9. Audit trail

Paths here are in the local `output/shop-experience/` folder, except those under `reference/`.


- **Plans:** `review/round8-plan.md` … `review/round13-plan.md`.
- **Audits:**
  - Sol (logic): `review/sol-audit-r7.md` … `sol-audit-r10.md`.
  - Gemini (UX): `review/gemini-audit-r7.md` … `gemini-audit-r9.md`. The round 10 Gemini runs were interrupted and then hit the quota. They left only probe shots, in `shots-audit-r10-gemini/`.
  - Opus (flow, fidelity and, from round 10, UX): `review/opus-review-r7.md` … `opus-review-r9.md`, and `opus-review-final.md`.
  - Round 13: Sol and Gemini were out of quota. A fresh Opus agent audited it, at the owner's choice: `reference/opus-audit-r13.md`, with 2 Major and 5 Minor, all fixed; its re-check found 0 Major and 0 Minor.
- **Screenshots:**
  - `review/shots-r13/` is the latest verified set: 260 states from `states-v3.json`. The round 13 states are 236–260. Round 12's states are 213–235, also in `review/shots-r12/` and `review/shots-r12a/`.
  - The final review's evidence is in `review/shots-audit-final-opus/`.
- **Spec and reference:** `reference/flow-spec.md`, `reference/main-account-reference.md`.
- **Build plan:** `implementation-plan.html` (the PR plan). It predates rounds 7–12. Update its PRs for §3–§6 before work starts.
