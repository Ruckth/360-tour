# Customer Value Scoring Model

Scoring, tier, lifecycle and Convex aggregation spec for Auralis Customers. Aligns with [design.md](design.md) (§B, §C1, §D); explicit disagreements are flagged inline. All money is **THB in integer satang** (`100 satang = ฿1`, `convex/shared/money.ts`); non-THB records are excluded and flagged in coverage. Resort dates use **UTC+7** (`convex/shared/time.ts`).

---

## 1. Component Definitions

**Cross-cutting rules**
- **Canonical identity & merges**: Always resolve `customers.mergedInto` chains (cycle-guarded, matching `convex/services/private/profitVisits.ts:113-122`) and union aliases via `customers.by_mergedInto` (`convex/pos/tables.ts:222`). While `customerMergeJobs.status == 'running'`, deduplicate by record `_id` so in-flight order moves never double-count.
- **Voids, refunds & corrections**: Follow the marketing report rule, as Phase 1 does: a voided receipt counts unless it was voided as never received (`voidUnreceived`); `draft`/`discarded` never count. Net money per receipt is `orderNetPaid` (shared `projectTender`): non-voucher payments, minus external refunds (POS, appointment and legacy stay refund rows; voucher refunds and the owner-mirror rows of a commerce return excluded), minus confirmed return payouts as they are recorded, even while the return is still open, counted once through the order's recorded payout total (`returnedTotal`, updated with each payout). Receipts from before stay payments were itemised (no `bookingPayments` row) may still include stay money. Re-attribution via `orderCorrections.customerIdBefore/After` triggers recompute for both customers.
- **Double-counting guard**: A POS-settled stay writes both a paid `orders` row and a `bookingPayments` row with `orderId` set (`convex/bookings/tables.ts:159`). `orderNetPaid` already leaves that stay share out of the order (except legacy receipts with no `bookingPayments` row, whose stay money stays on the order), so count stays **only through `bookingPayments`** (every recorded row, online or POS, net of its refunds). Counting it on the order as well, or on neither, would double-count or drop POS-settled stays.
- **Multi-branch**: `properties`, `bookings`, `orders` and `customers` currently lack `branchId`. **New fields needed**: `properties.branchId` (derives stay branch) and `orders.branchId` (stamped at settle from till/payment branch). Aggregates are stored per `(customerId, scopeKey)` where `scopeKey = 'company' | branchId`.

