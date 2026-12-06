# Auralis Cove prototype: final review (flow, UX/UI, reference fidelity, handoff)

**Scope.** I read all of `src/prototype.src.html` (r11). The built `class-studio-prototype.html` is byte-identical to a fresh build of that source. I also read `round10-plan.md`, `round11-plan.md`, `opus-review-r9.md`, `sol-audit-r10.md`, `gemini-audit-r9.md`, `main-account-reference.md`, `flow-spec.md` and `engineering-handoff.md`, and I re-checked every r9 §2 citation on `origin/main` @ **a6df0830**. Since r9 (84513b9b), main has gained only #169, which touches admin navigation and the leave guard. `convex/`, the guest account and checkout are unchanged, so every r9 file and line reference still holds.

**Checks run.**
- `flow-test.mjs`: **130/130 PASS**.
- `invariant-fuzz.mjs --seeds 1-4 --steps 80`: **0 failed**. The round 9, 10 and 11 fixtures pass at seeds 1 and 4.
- 17 journeys of my own (J1–J17), driven by clicks in Playwright, as guest (390), desk (1280) and owner (820/1280), with two tabs where needed. They covered:
  - every booking type × payment term;
  - the member discount in the Shop, at the desk and on receipts;
  - vouchers: a deposit paid fully by voucher, then a balance split across two vouchers and a card, then a self-cancel returning all four parts;
  - open-pass expiry, Extend, the extended pass (request-only) and its settlement;
  - staff move, before and after the deadline, and a second move that answers a change request;
  - `+ New booking` with a phone match in local and `+66` format, plus "Not this guest", book-ahead and a walk-in;
  - Ask to cancel and Ask to change, with Decline (empty-reply error, then a reply), and the settle sheet split three ways (refund, voucher, keep);
  - Mark refund sent;
  - no-show: paid (split card refund and voucher) and unpaid;
  - the queue, Call next, "Not seated" and Keep as an open pass;
  - Takings and To chase, including the customer record's Money block;
  - two tabs: a stale settle sheet; collect versus settle; guest cancel versus desk cancel; code sheet versus desk cancel; Shop confirmation versus desk check-in, queue and self-cancel; a Settings stale save; the row menu clearing the update notice.
- UX pass at 390, 820 and 1280: my own states (`f01`–`f10`), r11 shots 184–212 for the round 10 and 11 UI, and the Gemini r10 probe shots as hints.
- Evidence is in `review/shots-audit-final-opus/` (`j1`–`j17`, `f01`–`f10`). In the seed, new bookings start at AC-115.

**Money agreement.** In every journey, these agree with each other: seats, balances, receipts, Wallet balances, Takings (Collected, by method, refunds paid and pending, paid by voucher, vouchers issued, still due, missed and not seated), the demo-bar counts, To chase, and the record's Money block. Example (J1):

| Step | Guest | Takings |
|---|---|---|
| Book | deposit ฿600 by voucher | |
| Pay the balance | ฿1,020 = V-••01 ฿400 + V-••02 ฿300 + Card ฿320 | Collected ฿1,520, Paid by voucher ฿1,300 |
| Self-cancel | ฿320 "Card refund started", ฿1,300 "back on your voucher"; Wallet back to ฿1,000 + ฿300 | Collected ฿1,200, Refunds paid −฿320, Paid by voucher ฿0 |

The one exception is a transient wrong toast (Minor 3).

## Status of the r9 Minors and the r10 Sol findings

| Item | Status | Evidence |
|---|---|---|
| r9 m1 fixed-time check-in rule | **Resolved by decision.** The 60-minute rule is now handoff default 4, and the prototype matches it. | `waitText` everywhere; handoff §4.4 |
| r9 m2 Takings "Missed, to settle" | **Fixed.** Every missed booking today shows "Paid ฿x · Due ฿y", and paid missed bookings are in To chase. | J5; `f04-takings-missed-820` |
| r9 m3 member attached by phone after pricing | **Fixed.** "081 234 5678" and "+66812345678" both adopt Maya before quoting (member line, voucher), and "Not this guest" undoes it. No duplicate customer. **New gap:** POS search doesn't normalise (Minor 1). | J2; `j2-01`, `j2-02`, `f03` |
| r9 m4 stale staff-move notice | **Fixed.** "Your free-cancellation deadline stays Sat 5 Dec 10:00." at 09:00 and gone at 10:30. Hidden once cancelled. | J3; `j3-01` |
| r9 m5 seed `made` dates | **Fixed.** AC-103 is "valid until Mon 1 Mar 2027". | J6 |
| sol-r10 M1 paid parties must fit together | **Fixed.** With No queue, two 2-guest passes and a 17:30 limit of 3 are refused ("AC-115 needs 2 seats…"); 4 saves. | J10a; r11 206/207 |
| sol-r10 M2 existing queue keeps priority | **Fixed.** Under No queue with Q1 waiting, AC-103 gets "Call the waiting queue first. New arrivals can't join this queue." and Call next stays on. | `f06`; r11 208 |
| sol-r10 M3 guest tickets follow the phase | **Fixed.** The open code sheet becomes "Booking cancelled" plus the refund status, and focus returns to the h1. The Shop confirmation turns into a terminal summary. **UX gap:** positive states get the red ✕ (Minor 8). | J10b, J11, J12; r11 209/210 |
| sol-r10 M4 Settings confirm-capture | **Fixed as specified** (captured payload; a newer draft is kept). **New dead end:** after another tab saves the same service, every Save is refused (Major 1). | J9; `j9` |
| sol-r10 m1 row menu clears the notice | **Fixed.** The banner clears in place and the menu stays open. | J8d |

