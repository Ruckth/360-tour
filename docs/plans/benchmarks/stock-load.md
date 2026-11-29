# Stock mixed-load gate (Phase 5)

**Result: the gate does not pass.** Each run used `node scripts/heavy.mjs node scripts/bench/stock-load.mjs --preset pilot`
on a disposable, isolated, anonymous local Convex backend (127.0.0.1, fresh per run, no cloud deployment, no providers).
Pilot scale: 10,000 orders, 50,000 lines, 100,000 movements and 2,000 variants at 1×, repeated at 2× history. 55% of
the data sits in one branch, with 20,000 movements and 500 historical lines on one hot item. Ten staff sessions with live
views, five-minute soaks per scale.

| Run | Code | Evidence |
| --- | --- | --- |
| Main | `origin/main` `acc731be` with this PR's instrumented bench; Checkout calls not retried (main's UI has none) | [`stock-load-baseline.json`](stock-load-baseline.json) |
| R1 | this branch at `a7dd0b36`: per-branch numbering, receipt write cut, Checkout conflict retry | `stock-load-gate.json` at commit `23da938c` (git history) |
| R2 | this branch at `4efcf9fa`: R1 plus the audit fixes and the approved busy-product rate | [`stock-load-gate.json`](stock-load-gate.json), read by `scripts/arch-scorecard.mjs` (`stock-load-gate`) |

## Round 2 decisions

- **Receipts stay atomic** (your decision). A receipt still posts its lines, movements, balances and On order in one
  transaction.
- **One approved change: busy-product Checkout rate.** Checkout now sells the hot item six times a minute across all
  tills (one sale every 10 s), and other sales use other items. Assumption: the pilot branch's busiest product sells about
  once a minute at peak, with ten staff and two tills; six times that is the headroom. The earlier load sold the hot item
  in every other completed sale, which the slow host limited to 4.7–11 a minute. So the change made little difference to
  how often the hot item was written. The gate requires the configured rate to be exactly 6 and each soak to reach
  ≥ 4.8 (R2 reached 5.78 and 5.84). The change is recorded as user-approved in `docs/plans/stock-workflows.html` and
  Phase 5 of the plan. Every other target is unchanged.

## A quiet machine was not available

Before R2, I polled the load average every 15 s for 40 minutes (22:27–23:07, +07:00), waiting for a 1-minute load ≤ 3 on
10 CPUs. It never got there: the 1-minute load ranged from 4.9 to 27, with a mean of 15.2. The load came from other
agents' browser tests, mutation testing, semgrep, ESLint and TypeScript runs. I ran R2 anyway and sampled every 30 s: the
1-minute load was 13.8–29.8 during the run. Each soak's start and end load is in the table. The timing rows below are
therefore measured on a loaded host. Read and write counts, conflicts and drift do not depend on host load.

## Before and after

p95 in milliseconds (samples). The pilot also requires ≥ 200 samples per path in each five-minute soak.