| Component | Window | Exact Inputs (existing table.field) | New Fields / Indexes Needed | Missing-Data Behavior |
|---|---|---|---|---|
| **Revenue** | Lifetime | `orderNetPaid` per receipt (paid, plus voids not `voidUnreceived`; as Phase 1's POS spend) + every recorded `bookingPayments` row (online or POS) net of `bookingRefunds`; `appointments` (`attendeeId ?? reportCustomerId`, `currency`), `appointmentPayments`, `appointmentRefunds` (`!orderId`), `orderLines`/`orderLineLinks` (dedupe) | `bookings.customerId` + `by_customerId_and_checkIn`; `properties.branchId`; `orders.branchId` | `0` if customer has any linked stay/order; `Not scored` if zero revenue & zero stays |
| **Margin** (Revenue − Cost) | Lifetime | `appointments.actualCosts` `{staff, materials, tools}` → fallback `appointments.costScheduleId` → `serviceCostSchedules` (`by_serviceId_and_from`), `receiptVatShare`; coupons/overrides already reduce net revenue (do not double-subtract); exclude fixed `serviceFinanceMonths.overhead` & `marketingSpend` | `propertyCostSchedules` (cleaning/stay, variable/night, OTA fee bps) or `bookings.directCostSatang`; `productVariants.unitCostSatang` frozen onto `orderLines.saleSnapshot` | `coverageRatio == 0` → **Unavailable** (`w=0`); `0 < coverage < 0.50` → **Limited data** (`w` scaled by `coverageRatio`) |
| **Referrals** | Lifetime (referee's first 365d) | `marketingAffiliates`, `affiliateCredits` (`state:'approved'`, `approvedNet`, `bookingId`, `orderId`); `coupons.affiliateId`, `couponRedemptions` (`state:'consumed'`); `bookings.marketingAttribution.first` | `customers.referredByCustomerId` + `by_referredByCustomerId`; `marketingAffiliates.customerId` + `by_customerId`; `coupons.referrerCustomerId`; `affiliateCredits` `by_bookingId`/`by_orderId` | Before referral fields ship → **Unavailable** (`w=0`). Once shipped, `0` referrals is a valid `0` score |
| **Retention** | Current + Lifetime | `bookings` (`status`, `checkIn`, `checkOut`, `nights`); fallback `appointments` (`status:'completed'`, `end`), paid `orders` (`paidAt`); `grantServices` (`usable`), `vouchers` (`status:'active'`); `reviews.rating` | `bookings.customerId` + `by_customerId_and_checkIn`; `reviews.bookingId`, `reviews.customerId` + `by_customerId` | Pre-booking-link: POS/appointment visit days → **Limited data**. Pre-review-link: rescale rubric from `/90` to `/100` |

```text
// Revenue (satang)
netOrderRev(o)   = max(0, o.total - orderRefundTotal(o))              // status=='paid', currency=='THB'
netStayRev(b)    = max(0, Σ bookingPayments[recorded,!orderId].amount // linked bookings (auto or staff)
                        - Σ bookingRefunds[!orderId].amount + legacyUnitemizedNet(b))
netApptRev(a)    = max(0, Σ appointmentPayments[recorded].amount      // not covered by POS orderLine/Link
                        - Σ appointmentRefunds[!orderId].amount)
rawRevenueSatang = Σ netOrderRev + Σ netStayRev + Σ netApptRev

// Margin (covered transactions only)
coverageRatio    = rawRevenueSatang > 0 ? coveredRevenueSatang / rawRevenueSatang : 0
grossMarginPct   = coveredRevenueSatang > 0
                   ? (coveredRevenueSatang - totalDirectCostSatang) / coveredRevenueSatang : null
```

---

## 2. Normalization, Weights & Worked Example

**Why Capped Log Scaling (not within-business percentiles):**
1. **Small-N / cold start**: Boutique resorts have tens to a few hundred guests; pure percentiles swing wildly when `N < 100`.
2. **Zero-inflation**: 80–90% of guests have 0 referrals; percentile ranks jump discontinuously from 0 to 85+ on one referral.
3. **Convex O(1) incremental updates**: Capped log scaling depends only on one customer's row + static anchors, avoiding full-table re-ranking on every payment.
4. **Right-skewed spend**: `ln(1 + x / scale)` compresses whales cleanly while preserving resolution across ฿15k–฿150k. *(Anchors live in `settings`; once `N ≥ 100`, an optional calibration job can suggest updated P95 anchors.)*

```text
// Component scores (integers 0..100; THB = satang / 100)
S_rev = clamp(0, 100, round(100 * ln(1 + revTHB / 15_000) / ln(1 + 300_000 / 15_000)))
        // R_scale = ฿15k (~1 night), R_cap = ฿300k; ln(21) = 3.04452

S_mar = grossMarginPct == null ? null
      : clamp(0, 100, round(100 * (grossMarginPct - 0.20) / (0.80 - 0.20)))
        // Linear over resort gross-margin band [20%, 80%]

S_ref = clamp(0, 100, round(100 * ln(1 + refValueTHB / 20_000) / ln(1 + 200_000 / 20_000)))
        // F_scale = ฿20k, F_cap = ฿200k; ln(11) = 2.39790 (refValueTHB in §4)

S_ret = Recency(0..40) + Repeat(0..35) + Commitment(0..15) + Review(0..10)   // see §5

// Base weights & proportional re-normalization when partial/unavailable
w_rev = 0.35,  w_ret = 0.30,  w_mar = 0.20,  w_ref = 0.15
w_mar_eff = (S_mar == null) ? 0 : w_mar * coverageRatio
w_ref_eff = referralModuleEnabled ? w_ref : 0

Score = (rawRevenueSatang == 0 && completedStays == 0 && !hasUpcomingStay) ? null
      : round((w_rev*S_rev + w_mar_eff*(S_mar??0) + w_ret*S_ret + w_ref_eff*(S_ref??0))
              / (w_rev + w_mar_eff + w_ret + w_ref_eff))
```

### Worked Example (3 sample customers)

*(Note: `design.md §D` explicitly marks its `82` illustration as sample data; exact formula output for Nicha's `฿86,400` profile is `77`.)*

| Customer | Raw Inputs | `S_rev` | `S_mar` (cov) | `S_ref` | `S_ret` | Composite | Tier / Lifecycle |
|---|---|---|---|---|---|---|---|
| **Nicha Sutham** (repeat in-house VIP) | `฿86,400` rev (3 stays + in-house, 14d since last out), `76%` margin (100% cov), 1 referee (`฿36k` → `฿46k` val), 5★ review | `63` | `93` (`1.00`) | `50` | `95` (`40+30+15+10`) | **77** | **Gold** / Active |
| **Krit Chaiyasit** (lapsed whale) | `฿210,000` rev (2 stays, 420d ago, no upcoming), `60%` margin on `฿15k` spa only (`7.1%` cov → Limited), 0 refs, no review | `89` | `67` (`0.071`) | `0` | `42` (`18+24+0+0`) | **55** | **Platinum** / Lapsed |
| **Daniel Weber** (new arrival today) | `฿32,000` prepaid online stay (0 past stays, arriving today), stay cost unrecorded (`0%` cov → Unavailable), 0 refs, no review | `38` | `—` (`0.00`) | `0` | `40` (`25+0+15+0`) | **32** | **Silver** / New |

Verification: Nicha = `(0.35·63 + 0.20·93 + 0.15·50 + 0.30·95) / 1.00 = 76.65 → 77`; Krit = `(0.35·89 + 0.0143·67 + 0 + 0.30·42) / 0.8143 = 54.90 → 55`; Daniel = `(0.35·38 + 0 + 0 + 0.30·40) / 0.80 = 31.63 → 32`.

---

## 3. Tier Rules & Resort Lifecycle States

### Earned Tier vs Value Score
- **Tier** = persisted **lifetime status**, driven strictly by **cumulative lifetime net paid THB** (never demoted on inactivity/score decay, promoted on settled payment — borrowing Dr.Ease's non-demotion rule while replacing its hard-coded `฿100k` VIP with configurable settings).
- **Score** = dynamic **current value** (0–100); falls when a guest drifts/lapses or has poor margin, while their earned tier stays (e.g., Krit above: Platinum tier, Score 55).
- **Anti-abuse guard**: Never demote for recency; only revert a tier promotion if the qualifying order is `voidUnreceived` or fully refunded within 30 days of promotion. Manual override by Owner stays audited in `recordChanges`.

| Tier | Default Lifetime Net Spend (THB) | VIP Flag? | Typical Guest Profile |
|---|---|---|---|
| **None** | `฿0` | No | Lead / unbilled profile |
| **Bronze** | `฿1 – ฿24,999` | No | Day-spa / F&B / 1-night guest |
| **Silver** | `฿25,000 – ฿74,999` | No | 1 multi-night villa stay |
| **Gold** | `฿75,000 – ฿199,999` | **Yes (default VIP)** | Repeat villa guest (aligns with `design.md §C1`) |
| **Platinum** | `≥ ฿200,000` | **Yes** | Multi-year repeat / family group whale |

### Lifecycle / Recency States (Resort-Calibrated)
> **Explicit disagreement with [design.md §C1](design.md#c1-customer-directory):** `design.md` proposes green `0–90d`, amber `91–180d`, and `Lapsed > 180d`. That cadence fits a monthly clinic (Dr.Ease uses 30d/60d/90d), not a destination villa resort where leisure guests travel **once per year**. Marking a seasonal annual guest "Lapsed" at 6 months floods the Lapsed tab with normal guests. **Proposed adjustment**: shift dots/tabs to the annual cycle below (configurable in `settings`).

| State | Rule (UTC+7 days `d` since last completed stay `checkOut`, or last paid POS/service day if 0 stays) | Directory Dot | Operational Action |
|---|---|---|---|
| **New** | `0` completed stays (with upcoming stay or POS-only spend), OR `completedStays == 1` and `d ≤ 90` | Grey (`No past stay`) / Green | Welcome & post-stay review |
| **Active** | Currently in-house, OR has confirmed upcoming stay, OR (`completedStays ≥ 1` and `d ≤ 180`) | Green | Upsell spa/packages; suppress win-back |
| **Drifting** | No upcoming stay, `181 ≤ d ≤ 365` (6–12 months) | Amber | Pre-season annual re-booking outreach |
| **Lapsed** | No upcoming stay, `366 ≤ d ≤ 730` (1–2 years; missed 1 annual cycle) | Muted red | Win-back offer (`Lapsed` saved view) |
| **Lost** | No upcoming stay, `d > 730` (> 2 years; missed 2 annual cycles) | Muted red | Low-priority reactivation / archive candidate |

---

## 4. Referrals

**Attribution precedence (first match wins, max 1 referrer per new customer):**
1. `affiliateCredits` (`state == 'approved'`, mapped via `marketingAffiliates.customerId`).
2. `couponRedemptions` (`state == 'consumed'`, mapped via `coupons.referrerCustomerId` or `coupons.affiliateId → customerId`).
3. `bookings.marketingAttribution.first` (`linkId → marketingLinks.affiliateId → customerId`, first-touch for acquisition).
4. Staff-recorded `customers.referredByCustomerId` (optional at registration/booking, like Dr.Ease).
*(Generic UTM/campaign links without a customer-bound affiliate are acquisition source only, never a peer referral.)*

**Valuing a referral (blends count + revenue):**
```text
// Qualifying referee: distinct canonical customer with >= ฿2,000 (200_000 satang) settled net spend
refereeRev(j) = min(netRevInFirst365Days(j), 15_000_000)          // ฿150k cap per referee
refValueSatang = Σ refereeRev(j) + qualifyingReferrals * 1_000_000 // +฿10k bonus per distinct person
```
A single referred ฿30k stay scores `46` (visible motivation); 2 friends (`฿80k`) score `75`; 3–4+ friends (`฿170k+`) saturate `100`.

**Anti-gaming controls:**
- **No self-referral**: Block if `canonical(referrer) == canonical(referee)` OR matching `phoneDigits` / `emailNormalized`.
- **No mutual loops**: If `A` referred `B`, reject `B → A`.
- **Post-settlement & reversible**: Accrues only on settled payments; reverses on refund/void (`affiliateCredits.state:'reversed'`, `couponRedemptions.state:'reversed'`).
- **New-customer lock**: First settled booking/order locks `referredByCustomerId`; repeat stays cannot be retroactively referred.
- **Per-referee floor & cap**: `≥ ฿2,000` minimum filters dummy bookings; `≤ ฿150,000` cap stops one group booking saturating the bar.
- **Merge hygiene**: Merging `A` into `B` drops any `A ↔ B` self-referral and deduplicates shared referees.

---

## 5. Retention & Booking-to-Customer Linking

```text
// Retention rubric (0..100; rescale pts * 100 / 90 while review linking is unshipped)
Recency (0..40):
  in-house or d <= 180      -> 40
  181 <= d <= 365           -> round(40 - 20 * (d - 180) / 185)
  366 <= d <= 730           -> round(20 - 15 * (d - 365) / 365)
  d > 730                   -> 0
  0 past, upcoming booking  -> 25    (0 past, no upcoming -> 0)

Repeat (0..35):
  if completedStays > 0     -> min(35, round(35 * ln(1 + completedStays) / ln(5)))
                               // 1->15, 2->24, 3->30, 4+->35
  else (POS/spa only)       -> min(20, round(20 * ln(1 + distinctPaidDays) / ln(6)))

Commitment (0..15):
  in-house / upcoming confirmed booking -> 15
  else upcoming appointment             -> 8
  else active voucher / usable grant    -> 5   (else 0)

Review (0..10):
  verified linked review rating >= 4 -> 10 | rating == 3 -> 5 | rating <= 2 or none -> 0
```

**Bridging unlinked bookings (respecting `customerModel.ts` — never auto-link by name or assume payer == guest):**
1. **Schema (shipped in Phase 2)**: `bookings.customerId`, `bookings.customerLink` (`source: 'auto' | 'staff'`, `at`, `by`; the existing-bookings job writes `by: 'system:link-existing-bookings'`), `customerLinkReview`, `customerLinkChangeId`, and the index `by_customerId_and_checkIn`. **Auto links are unconfirmed:** they come from unverified booking contacts. Only `source: 'staff'` is a staff-confirmed link.
2. **Forward linking (shipped)**: On booking create, and when a guest edit changes the canonical phone or email, candidates come from `customers.by_phoneDigits_and_archivedAt` (every stored digit form) and `by_emailNormalized_and_archivedAt`. Auto-link only when exactly one active candidate confirms (same E.164 for two whole-field phones, or exact email); conflicts, several candidates and non-confirming matches go to staff review.
3. **Existing bookings (shipped)**: the bounded `linkExistingBookings` job applies the same rule. National-format phones now auto-link when they parse to the same E.164 as the profile; shared family/agent contacts and non-confirming matches go to review.
4. **Pre-link fallback**: Compute Retention from paid POS visit days + linked `appointments` (`attendeeId ?? reportCustomerId`) + active `vouchers`/`grantServices`, marked **Limited data** if unlinked contact matches exist.

---

## 6. Computation on Convex

Store aggregates in a **separate `customerMetrics` table** in `convex/pos/tables.ts` (never on `customers`): follows Convex high-churn separation (`convex/_generated/ai/guidelines.md`) and avoids bumping `customers.revision`, which would invalidate Checkout's `assertCustomerReviewed` lock.

```ts
// convex/pos/tables.ts — one row per (canonical customer, scopeKey)
customerMetrics: defineTable({
  customerId: v.id('customers'),
  scopeKey: v.string(),                           // 'company' | Id<'branches'>
  archived: v.boolean(),                          // mirror of Boolean(archivedAt || mergedInto)
  lifetimeNetRevSatang: v.number(),
  coveredRevSatang: v.number(),
  directCostSatang: v.number(),
  marginCoverageBps: v.number(),                  // 0..10000
  grossMarginBps: v.union(v.number(), v.null()),
  qualifyingReferrals: v.number(),
  referredRevSatang: v.number(),
  completedStays: v.number(),
  completedNights: v.number(),
  distinctVisitDays: v.number(),
  lastActivityAt: v.union(v.number(), v.null()),
  lastStayCheckOut: v.union(v.string(), v.null()),
  hasUpcomingStay: v.boolean(),
  lifecycleState: v.union(v.literal('new'), v.literal('active'), v.literal('drifting'), v.literal('lapsed'), v.literal('lost')),
  earnedTier: v.union(v.literal('none'), v.literal('bronze'), v.literal('silver'), v.literal('gold'), v.literal('platinum')),
  earnedTierAt: v.union(v.number(), v.null()),
  isVip: v.boolean(),
  score: v.union(v.number(), v.null()),           // 0..100 or null (Not scored)
  scoreSortKey: v.number(),                       // score ?? -1 (desc puts scored first, null last)
  components: v.object({                          // each: { score: number|null, coverage: 'complete'|'limited'|'unavailable' }
    revenue: componentMetric, margin: componentMetric, referrals: componentMetric, retention: componentMetric,
  }),
  whyLine: v.string(),
  stale: v.boolean(),
  schemaVersion: v.literal(1),
  computedAt: v.number(),
})
  .index('by_customerId_and_scopeKey', ['customerId', 'scopeKey'])
  .index('by_scopeKey_and_archived_and_scoreSortKey', ['scopeKey', 'archived', 'scoreSortKey'])
  .index('by_scopeKey_and_archived_and_lifetimeNetRevSatang', ['scopeKey', 'archived', 'lifetimeNetRevSatang'])
  .index('by_scopeKey_and_archived_and_lastActivityAt', ['scopeKey', 'archived', 'lastActivityAt'])
  .index('by_scopeKey_and_archived_and_lifecycleState_and_lastActivityAt', ['scopeKey', 'archived', 'lifecycleState', 'lastActivityAt'])
  .index('by_scopeKey_and_archived_and_isVip_and_scoreSortKey', ['scopeKey', 'archived', 'isVip', 'scoreSortKey'])
  .index('by_scopeKey_and_archived_and_earnedTier_and_scoreSortKey', ['scopeKey', 'archived', 'earnedTier', 'scoreSortKey'])
  .index('by_stale_and_computedAt', ['stale', 'computedAt'])
```

- **Update triggers (event-driven + nightly cron)**:
  1. **Hot-path mutations** (order settle/void/refund/amend, booking status/payment/refund/link, appointment complete/refund/cost-edit, affiliate credit approve/reverse, review create, archive/restore, merge start/complete): mark `stale: true` and schedule `ctx.scheduler.runAfter(0, internal.pos.customerMetrics.recomputeOne, { customerId })` (no-op if already `stale`). Keeps Checkout latency unaffected.
  2. **Nightly cron** (`convex/crons.ts`): `crons.cron('recompute customer metrics', '15 17 * * *', ...)` (00:15 UTC+7) drains stale rows and refreshes recency/lifecycle transitions in self-scheduling batches of `50` via `ctx.scheduler.runAfter(0, ...)`.
- **Read-limit safety** (32k docs / 4,096 index ranges / 16 MiB):
  - Directory pagination reads **only `customerMetrics`** (filtering `archived` inside the index — fixing `browseCustomers` short pages) plus `ctx.db.get(customerId)` per row (≤ 50 rows → ≤ 100 docs, 51 ranges, **zero** N+1 `orderRefundTotal` scans).
  - `recomputeOne` uses indexed reads guarded by `convex/lib/readBudget.ts`; customers with > 500 historical orders paginate across chained internal mutations.
  - Pure scoring math lives in `convex/shared/customerScoring.ts` (zero `ctx` imports, per `ARCHITECTURE.md`).

---

## 7. Explainability & Role Visibility

**Deterministic one-line `"why"` generator (`convex/shared/customerScoring.ts`):**
Select up to 2 highest-scoring available drivers (`≥ 65`, or top 1 available), then append at most 1 caveat if `drifting`/`lapsed`/`lost` or Margin is unavailable:
- Drivers: `S_ret ≥ 70` → `"Repeat stays"` (or `"Upcoming stay"` if `completedStays == 0`); `S_rev ≥ 70` → `"high paid revenue"` (`40–69`: `"steady spend"`); `S_mar ≥ 70` & `coverage ≥ 50%` → `"high margin"`; `S_ref ≥ 45` → `"referred {N} guest(s)"`.
- Caveats: `"; lapsed ({d}d ago)"`, `"; drifting ({d}d ago)"`, `"; margin unavailable"`.
- Examples: `"Repeat stays and high margin."` · `"High paid revenue; lapsed (420d ago)."` · `"Upcoming first stay; margin unavailable."`

> **Explicit disagreement with [design.md §B](design.md#b-information-architecture-and-access):** `design.md §B` gates **earned tier** together with Margin and Value Score under Finance-only, hiding tier from Desk and non-finance Managers. Because **Earned Tier is lifetime-revenue-only** (never leaks cost/margin), showing **tier badge only** to Front Desk / Cashiers gives practical check-in/till VIP hospitality with zero financial leakage. Margin, raw costs, composite score and `whyLine` remain strictly Finance-gated.

| Role / Permission | Earned Tier Badge | Lifetime Spend | Retention / Recency | Composite Score & `whyLine` | Margin Bar & Direct Cost |
|---|---|---|---|---|---|
| **Owner / Finance Manager** (`customers` + `serviceFinance`) | Yes (+ earned date) | Yes | Yes | Yes (+ value sort & VIP tab) | Yes |
| **Ops Manager** (`customers`, no finance) | Yes *(proposed)* | Yes | Yes | No (composite leaks margin) | No |
| **Front Desk / Cashier** (`checkout`) | **Tier badge only** *(proposed)* | No | Current stay only | No | No |
| **Service Staff** (housekeeping / therapist) | No | No | Assigned task only | No | No |
| **Marketing** (`marketingQuery`) | Aggregate counts only | No | Aggregate counts only | Aggregate counts only | No |

---

## 8. MVP Subset & Open Questions

### Phase 1 (shipped) and the scoring phase
Phase 1 shipped the directory and profile without a score: the Money card shows **POS spend** (`orderNetPaid` over the latest 100 receipts, with partial flags) and how many bills are open. **Score, tier and `customerMetrics` move to Phase 3**, with finance gating (see README Decided). The first scoring release can still use only existing tables:
- **Revenue**: Phase 1's POS spend plus recorded `bookingPayments` (the rule in §1), following `mergedInto`.
- **Margin**: Live on linked `appointments` (`attendeeId ?? reportCustomerId` + `actualCosts`/`serviceCostSchedules`); **Unavailable** for non-service orders (auto-redistributed weight).
- **Referrals**: **Unavailable** (`w_ref_eff = 0`) until `referredByCustomerId` & `marketingAffiliates.customerId` ship.
- **Retention**: **Limited data** from distinct paid POS days + linked `appointments` + active `vouchers`/`grantServices`.
- **Tier & Directory**: Lifetime earned tier (promoted at settle, never demoted) + indexed sorting by `scoreSortKey`, `lifetimeNetRevSatang`, `lastActivityAt` with zero N+1 refund queries.

### Open Questions

All six were answered on 2026-11-30; see the README's "Decided" section and Phase 3a notes, which take precedence over this spec where they differ.

1. **Desk tier visibility**: Approve exposing **earned tier badge only** to Cashiers/Ops Managers (splitting it from `design.md §B`'s Finance gate)?
2. **Annual recency cutoffs**: Approve updating `design.md §C1` from `90d/180d` to resort-calibrated `180d / 365d / 730d`?
3. **Payer ≠ guest attribution**: Confirm POS-settled stays credit **Revenue** to the payer (`orders.customerId`) while **Retention** credits the staying guest (`bookings.customerId`) when they differ?
4. **Stay cost granularity**: Start with property-level `propertyCostSchedules` (cleaning + nightly variable + OTA fee %) or require per-booking cost entry?
5. **Tier clawback window**: Confirm reverting a tier promotion only on `voidUnreceived` or full refund within 30 days (never on later inactivity)?
6. **Anchor calibration**: Keep manual `settings` anchors (`R_cap = ฿300k`, `F_cap = ฿200k`) or enable nightly auto-P95 adjustment once `N ≥ 100`?
