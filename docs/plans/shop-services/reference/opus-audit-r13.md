# Opus audit, round 13

Scope: `review/round13-plan.md` (R13-1 gift vouchers, R13-2 membership plans, R13-3 Stripe PromptPay refunds), the source diff `archive/r12-final.src.html` → `src/prototype.src.html`, the ported tests, `review/shots-r13/` (236–256 plus older states whose copy changed) and `review/engineering-handoff.md` §2–§9 against `origin/main` 04732f07.

Runs (built file was newer than the source):
- `ONLY=R13 node output/shop-experience/tools/flow-test.mjs`: 6/6 PASS.
- `invariant-fuzz.mjs … --seeds 500-503 --steps 80`: 0 failed (coverage includes `refund-replied=3` and `Settings membership plan=5`).
- Own Playwright probe: `/private/tmp/claude-501/-Users-macbook-Development-360-tour/edbeb632-aea0-403c-bbce-c088d6b61053/scratchpad/probe1.mjs` (P1–P3 below).
- Stripe facts beyond the checked list come from Stripe's docs: docs.stripe.com/refunds ("Refunds that require action") and docs.stripe.com/payments/promptpay ("Bank account refunds").

## Major

### M1. Handoff: a settle-sheet voucher can't be main's `refund_credit` voucher "using `voucherValidityDays`"
**Where:** `review/engineering-handoff.md` §3 row "Settle-sheet voucher" (line 124) and §6.10 (line 188).

**Claim:** "a `refund_credit` voucher on main's `vouchers`, using commerce `voucherValidityDays`" (365).

**What main does at 04732f07:**
- `voucherSource` `{kind:'refund_credit'}` requires `voucherId: v.id('vouchers')` (the voucher being refunded) and `orderId` (`convex/commerce/validators.ts:88`). It is the replacement for a voucher-paid sale that was returned or voided. The `refund_credit` voucher-entry kind credits an existing voucher.
- The only code that creates such a voucher, `replacementVoucher` (`convex/pos/private/returnEffects.ts:146-178`), fixes the expiry at **90 days**:
  - `benefitExpiresAt(now,'voucher',DEFAULT_COMMERCE_SETTINGS,90)` at line 163;
  - `terms:{…, voucherValidityDays: 90}` at line 168.
- `voucherValidityDays` is the resort's Checkout-rules setting. It is `number | null`: null means vouchers never expire (`convex/shared/commerce/settings.ts:18,31`). Checkout's sold vouchers use it (`pos/private/paymentCommerce.ts:47`).
- Main has no path that turns a card, PromptPay or cash payment into a fresh voucher.

**Repro:** follow the handoff on main. Issue the settle-sheet voucher through `refund_credit`/`replacementVoucher`.
- There is no original `voucherId` to pass for a booking paid by card or PromptPay, so the insert can't be written.
- If it is forced through `replacementVoucher`, the guest gets a 90-day voucher, not 365.