## 1. Flow completeness

### Major

1. **A Settings save refused as "changed" can never be confirmed again; the only way out is Discard, which loses the edit.**
   - **Repro:** Open Settings in two tabs. In tab A, change Morning movement's price to 1000. In tab B, change the description and click `Save settings`. In tab A, click `Save settings`, then click it again.
   - **Result** (`j9-settings-stale-save-twice-1280`):
     - The first click shows "This changed. Check the details and confirm again."
     - The second click shows "This changed. Check the details and confirm again. This changed. Check the details and confirm again.", and the text grows by one copy per click.
     - The price stays ฿900. The form still shows tab A's old description, so "check the details" reveals nothing.
     - Only `Discard`, then re-entering the edit, saves it (J9: ฿1,000 after the redo).
   - **Cause:**
     - `confirmSubmission('save-settings')` (`src/prototype.src.html:2332-2334`) returns `null` while `st.base[id]` differs from the saved service.
     - Nothing ever moves `st.base[id]` forward: `rejectConfirmation` (`:2410`) handles no overlay, and `reconcileUi` (`:776`) clears a draft only when it equals its base.
     - The toast doubles because the else branch (`:2429-2430`) appends the previous error toast, which is the same text.
   - **Fix:**
     - On this refusal, rebase: re-apply the fields the user changed (the draft against the old base) onto the newly saved service, and set `st.base[id]` to it.
     - Show an inline note in the save bar: "Another tab saved {service}. Your unsaved changes are kept on top. Check them and save again." Name the fields that moved.
     - Don't append a reason that equals `CONFIRM_CHANGED`.
     - Main's `updateService` already takes `expectedRevision` (`convex/services/commands/updateService.ts:13-20`), so the port needs the same refusal plus a refetch.

2. **A cancelled (or completed) extended pass tells the guest "Cancel any time until {new date} for a full refund", right under "The resort kept ฿275".**
   - **Repro:** Expire AC-103 (probe: `validUntil=-1`). In POS, `Extend…` it by +30 days, then `Cancel booking…` with the Suggested split. Open AC-103 in My account.
   - **Result** (`j17-cancelled-extended-pass-policy-390`):
     - The notice says "…฿825 to your card… The resort kept ฿275."
     - Changes and cancellation says "Paid in full online when booking. Cancel any time until Mon 4 Jan 2027 for a full refund. After that, the resort decides…"
     - That contradicts the owner rule (an extended pass is request-only and settled case by case) and the amount kept on the same screen. It also isn't the purchase-time term: that ran to Mon 1 Mar, not the extended date.
   - **Cause:** `policyText` (`:1343`) uses the extended wording only while the booking is live (`&&live`). Otherwise it falls through to `cancelText`'s `fu===Infinity` branch (`:1150`) with the new `validUntil`.
   - **Fix:**
     - Drop `&&live` and give the non-live case past-tense wording: "Extended by the resort until {date}. Cancellations went through the resort, which decided any refund or voucher case by case."
     - Or pass `extended` into `cancelText` and never promise a full refund for an extended pass.

### Minor

1. **POS search and the "Matching guests" list don't normalise phones.**
   - **Repro:** In POS, search "081 234 5678" or "0812345678".
   - **Result:** "0 bookings for "081 234 5678"" (`f02-pos-search-local-phone-1280`). "81 234 5678" finds 3. In `+ New booking`, typing "081…" lists no match until all 9+ digits auto-adopt.
   - **Cause:** `searchPanel` (`:1577-1578`) and the walk-in `matches` (`:1724`) compare raw digits. Only `phoneDigits` (`:1703`) maps +66 to a leading 0.
   - **Fix:** Use `phoneDigits` (or one E.164 normaliser) for search, suggestions and the match.

2. **A missed booking with an open request is listed twice in To chase, and the count goes up by two.**
   - **Repro:** Shop: book Sat 10:00 Movement (deposit) at 09:00, then Ask to cancel. In POS, set 12:00 and open To chase.
   - **Result:** One booking appears as two items: "Asked to cancel… `Cancel booking…` `Decline`" and "Missed · Paid ฿300 · Due ฿510 `Settle…`" (J14, `j14-chase-missed-plus-request-1280`).
   - **Cause:** `chaseItems` (`:1069-1071`) folds requests into the item only for not-seated guests.
   - **Fix:** Fold open requests into the missed item ("Missed · asked to cancel"), as the `queue` kind does.