| Path, p95 ms (n) | Target | Main 1× | Main 2× | R1 1× | R1 2× | R2 1× | R2 2× |
| --- | --- | --- | --- | --- | --- | --- | --- |
| list_balances | ≤ 500 | 1,045 (254) | 1,220 (156) | 588 (366) | 261 (150) | 1,180 (255) | 1,826 (167) |
| list_balances_search | ≤ 500 | 761 (254) | 1,124 (154) | 246 (364) | 118 (150) | 313 (255) | 605 (167) |
| list_balances_recount | ≤ 500 | 131 (254) | 101 (154) | 11 (364) | 12 (150) | 9 (255) | 22 (167) |
| list_balances_20branch | ≤ 500 | 1,005 (254) | 2,179 (154) | 692 (364) | 1,181 (150) | 1,159 (255) | 2,458 (167) |
| list_activity_all | ≤ 500 | 2,957 (254) | 6,006 (154) | 1,672 (364) | 6,836 (150) | 3,163 (254) | 3,894 (167) |
| list_activity_hot_variant | ≤ 500 | 1,537 (252) | 3,103 (154) | 1,198 (364) | 3,761 (148) | 1,792 (253) | 2,409 (165) |
| list_activity_rare_write_off | ≤ 500 | 46 (251) | 288 (153) | 160 (364) | 314 (147) | 19 (253) | 342 (165) |
| list_orders_open | ≤ 500 | 759 (251) | 1,389 (153) | 677 (364) | 1,285 (147) | 691 (253) | 1,254 (165) |
| list_orders_on_order_hot | ≤ 500 | 783 (251) | 1,058 (153) | 422 (364) | 469 (147) | 876 (253) | 1,322 (165) |
| list_requests_hot_item | ≤ 500 | 20 (251) | 28 (153) | 10 (363) | 16 (147) | 14 (252) | 16 (164) |
| retail_browse | ≤ 500 | 1,074 (251) | 1,441 (153) | 510 (363) | 315 (147) | 792 (252) | 1,460 (164) |
| pos_checkout_sale | n ≥ 200 | 9,687 (83) | 18,551 (52) | 10,577 (114) | 30,057 (48) | 11,051 (99) | 14,485 (70) |
| order_create_and_issue | n ≥ 200 | 4,051 (106) | 7,937 (72) | 2,266 (130) | 10,170 (57) | 4,630 (97) | 5,127 (73) |
| receipt_50_lines | ≤ 1,000 | 36,075 (7) | 52,417 (3) | 27,145 (1) | 39,199 (1) | 34,201 (2) | 39,191 (2) |
| live_refresh_ms | ≤ 2,000 | 1,337 (88) | 2,816 (56) | 1,088 (123) | 2,452 (49) | 2,388 (84) | 2,594 (62) |
| Unrecovered failures | 0 | 16: receipt 5, Checkout 11 | 14: live 4, Checkout 7, receipt 3 | 7: receipt 7 | 3: receipt 3 | 5: receipt 5 | 5: receipt 3, live 2 |
| Busy-product sales / min | 6 (≥ 4.8) | ≈ 9.0 | ≈ 5.9 | ≈ 11.0 | ≈ 4.7 | 5.78 | 5.84 |
| Balance / incoming drift | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| Competing receipts, one winner | all | 91/91 | 58/58 | 110/110 | 48/48 | 85/85 | 59/59 |
| Host load, 1-min avg at soak start → end | — | 25.32 → 56.72 | 24.31 → 31.42 | 18.32 → 10.23 | 16.15 → 22.19 | 21.6 → 20.22 | 17.47 → 13.35 |
| 50-line receipt docs / ranges / writes | ≤ 350 / 225 / 350 | 205 / 211 / 307 | 206 / 211 / 307 | 205 / 211 / 257 | 206 / 211 / 257 | 205 / 211 / 257 | 206 / 211 / 257 |

Static budgets pass in every run, at both scales. Every 25-row stock list reads ≤ 79 documents, ≤ 55 ranges and
≤ 22 KiB, with 0% growth from 1× to 2×. The 50-line receipt reads 205 documents in 211 ranges (budget 350 / 225), and this
PR lowers its writes from 307 to 257 (budget 350). Competing receipts on one order always end with one winner and an
`OVER_RECEIPT` refusal for the excess. The unrelated branch's live views never changed. Balances and On order reconcile
with zero drift after every soak (246 and 258 items checked in R2).

## R2 conflicts

From the Convex log stream, per soak. **Totals** count conflicts per table and per writing function; **documents** are
the per-document counts (`conflictDocuments` in the JSON, ten most conflicted per function).