**Fix (wording; the owner's decision is unchanged):**
- Say it is a **new** gift voucher, priced like a Checkout-sold one: expiry `benefitExpiresAt(issuedAt,'voucher',settings)`, which is 365 by default and none when the setting is null.
- Say it needs a new `voucherSource` kind, for example `{kind:'settlement', appointmentId, refundId}`, or an optional `voucherId` on `refund_credit`.
- Say not to reuse `replacementVoucher`.
- The Settings › Vouchers copy should then name the setting rather than a fixed number (see N2).

### M2. Stripe PromptPay refunds can fail, and nothing (handoff, main's model or prototype) handles it
**Where:**
- `engineering-handoff.md` §6.4 (line 173: "Drive `pending → confirmed` from the Stripe refund webhook, never from a staff button") and §7.7 (line 246: "the refund can stay pending for a long time");
- prototype `chaseItem` Stripe branch (`src/prototype.src.html:1536`);
- main's `appointmentRefunds.status` is only `recorded | pending | confirmed` (`convex/services/tables.ts:37`).

**Stripe's docs say:**
- The refund sits in `requires_action` while Stripe emails the guest.
- It becomes `failed` (event `refund.failed`) when the customer doesn't respond before the expiry threshold.
- It becomes `canceled` if it is canceled while waiting.
- For a failed refund, "you must return the funds to your customer outside of Stripe".
- The PromptPay page adds: "The customer must provide the account number they paid from, or the refund might fail."

**Repro:**
1. Guest self-cancels AC-102 (฿300 online PromptPay).
2. To chase shows "Stripe refund ฿300 PromptPay … it sends the refund when they reply", with only "Simulate: guest replied".
3. On main, built as the handoff says: the guest never answers, Stripe sends `refund.failed`, and there is no state to put it in and no staff action allowed ("never from a staff button").
4. The ฿300 stays in "Refunds pending" forever and the guest is never repaid.

**Fix:**
- §6.4: map Stripe `requires_action`/`pending` to main's `pending`. On `refund.failed` or `canceled`, add a `failed` state and turn the item into a staff payout in To chase ("Stripe couldn't refund ฿x. Send it by PromptPay or cash, then Mark refund sent").
- §7.7: replace "can stay pending for a long time" with the expiry rule.
- Optional: a second demo button "Simulate: no reply", which converts the leg to a staff-sent one, so the reference shows the path.

## Minor

### m1. Old saved online-PromptPay pending legs aren't migrated, so they show "within 3 days" and "Mark refund sent"
**Where:** `migrateState` (`src/prototype.src.html:756-760`) never tags legacy legs. The `via == null` branches then render them as staff-sent:
- receipt row, line 1411;
- `settleText`, line 1017;
- chase item, line 1537.

**Repro (P1):**
1. Guest self-cancels AC-102.
2. Remove `via` from `bookings['AC-102'].pending[0]` in localStorage, as an r12 save would have it, and reload.
3. The state loads, but the guest sees:
   - "Your booking is cancelled. The resort sends ฿300 back by PromptPay within 3 days.";
   - the row "PromptPay · the resort sends it within 3 days".
4. To chase shows "Send ฿300 PromptPay refund to Maya Chen · AC-102", "PromptPay (phone) …" and **Mark refund sent**.

This is the exact surface R13-3 removes for an online payment, and the fuzzer's "Stripe refund leg" oracle would flag the state.

**Fix:** in `migrateState`, `for (const b of allB()) for (const x of b.pending||[]) if (stripeLeg(x)) x.via='stripe';`.

### m2. Validation accepts `via:'stripe'` on any pending leg
**Where:** `validateState` pending check, `src/prototype.src.html:748`: `(r.via==null||r.via==='stripe')`.

**Repro (P2):**
1. Collect AC-102's ฿600 balance in cash.
2. The guest self-cancels.
3. In storage, set `via:'stripe'` on the Cash leg and reload. It loads; no recovery screen.
4. To chase shows "Stripe refund ฿600 PromptPay to Maya Chen · AC-102" with "Simulate: guest replied", for a cash refund.
5. The guest's receipt row says "PromptPay · Stripe emails you…", while `settleText` still says "Collect ฿600 cash".

**Fix:** `(r.via==null||(r.via==='stripe'&&r.method==='PromptPay'&&r.channel==='online'))`. Keep `via==null` legal for online PromptPay only until m1's migration runs.

### m3. Handoff §3 "Refund status" row contradicts R13-3
**Where:** `engineering-handoff.md:119`: "PromptPay and cash stay pending until staff mark them sent, including refunds from staff cancels."

**Repro:** read §3 top-down. An online PromptPay refund is described as staff-sent, and only the next row ("Online PromptPay refunds") overrides it.

**Fix:** "Desk PromptPay and cash stay pending until staff mark them sent (also after staff cancels). Online PromptPay waits on Stripe (next row)."

### m4. Handoff omits main's membership rules that change the Shop price
**Where:** §3 "Member % source" (line 123) and §6.16. Missing from main:
- `discountPercent` is **basis points** (`convex/pos/tables.ts:496` "Basis points, whole percents"; `PLAN_PERCENT_MIN=100`/`MAX=9000`; the UI divides by 100). The prototype's `{pct:10}` snapshot is a whole percent. An engineer copying `discountPercent` into `pct` gets 1000%.
- Main applies member prices only while the **Memberships sale switch is on**: `quoteMemberShares` returns none when `!membershipsOn(settings)` (`convex/pos/private/membershipModel.ts:84`). It applies them only for memberships that have started and whose sale still stands (`activeMemberships`, lines 68-77).
- After a merge, two memberships can be active. Main takes the best covering percent (`memberShares`, `convex/shared/membership.ts:103-105`). "One active membership per customer" is the normal case, not a guarantee.

**Repro:** with Memberships switched off in Checkout rules, a Shop built from the handoff gives Maya 10% off while POS Checkout gives her none. The same guest gets two prices.

**Fix:** add these three points to §6.16, and name `quoteMemberShares`/`memberShares` next to `membershipCategory` as the functions to reuse.

### m5. Test gaps and loose assertions around the copy R13 changed
**Where and what:**
- `tools/round13-cases.mjs:13`: `TIMING.desk` is defined and never asserted. Nothing checks the one `refundTiming` branch that keeps "within 3 days", or a booking with both an online and a desk PromptPay payment. R13-3c collects the desk balance in Cash.
- No scenario refuses a stale `refund-replied`. P3 shows the refusal works: the amount or `via` changed under the click, and no receipt was written. But no test pins it.
- `tools/flow-test.mjs:433` (scenario 13) has `has(res,'฿300 back by PromptPay', …)`. `tools/round9-cases.mjs:410` (case 9) has `assert.match(notice,/PromptPay/)`. Both pass with the old "The resort sends ฿300 back by PromptPay within 3 days." That is the regression R13-3 exists to prevent, in the mixed cash + online split.
- `tools/flow-test.mjs:2016` (R8-B-m4) now asserts `membership.pct===10`, which the r13 seed already has. It no longer exercises migration. R13-2a covers migration, so this is coverage drift, not a hole.

**Repro:** revert the `stripe&&…` sentence in `settleText` to the r12 text. Scenario 13 and round9 case 9 still pass. Only R13-3a and H2 catch it, and only in the single-leg case.

**Fix:**
- In R13-3c, collect the desk balance by PromptPay and assert `TIMING.stripe+' '+TIMING.desk`.
- Tighten scenario 13 to the exact Stripe sentence, and round9 case 9 to `/Stripe emails you … ฿300 back by PromptPay\./`.
- Add a two-tab refusal for `refund-replied` that reuses the round 10 lock helpers.

## Nit

- **N1. Settings › Members copy points to a path main doesn't have.** "(Customers › Memberships)" (`src:1992`). On main, plans are in Settings › Checkout rules › Membership plans (`checkout-rules/MembershipPlans.tsx`), and a guest's plan is the Membership card on their customer profile. Suggest "(Checkout rules › Membership plans)".
- **N2. Settings › Vouchers ties a number to a setting.** "valid for 365 days … The resort's voucher setting applies to all services." The setting can be another number, or null (no expiry). Suggest "valid for the resort's voucher period (365 days by default), for all services."
- **N3. PassCard back differs from main.**
  - With no membership it shows "Member discount · No member discount right now". Main omits both rows (`AccountOverview.tsx:165-170`).
  - Main's value is "10% off", with categories under "Applies to". The prototype says "10% off services", which the plan asked for. Add it to the §6.15 label-drift list.
- **N4. To chase says "refunds to pay out".** The subtitle and empty state (`chaseDrawer`, `src:1547`) still say "Guest requests, refunds to pay out and missed or unseated guests". A Stripe wait isn't paid out by staff. Suggest "refunds to send or waiting on Stripe".
- **N5. The demo select can mislabel the plan.**
  - A migrated "Spa membership" at 15% shows as "Spa Plus · 15%" (the select matches on percent).
  - A percent outside `DEMO_PLANS` selects nothing, so the select shows "No membership".
  - Demo only. Selecting by `{name,pct}`, or adding the current plan as an option, avoids it.
- **N6. One new branch can't be reached.** `reconcileUi` (`src:800`, pre-existing) closes `wallet-show` whenever `!S.vouchers[o.id]`, so the member sheet (`id:'member'`) closes on any peer-tab write. The new `walletSheet` branch "You don't have a membership right now." can therefore never render.
- **N7. The fuzzer doesn't check the plan name.** The `member discount snapshot` oracle (`invariant-fuzz.mjs:422`) checks `pct` and `amount` but not `discount.plan === customers[id].membership.name` at creation.
- **N8. Staff and guest wording differ.**
  - Staff settle preview and done view say "New voucher" and "V-0002 · Voucher".
  - The guest notice says "A ฿300 voucher (V-••02) is in your Wallet".
  - The Wallet says "Gift voucher".
  - Consider "gift voucher" in the guest notice.

## Checked and correct

- **Routing:** every pending refund comes from `settleBooking` → `settlementSplit`/`refundSplit`, which copy each leg's `method` and `channel` from its payment. That covers guest self-cancel, staff cancel, late-cancel requests, no-show, Not seated, queue removal, expired pass, and refund + voucher + keep splits. Every online PromptPay leg gets `via:'stripe'`.
- **Desk legs:** desk PromptPay (`channel:'shop'`, including phone-prepaid and POS collect) is never routed to Stripe.
- **Counts:** To chase and Takings "Refunds pending" both count Stripe legs. The refund receipt and Takings move only on "Simulate: guest replied", which calls `sendRefund` unchanged.
- **Refusal:** `refund-replied` is in `writeActions` and `confirmActions`. Its submission captures the booking and the leg, and a stale click is refused (P3: amount changed, `via` removed; no receipt written). Each action refuses the other kind of leg.
- **Migration:** `voucherMonths`, `memberPct` (including 0), `member:true`/`false` and pre-r8 saves all migrate as the plan says. The `shop` block is dropped, and validation no longer rejects it.
- **Validation:** `membershipShape` and `pctShape` accept 1–90. `discount.plan` is accepted.
- **Snapshot:** it survives plan changes on Shop, POS collect, receipts and settle. Peer-tab plan changes refuse open checkouts and walk-ins through the captured `price.pct`.
- **Deposit guard:** `maxMemberPct()` is right because a deeper discount only makes deposits stricter. The demo switch is refused and names the service (state 241).
- **Voucher expiry:** `until = floor(now/1440)+365`, valid through the end of that day. That matches main's `benefitExpiresAt` (`addDays(today, days+1)` at resort midnight): Sat 5 Dec 2026 → Sun 5 Dec 2027.
- **Copy:** it matches the plan on the Wallet (eyebrows, membership card, How it works), Overview, PassCard, Show at checkout, POS phone match, the pay sheet line, settle "when" texts, the chase item, and `refundTiming`.
- **Screenshots:** 236–256 render cleanly at 390, 820 and 1280. Older states 12, 137 and 229 show the new Stripe copy correctly.
- **Handoff on main:** most claims check out at 04732f07:
  - main has no percent on its receipt line ("Member discount");
  - wallet kinds;
  - `membershipCategory` and stay lines;
  - open-order recompute;
  - the line references in §6.14 and §6.17;
  - the Stripe limits (฿10 minimum, THB, domestic payers).

Major: 2, Minor: 5

## § Re-check (after the round 13 fixes)

I rebuilt with `python3 output/shop-experience/tools/build.py` and ran one Playwright process at a time:
- `ONLY=R13 node output/shop-experience/tools/flow-test.mjs`: 9/9 PASS (R13-1, 2a, 2b, 3a–3f).
- `ONLY='^13 M5|^R9-A9 '`: 2/2 PASS.
- `invariant-fuzz.mjs … --seeds 600-602 --steps 80`: 0 failed. Coverage includes `refund-noreply=2` and `refund-sent=2`.
- The probe (`/private/tmp/claude-501/-Users-macbook-Development-360-tour/edbeb632-aea0-403c-bbce-c088d6b61053/scratchpad/probe1.mjs`), extended with P4–P6 for the new paths.

I diffed the source against my audit-time copy and re-read the handoff §2–§9 against `origin/main` 04732f07. Screenshot states 257–260 (no-reply chase item at 390 and 1280, guest failed-refund receipt at 390 and 1280) render cleanly.

| Finding | Status | Evidence |
|---|---|---|
| M1 settle-sheet voucher vs `refund_credit` | **Fixed** | §3 row and §6.10 now describe a new gift voucher. It has a new `voucherSource` kind, and its expiry is `benefitExpiresAt(issuedAt,'voucher',settings)` as Checkout does (verified at `pos/private/paymentCommerce.ts:233`): 365 by default, never when the setting is null. They say not to reuse `refund_credit`/`replacementVoucher` (90 days). |
| M2 Stripe refund failure path | **Fixed** | §2, §3, §6.4 and §7.7 map `requires_action`/`pending` → `pending` and `succeeded` → `confirmed`, and add a failed state that becomes a staff payout. The prototype has "Simulate: no reply" → `via:'stripe-failed'` → "Stripe couldn't refund ฿x …" with Mark refund sent (P4, R13-3e, states 257–260). A stale "guest replied" after a no-reply is refused (R13-3d). A stale Mark refund sent on a failed leg is refused (P4: amount changed under the click; no receipt, "This changed" shown). Takings pending stays ฿300 until sent. |
| m1 legacy online legs | **Fixed** | `migrateState` sets `via??='stripe'` on every online PromptPay leg. P1: an r12-shaped leg now loads with Stripe copy and Stripe actions (R13-3f). |
| m2 `via` on any leg | **Fixed** | Validation allows `via` only as `stripe`/`stripe-failed` on online PromptPay. P2: `via:'stripe'` on a Cash leg now gives "Demo data could not be loaded" (R13-3f). |
| m3 §3 "Refund status" row | **Fixed** | It now names desk PromptPay and cash only, and points to the Stripe row. |
| m4 membership rules on main | **Fixed** | §6.16 now covers basis points (divide by 100), the Memberships switch gating (`quoteMemberShares`), started/standing memberships (`activeMemberships`), merges and best percent (`memberShares`), and "no member price in the Shop when the switch is off". |
| m5 tests | **Fixed** | R13-3c asserts `TIMING.stripe+' '+TIMING.desk` for an online deposit plus desk PromptPay. R13-3d is a two-tab lock refusal. Scenario 13 and round 9 case 9 now assert the exact Stripe sentence. The fuzzer accepts `stripe-failed` on online legs only. |
| N1 "Customers › Memberships" | **Fixed** | Now "Checkout rules › Membership plans". |
| N2 Vouchers copy | **Fixed** | "valid for the resort's voucher period (365 days by default)". |
| N3 PassCard back | **Fixed** | No discount row without a plan. The "10% off services" drift is listed in §6.15. |
| N4 To chase subtitle | **Fixed** | "refunds to send or waiting on Stripe". |
| N5 demo select | **Fixed** | It matches on name and percent. An off-list plan shows as its own escaped option, and choosing it is a no-op (P5). |
| N6 member sheet closed on peer write | **Fixed** | `reconcileUi` skips `id:'member'`. P6: a peer removes the plan, and the open sheet shows "You don't have a membership right now." |
| N7 fuzz plan check | **Fixed** | `member discount snapshot` now also compares `discount.plan` with the guest's plan name. |
| N8 guest voucher wording | **Fixed** | The guest notice says "A ฿x gift voucher (V-••02) …". The staff side keeps full codes and "Voucher", as intended. |

P3b in the probe now records the refund. That is correct: a `via`-less online leg migrates to `stripe` on refresh, so the click-time submission still matches.

### New findings

No new Major or Minor findings.

**Nits:**

**R-N1. "45 days" is stated as Stripe's fixed PromptPay window.**
- **Where:**
  - handoff §2, line 96;
  - handoff §3 "Online PromptPay refunds" row;
  - handoff §6.4 and §7.7;
  - staff chase meta "within 45 days" (`chaseItem`);
  - R13-3e's title.
- **The problem:** Stripe documents 45 days for bank-transfer (customer balance) refunds. The general "Refunds that require action" page says only "before the expiration threshold", and gives each refund's deadline in `next_action.display_details.expires_at`.
- **Fix:** in §6.4, say to read `expires_at` and drive the failure from `refund.failed`, never a 45-day timer. Phrase the staff copy without a number, for example "didn't give Stripe their bank account in time".
- **Also in §6.4:** "Map Mark refund sent to `pending → confirmed` … and failed Stripe refunds". For those the transition is `failed → confirmed`.

**R-N2. Guest copy after a failed Stripe refund is slightly untrue.**
- **Where:** `settleText` and the receipt row.
- **The problem:** "Stripe couldn't reach you, so the resort sends ฿300 back by PromptPay within 3 days." Stripe did email the guest; the guest didn't answer.
- **Suggested copy:** "You didn't send Stripe your bank account in time, so the resort sends ฿300 back by PromptPay within 3 days." The receipt row would follow: "PromptPay · the resort sends it within 3 days".

**R-N3. The handoff's counts are stale.**
- **Where:** status line 5 ("flow 150/150 … 256 screenshot states"), §8 ("150 scenarios") and §9 ("256 states … round 13 states are 236–256").
- **The problem:** round 13 now has 9 scenarios (3c–3f added), so the flow suite should be 153, and there are 260 states (236–260).
- **Fix:** update the counts after the gate run.

Major: 0, Minor: 0