3. **When another tab marks a no-show, the open collect drawer and the guest's "Pay ฿x online" sheet close with "The balance has already been paid."**
   - **Repro:** Open `Collect ฿600` for AC-106 at 12:00. In tab B, mark a no-show (Keep all). Do the same with the guest's Pay sheet against a desk no-show.
   - **Result:** A toast reads "The balance has already been paid." (J15, J16, `j16-guest-pay-sheet-closed-by-noshow-390`). Nothing was paid; the booking is a no-show. Gemini's r10 probes `audit-01` and `audit-02` showed the same.
   - **Cause:** `bookingSheetBlock` (`:1960`, `:1965`) tests only `cancelled` before `!balanceOf(b)`, and `balanceOf` is 0 for a no-show.
   - **Fix:** Test any status that can't be collected first: "This booking was marked as a no-show. No payment was taken." (staff) and "The resort marked this booking as missed." (guest).

4. **"Walk-ins are refunded in full" is copy, not behaviour.**
   - **Repro:** At 16:30, sell a walk-in for the sound bath (Q1), then `Remove` it.
   - **Result:** The sheet says "Walk-in sales are refunded in full." but `Keep all` and `Voucher all` stay enabled, and the confirm works (J13, `j13-walkin-remove-keep-1280`). Settings says "Walk-in sales are always refunded in full."
   - **Cause:** The rule only pre-fills the sheet (`suggestFor`, `:965`). The copy is at `:1149` and `:1888`.
   - **Fix:** Pick one (decision 4 in §4): lock the sheet to a full refund for `source==='walk-in'`, or reword both places to "pre-filled as a full refund; staff can change it".

5. **An earlier staff-move notice stays after a later move, so two "The resort moved this booking to…" lines disagree.**
   - **Repro:** POS moves AC-102 to Mon 08:00. At 10:30, the guest asks to change. POS answers from To chase by moving it to Sun 10:00.
   - **Result:** The detail shows "…moved this booking to Sun 6 Dec · 10:00–11:00 on Sat 5 Dec 10:30." and, under it, "…moved this booking to Mon 7 Dec · 08:00–09:00 on Sat 5 Dec 09:00." (`j3-03-guest-change-answered-390`).
   - **Cause:** `tell(…,'change',false)` (`:1019`) resolves the request but leaves the old `b.notice`.
   - **Fix:** When a move answers a request, clear `b.notice` if it is a move notice, or keep only the latest move.

6. **Ask to change offers days and times that have already passed.**
   - **Repro:** At 10:30, open `Ask to change date or time` on AC-102.
   - **Result:** "Sat 5 Dec" with "08:00" and "10:00" are offered (J3).
   - **Cause:** `askSheet` (`:1452-1455`) filters by the schedule only.
   - **Fix:** Offer only days and times with a session that hasn't started (`shopSessions`).

## 1b. UX/UI

### Major

None.

### Minor

7. **The Settings capacity error pushes Duration and Price down at 820 and 1280.**
   - **Result:** The capacity field rises above its row, leaving a large gap over Duration and Price, and the error wraps into a narrow 4-line column (`shots-r11/207-r11a-settings-party-capacity-820.png`, `shots-audit-final-opus/f01-settings-capacity-error-820.png`, `f01-…-1280.png`). At 390 it stacks cleanly (`f01-…-390.png`).
   - **Cause:** `.grid3{align-items:end}` (`:565`).
   - **Fix:** `align-items:start`. Optionally, give the row's errors a full-width line under the grid.

8. **The Shop's terminal summary uses the red ✕ for positive states and drops the payment lines.**
   - **Result:** "Checked in", "In queue" and "Visit completed" show the same red ✕ mark as "Booking cancelled", and the paid/due lines disappear (`j11-shop-confirm-checked-in-390`, `j12-shop-confirm-queued-390`).
   - **Cause:** `shopDone` (`:1282`) renders `ok-mark cancel` for every `ticketStatus`.
   - **Fix:** ✓ for checked-in and completed, a queue mark for In queue, ✕ only for cancelled, no-show and expired. Keep "Paid / Due at the shop" while the booking is active.

9. **Guests see "No-show" in the Shop and on the code sheet, but "Missed" in My account.**
   - **Result:** The title is "No-show" (`shots-r11/210-r11a-shop-no-show-390.png`). The account pill says "Missed" (`acctStatus`, `:1309`), which is main's guest label.
   - **Fix:** In `ticketStatus` (`:944`), use "Missed" with "The resort marked this booking as missed." Keep "No-show" for staff.

10. **After a guest self-cancel, the Shop confirmation reads "Booking cancelled" and then "Booking cancelled. ฿1,080 to your card…".**
    - **Evidence:** `j8a-shop-confirm-after-self-cancel-390`. The code sheet does the same.
    - **Cause:** The self branch of `settleText` (`:988`) opens with "Booking cancelled."
    - **Fix:** Drop the lead sentence when the caller already has a title, or use main's "Your booking is cancelled." once.