| Function (R2 1× / 2×) | Totals by table | Totals by writer | Documents |
| --- | --- | --- | --- |
| `receivePurchaseOrder` | stockLevels 277 / 210, stockIncoming 42 / 26, supplierActivity 3 / 6 | live-view probe adjustments 146 / 103, other receipts 100 / 67, PO issue 45 / 32, Checkout settle 31 / 40 | every `stockLevels` conflict is the hot item's balance (one document); every `stockIncoming` conflict is the hot item's On order row |
| Checkout (add, arm, settle) | stockLevels 76 / 73, orderCounters 35 / 18, stockReservations 2 / 1 | receipts, probe adjustments, the other till | the hot item's balance, and the branch's two number counters |
| `issuePurchaseOrder` | stockIncoming 15 / 13, supplierActivity 3 / 2 | receipts | the hot item's On order row, one supplier row |

What this shows:

1. **Receipts still starve, and Checkout is not the cause.** At 1×, the writes that defeated a receipt were: the
   live-view probe 45%, other receipts (competing races on the hot item) 31%, PO issue 14%, Checkout 10%. The probe
   adjusts the hot item about once a second for the whole soak, to time live refresh. Two 50-line receipts completed per
   soak; 3–5 exhausted every retry.
2. **Checkout recovers every time.** Zero unrecovered Checkout failures across R1 and R2 (11 and 7 on main). The
   remaining Checkout conflicts are retried and succeed.
3. **The `supplierReceipts` conflicts seen in R1 are competing receipts on one PO.** The bench seeds order lines without
   `acceptedValue` / `rejected` (the pre-feature shape), so `receiveOrder` takes the legacy path and reads
   `supplierReceipts` by order (`purchasingReceipts.ts`, the `priorReceipt` check). The only other receipt that inserts a
   row for that order is the competing receipt in the same race. One of the pair commits; the other retries and gets
   `OVER_RECEIPT`, which is the intended serialization. They do not appear in R2, where the same races were first
   reported on the hot balance.
4. **List latency tracks host load.** Balances, Activity, open POs and POS browse are 0.6–3.9 s p95 in R2 (R1 at a lower
   load: 0.4–1.7 s at 1×), with identical reads. The per-path reads are within budget and flat from 1× to 2×.

## 5a (main): conflicts and reads per path

Conflicts come from the Convex log stream (`occInfo`: table, document, writing function), counted over each soak.
"Reads" is documents per execution (median / p95). Before = `acc731be`, 1×.

| Path | Reads per call | Conflicting documents (count) | Written by |
| --- | --- | --- | --- |
| 50-line receipt (`receivePurchaseOrder`) | 205 docs / 211 ranges per 50-line receipt; 21 / 409 docs across all receipts | the hot item's `stockIncoming` row (232), the hot item's `stockLevels` row (128), the supplier's `supplierActivity` row (5) | other receipts (145), the live-view probe's adjustments (102), PO issue (92), Checkout settlement (26) |
| Checkout sale (`retail.add` → start → arm → record → settle) | 15 / 9 / 18 / 5 / 24 docs | the hot item's `stockLevels` row (120), the branch's `orderCounters` rows (25), `stockReservations` for the hot item (28) | receipts, adjustments, the other till's settlement and arm |
| Balances list (`listBalances`) | 77 docs / 55 ranges | none (a query); its cached result is invalidated by every write to the listed items' `stockLevels` / `stockIncoming` rows | sales, receipts, adjustments, PO issue |
| Needs recount (`listBalances` `recountOnly`) | 79 docs / 55 ranges | none; the recount index range changes only when a balance enters or leaves Needs recount | rare: stays cached (p95 11–131 ms) |
| Activity (`listActivity`) | 29 docs / 5 ranges; the live subscription reads 276–549 | none; every movement inserted in the branch lands at the head of its index range | every receipt line, sale and adjustment |

What this shows:

1. **Receipts starve on one hot item.** Every 50-line receipt includes the hot item. Its balance is written about twice a
   second (the live-view probe, two tills, competing receipts) and its On order row by every PO issue. A 50-line receipt
   holds both rows in its read set for 0.16–0.46 s standalone and 1–8 s under load (execution p95), so nearly every
   attempt overlaps a write. Only 1–7 receipts completed per five-minute soak (the pilot needs 200), with medians of
   8–47 s and 3–7 that exhausted all retries.