11. **The "Pending" refund pill stretches across the whole receipt row** (all widths; `j8c-guest-sheet-closed-390`; Gemini r10 `probe-15`).
    - **Cause:** `.rcpt-main{display:grid}` (`:324`) stretches the pill in the pending row (`:1355`).
    - **Fix:** `.rcpt-main .apill{justify-self:start}`, or put "Refund" and the pill on one line.

12. **Copy and clarity nits**, all small:
    - "Up to 1 guests" in the service card and hero when a group class has capacity 1 (`:1193`, `:1232`; `f01-…-1280`).
    - "฿1,300 back on your voucher" when two vouchers took it back (`:989`). The self-cancel split also lists "To Voucher · Online" three times without the masked code, so the guest can't tell which voucher gets what (`:1445`; `j1-06-self-cancel-split-390`).
    - "Takings, To chase and the guest's account are updated." for guests with no account (Nina, Ken) (`:1484`).
    - "1 seat released" / "1 seat freed." on a no-show after the session ended (`:1484`, `:2109`).
    - "The resort moved this booking to Mon 7 Dec · 08:00–09:00 on Sat 5 Dec 09:00." reads as two appointments. Better: "On Sat 5 Dec 09:00 the resort moved this booking to Mon 7 Dec, 08:00–09:00." (`:2080`).

**Checked and fine:**
- Phone match at 390, 820 and 1280: "Using Maya Chen's record", "Not this guest", and the member line before the voucher.
- Refusals inside sheets ("This changed…", with amounts refreshed).
- The cancelled code sheet.
- The "Paid · check in" drawer.
- The Takings missed list (Paid/Due wraps cleanly at 390).
- Voucher codes: masked for guests (Wallet cards and rows, Show at checkout, the payment receipt sheet, settle notices "V-••02"); full for staff (settle done, Takings "Vouchers issued", the voucher tender).
- The Extend copy ("After extending, the guest can cancel only by request, and staff settle it case by case.").
- The staff-move notice.
- The settle-sheet completion at 390 (no clipping).
- The party-capacity block messages.
- The queue-priority wording.
- Gender-neutral copy: no gendered pronouns in the source. Replies read "Reply to {name}", and staff copy uses "they".

## 2. Reference-fidelity changes since r9

**All r9 §2 citations re-verified on `origin/main` @ a6df0830, with no line moves.** For example:
- `guestBookingPolicy.ts:10/45/61/62`;
- `services/tables.ts:37/122-127/221/248`;
- `stripe.ts:457`, `guestAccount.ts:77`, `guestBookingActions.ts:99-109/139-146`;
- `serviceRange.ts:5`, `commerce/tables.ts:155/213`, `validators.ts:88`, `shared/commerce/settings.ts:31`;
- `en.json:1118-1123/1143/1151`, `membership.ts:19-27`, `membershipModel.ts:11-16/80-84`, `addAppointmentFee.ts:36`;
- `AdminStaffBookingsView.tsx:716-726`, `AppointmentSheet.tsx:76-90/332`, `ReceiptView.tsx:432`.

r9 §2 items 1–16 stand as written, with these changes and additions:

- **§2.1 Session model (extended).** r10/r11 add three capacity rules that have no counterpart on main:
  - Cross-session room and staff conflicts block a sale (`resourceConflict`).
  - Under No queue, every paid, unattached day-pass party for a service and day must pack into the remaining sessions, each party whole (`partiesFit`, `strandedPassProblem`). The check applies to Settings saves, POS plan saves and "Keep as a day pass".
  - An existing queue keeps priority after the rule changes to No queue (`placement` → `priority`).
- **§2.6 Statuses (extended).** The Shop confirmation and the code sheet now carry guest-facing terminal titles: "Checked in", "In queue", "Visit completed", "Visit missed", "Queue closed", "Pass expired", "Pass settled", "Booking cancelled" and "No-show" (see Minor 9). Main's booking success page is static, so the port needs a live booking query there.
- **§2.13 Desk bookings (extended).** The desk now normalises +66 and a leading 0 to adopt an existing customer before quoting. Main has no such match: customers are found in Checkout's payer picker and merged from the profile ⋯ menu. Engineers should use one phone normaliser for search, suggestions and match (Minor 1).
- **§2.14 Concurrency (extended).**
  - Confirm-capture now covers every confirm (r10 A1) and the Settings save (r11 A4).
  - On main, booking actions use `expectedRevision` (`guestBookingActions.ts:139-146`), and so does the catalogue: `updateService` takes `expectedRevision` (`convex/services/commands/updateService.ts:13-20`, `catalogueRevision`).
  - Port the refusal, and add the refetch and rebase the prototype lacks (Major 1).
- **§2.15 Label drift (updated).**
  - **Changed:** guests now see masked voucher codes ("V-••02") everywhere. Main shows no codes, so the risk shrinks to "masked versus none".
  - **Changed:** card refund copy is "will start" before confirming and "started" after.
  - **Still different:** Wallet kinds; "Used and expired" versus "Used up and expired"; "Message (optional)" versus "Anything the resort should know (optional with dates)"; the shorter request bodies; "Booking cancelled." versus "Your booking is cancelled."; "Member 10%" versus "Member discount"; "+ New booking" versus "New appointment".
  - **New:** the guest-facing "No-show" title versus main's "Missed".