2. **The receipt write set is already one balance write per item.** The suspected causes did not show up: each item's
   balance, movement and On order row is written once per receipt, header and summary counters are written once, and
   `supplierActivity` conflicts are rare (≤ 11). The cost is the size of the transaction (the window), not duplicated
   writes.
3. **Checkout failures were unretried conflicts.** All 11 Checkout failures were refused optimistic-concurrency conflicts
   on the hot balance or the branch's number counters. A refused conflict commits nothing, but Checkout did not retry it.
4. **Lists read little but wait.** Handler time is ~20 ms for every list, while execution is 0.1–2 s; conflict-free mutations
   such as `saveOrder` (14 reads) took 0.4–1.1 s median. Most of each window is spent waiting in the backend, not reading.
   Activity is the slowest list and slows further at 2× history although its reads are identical (29 documents): its index
   head receives every movement insert in the branch, so it is never served from cache.

## What changed in this PR

- **5b · Per-branch numbering (D8).** `nextCounter(ctx, kind, branchId)`: the default branch and orders without a
  branch keep `order` / `receipt`, so every existing number and its format stay the same. Other branches use
  `order:<branchKey>` / `receipt:<branchKey>`, and their orders record `orderNumberBranchId` / `receiptNumberBranchId`.
  `convex/pos/branchCounters.test.ts`: two branches selling at once touch disjoint counter documents, and each run has no
  gaps or repeats.
- **Audit fixes (round 2).**
  - A void's recollection order keeps its selling branch.
  - Checkout's branch check also covers the branches an order's numbers came from, so lookup and payment both need that
    branch's grant (`convex/pos/branchLookup.test.ts`).
  - "Go to order #" sends the working branch and applies the full read policy before choosing. It opens the working
    branch's match when there is exactly one, offers every readable match as a choice otherwise, and keeps finding
    receipts issued before per-branch runs.
- **5c · Receipt write set and window.** Each receipt line is inserted once, with its movement (−50 writes per 50-line
  receipt). Order-line and On order updates run alongside posting.
- **Checkout conflict retry.** Product add, start, arm, record and settle use the bounded retry receiving already uses.
- **Bench.**
  - Conflict attribution per function: table, writer and document.
  - Host load per soak.
  - The log poller follows the stream cursor.
  - The approved busy-product rate, held on a fixed timeline and reported as reached.
  - `--gate-report`.
- **Scorecard.**
  - `stock-load-gate` (phase 5) uses `scripts/lib/stock-load-gate.mjs`. It requires every latency path, list budget and
    1×-to-2× comparison at both scales, a ≥ 5-minute observed soak, ≥ 51 items reconciled, and the approved rate, against
    targets fixed in the module (`tests/unit/stock-load-gate.test.ts`).
  - `phase5-tests` requires the two-branch numbering test.

## What remains (decisions for you)

- **50-line receipts sharing the hot item (not met).** With receipts atomic, the hot item's balance must be written less
  often while a receipt is open. Two load parameters, not targets, dominate:
  - **The live-view probe** adjusts the hot item about once a second, which is 45% of receipt conflicts. It could time
    the same live view (the hot branch's Balances) on a different item. That keeps its 200 samples and the ≤ 2 s target,
    and leaves the hot item to sales and receipts.
  - **Competing receipts and PO creation** use the hot item in half of their operations. That is 45% together.

  Changing either needs your approval, like the Checkout rate. If both changed, the hot item would be written by Checkout
  (6 a minute) and the receipts themselves, and the receipts' measured standalone time (0.16–0.46 s) would leave most
  attempts conflict-free.
- **List latency (not met).** The same lists were up to 2× faster in R1 at a lower host load. A rerun on a quiet host is
  needed before any list tuning. This machine did not get quiet in 40 minutes.
- **Sample counts.** With the bench's 0.6 s pacing, each path needs to average under ~0.9 s to reach 200 samples in five
  minutes. Every path that misses its p95 target also misses this one.
- `.arch-phase` stays **4**. Products stay Off, and no sale-switch default changed.