- **New risk 17: the check-in gate.**
  - Default 4 (check-in opens 60 minutes before every session type) is in the prototype.
  - Main offers `Mark arrived` from `booked` at any time (`AppointmentSheet.tsx:76-90`).
  - The services PR must add the gate and keep payment (`markAppointmentPaid` or Checkout) open all day.

## 3. Handoff corrections (`engineering-handoff.md`, not edited)

**§1**
1. "The counts show open guest items and bookings due at the desk." Wrong:
   - The My account count is Maya's active (upcoming) bookings.
   - POS "{n} due" counts today's bookings with a balance, excluding missed ones.
2. "AC-101 to AC-114 cover every type, payment term and phase." Every configured type × term pair is seeded, but not every phase. No booking starts queued, cancelled or no-show. Missed, closed and completed need the clock. Say so, and name the clock range (07:00–19:00, Sat 5 Dec).

**§2**

3. "The desk payment methods are set per type." Wrong: online and desk methods are set per **service** and shared by all its types.
4. "The summary shows … a voucher toggle (masked code)." Wrong:
   - The toggle is in the Pay step of Your details.
   - It reads "Use voucher · ฿x available" and shows no code.
   - Masked codes appear in Wallet, Show at checkout, the payment-received sheet and settle notices.
5. Settle sheet, missing: it is also used for **every staff cancel**, inside the window too (pre-filled with a full refund), and for queue removals. An unpaid no-show is marked directly, with no sheet.
6. My account, missing:
   - Open passes have no change, only cancel.
   - Queued, not-seated and extended passes are cancel-request only.
7. `+ New booking`, missing: it sells only Fixed-time sessions; a queued walk-in becomes a Day pass. The sound bath, which sells only Day and Open passes online, is booked at the desk as "Phone · Fixed time". Search doesn't normalise phones yet (Minor 1).
8. Cross-cutting, missing: after a Settings refusal, Save never succeeds until Discard (Major 1). List it in §7 until it is fixed.

**§4**

9. Default 3, "Walk-ins are always refunded in full." Wrong today: it's a pre-fill plus guest copy, and staff can still keep or voucher the money (Minor 4). State which one is intended.
10. Default 5, "…and bookings where nothing would be kept, stay self-service until the start." Wrong:
    - Unpaid bookings stay self-service until the start (cancel and change).
    - Paid bookings are self-service only inside the free window.
    - Open passes allow cancel only, until used or expired, and never after an Extend.
    - A paid booking whose Suggested rule is "Refund in full" still becomes request-only after the window.

**§5**

11. Decision 3 (Online PromptPay) is already decided in §3: Card + PromptPay QR. Recast it as a delivery-sequencing note ("ship card first while the provider and refund path are set up?") so it doesn't read as reopening the decision.
12. Missing: the walk-in refund question (decision 4 below).

**§6**

13. Point to `opus-review-final.md` §2 as well as r9 §2.
14. 6.1, missing: the r10/r11 capacity rules: cross-session conflicts, multi-party packing under No queue, and existing-queue priority.
15. 6.13, missing:
    - Fixed-time-only desk sales.
    - "Phone · Fixed time" for the sound bath.
    - Within the open check-in hour, a caller can't be booked ahead; only a walk-in can be sold.
16. 6.14, missing: the Settings save maps to `updateService`'s `expectedRevision`.
17. 6.15, missing:
    - "Anything the resort should know (optional with dates)";
    - main's `askCancelBody` and `askChangeBody`;
    - voucher codes (main shows none);
    - "Missed" for guests instead of "No-show".
18. Missing: the check-in gate on main (new risk 17).

**§7**

19. Empty. Fill it with the 2 Majors (until fixed) and the 12 Minors above, or the subset not fixed.

**§8**

20. "One scenario per audited item, rounds 7–11." Inaccurate: the suite has 130 scenarios, from the original flow spec (1–34, H1–H8, R6, S1–S2) through R11. `--phone` runs five seeds at 390.

**§9**

21. "Gemini (UX): … `gemini-audit-r10.md`." Wrong: there is no r10 Gemini report; its runs were interrupted, leaving probe shots in `shots-audit-r10-gemini/`. UX for rounds 10–11 is in `opus-review-final.md`.
22. "Screenshots: `review/shots-r10/`, the latest verified set." Wrong: it is `review/shots-r11/` (212 states). Add `shots-audit-final-opus/`.

## 4. Owner decisions still open

Applied defaults (handoff §4) still need the owner's yes:
- check-in opens 60 minutes before every type, with Collect all day;
- the queue opens 60 minutes before;
- Day-pass deadlines count from the day's last session;
- walk-ins are refunded in full: see decision 4.

| # | Decision | Recommend | Why |
|---|---|---|---|
| 1 | **Carried (r9 #1):** what a settle-sheet voucher is on main | A `refund_credit` voucher on `vouchers`, using commerce `voucherValidityDays` (365; drop the 6-month option), labelled "Gift voucher" | It matches the prototype: a guest balance with an end date. Resort credit has no end date and is desk-only. |
| 2 | **Carried (r9 #3):** where the member % comes from | The payer's active plan percent (`customerMemberships`, Services category), snapshotted at booking | Main already sells plans with their own percent. A shop-wide % would compete. |
| 3 | **Carried, reframed:** Online PromptPay timing | Keep Card + PromptPay QR as the target. Decide only whether card ships first. | The owner decided the target. This is sequencing, not policy. |
| 4 | **New:** walk-in refunds, strict or suggested | Strict: lock the walk-in settle sheet to a full refund and keep the guest copy | The default says "refunded in full". A walk-in has no booking terms to keep money under, and the guest is told so. |

**Verdict: 2 Major, 12 Minor. Ready to hand to engineers as the reference: No (not as built; yes once the two Majors are fixed).**

Why:
- Every r9 Minor and every r10 Sol finding is fixed or resolved by decision. 130/130 flows and the fuzzer pass.
- My journeys found no money, seat, receipt or status disagreement between guest, desk and Takings.
- The two Majors meet the bar on their own terms:
  1. a staff task with no way forward: a Settings save after another tab saved the same service;
  2. guest copy that contradicts an owner rule: a full-refund promise on a settled extended pass.
- Both are local fixes: a rebase on refusal in `confirmSubmission`/`rejectConfirmation`, and dropping `&&live` in `policyText`. Neither needs a new audit round. After the fix, run the gate (build, flow-test with an `R12-*` case for each, fuzz 1–10) and hand it over.
- The Minors can go into a short polish round, or into handoff §7 as known deviations. Correct the handoff (§3 above) before it ships.

## 5. Re-check after round 12

**Scope.**
- Source: `src/prototype.src.html` (r12, 2,554 lines). The built `class-studio-prototype.html` is byte-identical to a fresh build of it.
- Main: `origin/main` @ **dd1d83a4**. Since a6df0830 it gained only #168, and #168 touches none of the files cited in §2.
- Plan: `round12-plan.md`.
- I re-ran my own probes by clicking through Playwright, one browser job at a time with 15-second timeouts. Screenshots are `shots-audit-final-opus/r12-*`.
- I also looked at the coordinator's `shots-r12a/213–235`.

### Majors

| # | Status | Evidence |
|---|---|---|
| M1 Settings stale save | **Fixed.** Details below. | `r12-m1-settings-rebase-note-1280`, `r12-m1-settings-rebase-conflict-390` |
| M2 Extended pass policy | **Fixed.** Details below. | `r12-m2-extended-live-390`, `r12-m2-extended-cancelled-390` |

**M1 results.** I tested with two tabs, A and B.
- **No conflict:** A changed the price to 1000; B changed the description and saved; then A clicked Save.
  - The first click is refused with no toast, and the save bar shows "Another tab saved Morning movement. Your unsaved changes are kept on top. Check them and save again."
  - A's draft now holds B's description plus A's price.
  - The second click saves: price ฿1,000 with B's description. The note clears, and both tabs show "All changes saved".
- **Same field:** A set the price to 1000 and B saved 950. The note adds "Both tabs changed Price."
- **B saves again** (duration 75) before A re-saves: A's next click rebases a second time. The note drops "Both tabs changed Price" because only duration moved. The click after that saves price 1000 and duration 75.
- **Discard** still works.
- No doubled toast in any of these runs.

**M2 results.**
- **Live:** the extended pass shows "Extended by the resort until Mon 4 Jan 2027. To cancel, ask the resort: the resort decides any refund or voucher case by case." The guest has no self-cancel button.
- **Cancelled:** after the Suggested split, it reads "Extended by the resort until Mon 4 Jan 2027. Cancellations went through the resort, which decided any refund or voucher case by case.", under "The resort kept ฿275."
- **Completed:** I extended the pass, checked it in at 16:30, called it from the queue and moved the clock to 19:00. It reads "Completed" with the same past-tense text (`r12-m2-extended-completed-390`). The cause is fixed at `cancelText`, `:1165`.
- **Extend sheet:** it still says "After extending, the guest can cancel only by request, and staff settle it case by case."

### Minors

All 12 are fixed. I checked each one live, except m7 and m11, which I checked on the coordinator's shots. `ONLY=R12 flow-test` passes 14/14.

| # | Status | What I saw | Evidence |
|---|---|---|---|
| m1 Phone search | **Fixed** | All of these find Maya's 3 bookings: "081 234 5678", "0812345678", "+66 81 234 5678", "081-234" and "81 234 5678". Typing "081 23" in `+ New booking` lists "Maya Chen · +66 81 234 5678 · Use". | `r12-m1-pos-search-local-1280`, `r12-m1-matching-guests-partial-1280` |
| m2 To chase double count | **Fixed** | Details below the table. | `r12-m2-chase-missed-request-1280` |
| m3 No-show close reason | **Fixed** | Details below the table. | `r12-m3-desk-drawer-closed-noshow-1280`, `r12-m3-guest-pay-closed-missed-390` |
| m4 Walk-in refund | **Fixed** (enforced) | Details below the table. | `r12-m4-walkin-locked-1280` |
| m5 Stale move notice | **Fixed** | After the request-answering move, only one notice shows: "On Sat 5 Dec 10:30 the resort moved this booking to Sun 6 Dec, 10:00–11:00." | `r12-m5-latest-move-only-390` |
| m6 Past days in Ask to change | **Fixed** | At 10:30 the days are No preference, Sun 6 Dec and Mon 7 Dec. Sat 5 Dec is gone. | `r12-m6-ask-change-future-only-390` |
| m7 Settings capacity error layout | **Fixed** | Duration, Price and Capacity line up at the top. The error wraps under Capacity. | `shots-r12a/224` (820), `225` (1280) |
| m8 Shop terminal marks | **Fixed** | Details below the table. | `r12-m8-shop-checked-in-390`, `r12-m8-shop-queued-390` |
| m9 "No-show" shown to guests | **Fixed** | Details below the table. | `r12-m9-shop-missed-390`, `r12-m9-code-sheet-missed-390` |
| m10 Repeated "Booking cancelled" | **Fixed** | The Shop title and the code sheet each say "Your booking is cancelled." once, then "฿1,080 to your card. Card refund started…". | `r12-m10-shop-self-cancel-390` |
| m11 Pending pill width | **Fixed** | The pill is content-width. | `shots-r12a/229` |
| m12 Copy nits | **Fixed** | Details below the table. | `r12-m12-self-cancel-voucher-codes-390`, `r12-m12-noshow-ended-no-account-1280`, `shots-r12a/233–234` |

**m2 To chase.** A missed booking with an open request is now one item, "Missed · asked to cancel · Paid ฿300 · Due ฿510", with `Settle…` and `Decline`.
- After a Decline, the item stays as "Missed · Paid ฿300 · Due ฿510 · Settle no-show…". The guest sees the reply.
- After `Settle…` (Keep ฿300), the item is gone.
- Takings "Missed, to settle" drops from ฿3,000 to ฿2,700.

**m3 No-show close reason.**
- The desk Collect drawer closes with "This booking was marked as a no-show. No payment was taken."
- The guest's "Pay ฿510" sheet closes with "The resort marked this booking as missed."
- There is no "This changed…" toast on top of either.

**m4 Walk-in refund.**
- On the sheet:
  - Suggested, Voucher all and Keep all are disabled.
  - Refund all is pressed.
  - The amount inputs are disabled.
  - The note reads "Walk-in sales are refunded in full."
- I also forced a submit of Keep (refund and voucher set to 0, then `performAction('settle-confirm')`). It is refused: the booking stays queued and the error shows.
- Refund all then works: a ฿1,100 card refund.

**m8 Shop terminal marks.**
- "Checked in" gets a ✓ and keeps Paid online ฿300 and Due at the shop ฿510.
- "In queue" gets a neutral "···" mark and keeps the payment lines.
- "Visit completed" gets a ✓.
- Only cancelled and missed get the ✕.

**m9 "Missed" for guests.**
- The Shop shows "Missed" plus "The resort marked this booking as missed. The resort kept ฿300."
- The open code sheet changes to the same text.
- The desk row still says "No-show".

**m12 Copy nits.**
- The self-cancel split names each voucher: "To Voucher V-••02 · Online ฿300", "To Voucher V-••01 · Online ฿400" and another "V-••01" line for ฿600.
- After cancelling: "฿1,300 back on your vouchers."
- Ken (no account), no-show after his session ended: "฿1,200 kept. Takings and To chase are updated." The sheet says nothing about seats or an account.
- Ana Lima's walk-in refund says the same.
- "Up to 1 guest" is singular (`shots-r12a/224`, `233`).

**Regressions near the fixes:** none found.
- Settings:
  - **Same field:** a conflict on the same field is named.
  - **Repeat rebase:** a second save from tab B triggers a second rebase, and the note drops fields that no longer conflict.
  - **Discard and the other tab:** Discard still works, and the saving tab shows no note.
- To chase:
  - **Settle from the folded item:** it cancels the booking, closes the request, and updates Takings and the guest notice.
- Money: the J1-style multi-voucher self-cancel still balances. The receipts are:

  | Receipt | Item | Amount |
  |---|---|---|
  | R-0016 | V-••01 | ฿600 |
  | R-0017 | V-••01 | ฿400 |
  | R-0018 | V-••02 | ฿300 |
  | R-0019 | PromptPay | ฿320 |
  | R-0020 to R-0022 | back on the vouchers | −฿1,300 |
  | Refund | PromptPay, pending | −฿320 |

- No console errors in any r12 run.

### New issue

**Minor 13. The desk close reason "No payment was taken." is wrong when part of the booking was paid.**
- **Repro:** open `Collect ฿600` on AC-106 (฿300 paid online). In another tab, mark a no-show with Keep all.
- **Result:** "This booking was marked as a no-show. No payment was taken." The resort did take and keep ฿300. The wording came from my own suggested fix.
- **Cause:** `bookingSheetBlock`, `pos-pay`, `:2030`.
- **Fix:** "This booking was marked as a no-show. No balance was collected." This matches the cancelled variant on `:2029`.
- It doesn't block the handoff. It can go in §7 or be fixed in the first services PR.

**Observations (not counted):**
- "Visit completed" in the Shop drops the Due line even when a balance is still owed (checked in without paying). My account still shows "Still to pay". This is as planned ("while active"), but the services PR could keep the line when the balance is above 0.
- "In queue" says "Check My account for your place." It could show the number ("You're Q1") directly.

### Handoff re-read (`engineering-handoff.md`, not edited)

All 22 §3 corrections are applied, except the screenshot path in §9.

**Still wrong or missing:**
1. **Status line** (line 3): still a placeholder. Suggested text: "**Status (2026-12-06):** FINAL. Round 12 verified (flow 144/144, fuzz clean); final Opus re-check: 0 Major, 1 Minor (listed in §7). Ready as the engineering reference."
2. **§6 intro:** "re-checked them at a6df0830" should say **dd1d83a4**. Main gained #168, which touches none of the cited files.
3. **§7:** still a placeholder. See the recommended text below.
4. **§9 Screenshots:** "the latest verified set (see §7)" names no folder. It should be `review/shots-r12/`: 235 states from `states-v3.json`, with the new round 12 states at 213–235 in `review/shots-r12a/`. Keep `shots-audit-final-opus/`.
5. **§2 Shop:** "If the booking is cancelled, missed, checked in or queued…" should also list completed, queue closed, expired and settled. All of them have live titles.
6. **§2 To chase:** "one item per booking" is too strong. Pending refunds are one item each. A booking can carry an open change request and a cancel request at once (`selfService`, `:1053`), which makes two items. Suggested wording: "one item per request or pending refund; a missed or not-seated booking folds its requests into one item."
7. **§6.15:** "Your booking is cancelled." is in the use-main's-wording list, but the prototype already uses it since round 12. Mark it as aligned, or drop it.
8. **§8 (optional):** "one scenario per audited item from rounds 7 to 12" is a stretch. Round 7 items are assertions inside the base scenarios; rounds 8–12 have their own. Say "144 scenarios".

**Recommended §7: known deviations and residual risk**

*Known deviations (the prototype differs from main on purpose, or is a demo convenience; don't port as is):*
- **Its own ledger and instant card refunds:** card refunds show "started" at once. On main, keep `appointmentRefunds` pending until the provider confirms (§6.4–6.5).
- **No seat hold during payment:** keep main's 30-minute hold (§6.8).
- **Demo-only mechanics:**
  - one day (Sat 5 Dec), a stepped clock and Reset;
  - localStorage plus Web Locks in place of Convex;
  - an open pass can only expire by a probe, because the clock can't age it;
  - "Awaiting payment" can't be reached.
- **Label drift (§6.15):**
  - "Message (optional)";
  - "Used and expired";
  - "Member 10%";
  - "+ New booking";
  - shorter ask bodies;
  - masked voucher codes.

  Use main's wording.
- **Requests** have no `in_progress` state (§6.7).
- **Shop-wide member % and voucher months** stand in until decisions 1–2.
- **Open polish, not blocking:**
  - Minor 13 (no-show close wording);
  - the completed Shop summary drops a still-due balance;
  - the queued summary doesn't show the queue number.

*Residual risk for the build on main:*
1. **The session model is new** (§6.1): seats, plans, passes, the queue and the three capacity rules. Each must be enforced inside the same server mutation as the sale, plan save or Settings save, not only in the UI.
2. **Concurrency:** the prototype's confirm-capture is client-side. Main needs `expectedRevision` on every booking action and on `updateService`, plus the client-side rebase of unsaved Settings edits (§6.14).
3. **Policy modes** (§6.2): paid self-service inside the window, request-only after Extend, the `pass` and closed-queue requests.
4. **Check-in gate** (§6.17): main allows `Mark arrived` at any time.
5. **Live guest confirmation** (§6.6): main's success page is static.
6. **Phones:** use one E.164 normaliser for search, suggestions and match. The prototype handles only +66 and a leading 0.
7. **Owner answers still needed:**
   - decisions 1 and 2 block the voucher and member-price PRs;
   - decision 3 is sequencing;
   - decision 4 and the §4 defaults need a yes.
8. **Test assets:** the flow suite and the fuzzer are acceptance criteria against the prototype, not tests to port. Under heavy load on this Mac, single fixtures can time out at Playwright's 4-second default. Each passed on re-run.

**Final verdict: 0 Major, 1 Minor. Ready to hand to engineers as the reference: Yes**

Why:
- Both Majors are fixed, and I verified them live with two tabs.
- All 12 earlier Minors are fixed, with no regressions near them.
- The coordinator's gate (flow 144/144, fuzz, 235 shots) holds, and my R12 subset passes 14/14.
- The one new Minor is a wording slip in a cross-tab close message. It changes no money, seats or status.
- Ship it once the handoff's status line, §6 commit, §7 and §9 are filled in as above.
