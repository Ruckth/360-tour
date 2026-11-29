# Stock mixed-load gate (Phase 5)

**Result: the gate does not pass.** Measured 29 Nov 2026 with
`node scripts/heavy.mjs node scripts/bench/stock-load.mjs --preset pilot` on a disposable, isolated, anonymous local
Convex backend (127.0.0.1, fresh per run, no cloud deployment, no providers). Pilot scale: 10,000 orders, 50,000 lines,
100,000 movements and 2,000 variants at 1×, repeated at 2× history; 55% of the data in one branch, 20,000 movements and
500 historical lines on one hot item; ten staff sessions with live views; five-minute soak per scale.

- Before: `origin/main` `acc731be` with the instrumented bench from this PR, Checkout calls without a client retry (main's
  UI has none). Evidence: [`stock-load-baseline.json`](stock-load-baseline.json).
- After: this branch at `a7dd0b36` (Phase 5 round 1). Evidence: [`stock-load-gate.json`](stock-load-gate.json), which
  `scripts/arch-scorecard.mjs` (`stock-load-gate`) reads. The later commit `e0b6ea8a` only reformats the same statements.

The machine is shared: other agents' browser, mutation-testing and unit runs kept the 1-minute load average at 10–57 on
10 CPUs during every soak (recorded per soak below). Timings are therefore pessimistic. Read and write counts, conflicts and
drift are not affected by host load.

## Before and after

p95 in milliseconds, with the number of samples. The pilot also requires ≥ 200 samples per path in each five-minute soak.

| Path (p95 ms, n) | Target | Before 1x | Before 2x | After 1x | After 2x |
| --- | --- | --- | --- | --- | --- |
| list_balances | ≤ 500 | 1,045 (254) | 1,220 (156) | 588 (366) | 261 (150) |
| list_balances_search | ≤ 500 | 761 (254) | 1,124 (154) | 246 (364) | 118 (150) |
| list_balances_recount | ≤ 500 | 131 (254) | 101 (154) | 11 (364) | 12 (150) |
| list_balances_20branch | ≤ 500 | 1,005 (254) | 2,179 (154) | 692 (364) | 1,181 (150) |
| list_activity_all | ≤ 500 | 2,957 (254) | 6,006 (154) | 1,672 (364) | 6,836 (150) |
| list_activity_hot_variant | ≤ 500 | 1,537 (252) | 3,103 (154) | 1,198 (364) | 3,761 (148) |
| list_activity_rare_write_off | ≤ 500 | 46 (251) | 288 (153) | 160 (364) | 314 (147) |
| list_orders_open | ≤ 500 | 759 (251) | 1,389 (153) | 677 (364) | 1,285 (147) |
| list_orders_on_order_hot | ≤ 500 | 783 (251) | 1,058 (153) | 422 (364) | 469 (147) |
| list_requests_hot_item | ≤ 500 | 20 (251) | 28 (153) | 10 (363) | 16 (147) |
| retail_browse | ≤ 500 | 1,074 (251) | 1,441 (153) | 510 (363) | 315 (147) |
| pos_checkout_sale | — | 9,687 (83) | 18,551 (52) | 10,577 (114) | 30,057 (48) |
| order_create_and_issue | — | 4,051 (106) | 7,937 (72) | 2,266 (130) | 10,170 (57) |
| receipt_50_lines | ≤ 1,000 | 36,075 (7) | 52,417 (3) | 27,145 (1) | 39,199 (1) |
| live_refresh_ms | ≤ 2,000 | 1,337 (88) | 2,816 (56) | 1,088 (123) | 2,452 (49) |
| Unrecovered failures | 0 | 16 (receipt 5, Checkout 11) | 14 (receipt 3, Checkout 7, live view 4) | 7 (receipt 7) | 3 (receipt 3) |
| Balance/incoming drift | 0/0 | 0/0 | 0/0 | 0/0 | 0/0 |
| Competing receipts: one winner | all | 91/91 OVER_RECEIPT | 58/58 OVER_RECEIPT | 110/110 OVER_RECEIPT | 48/48 OVER_RECEIPT |
| Host load avg (10 CPUs) | — | 25.32→56.72 | 24.31→31.42 | 18.32→10.23 | 16.15→22.19 |


Static budgets pass before and after, at both scales: every 25-row stock list reads ≤ 79 documents, ≤ 55 ranges and
≤ 22 KiB, with 0% growth from 1× to 2×. The 50-line receipt reads 205 documents in 211 ranges (budget 350 / 225); this PR
lowers its writes from 307 to 257 (budget 350). Competing receipts on one order always end with one winner and an
`OVER_RECEIPT` refusal for the excess, the unrelated branch's live views never changed, and balances and On order
reconcile with zero drift after every soak.

## 5a: conflicts and reads per path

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
  branch keep `order` / `receipt`, so every existing number and its format stay the same; other branches use
  `order:<branchKey>` / `receipt:<branchKey>` and their orders record `orderNumberBranchId` / `receiptNumberBranchId`.
  "Go to order #" looks a number up per run (two new additive indexes). `convex/pos/branchCounters.test.ts`: two branches
  selling at the same time touch disjoint counter documents, each run is gap-free with no repeats, and the default run
  continues from its existing value.
- **5c · Receipt write set and window.** Each receipt line is inserted once, with its movement (−50 writes per 50-line
  receipt). Order-line and On order updates run alongside posting instead of after it.
- **Checkout conflict retry.** Product add, start, arm, record and settle use the same bounded retry receiving already
  uses (`postStockWithRetry`); the bench mirrors it.
- **Bench.** Conflict attribution per function, host load per soak, a log poller that follows the stream cursor instead
  of re-reading the whole buffer every 500 ms, and `--gate-report`.
- **Scorecard.** `stock-load-gate` (phase 5) reads `stock-load-gate.json` and checks the pilot criteria with targets
  fixed in the scorecard; `phase5-tests` requires the two-branch numbering test.

## What remains

- **50-line receipts sharing a hot item (not met).** To meet ≤ 1 s p95, zero unrecovered failures and 200 receipts per
  soak, the hot balance and On order row must leave the long transaction. The likely design posts the receipt and its
  lines in one transaction, then applies each item's balance, movement and On order change in its own small transaction
  (or a short follow-up per receipt). This changes when On hand reflects a delivery and how corrections see a
  not-yet-applied line. That is a change to stock-posting semantics and needs a decision, so it is not in this PR.
- **List latency (not met).** Activity p95 is 1.7 s at 1× and 6.8 s at 2×; Balances for a 20-branch buyer, open POs and
  POS browse are 0.5–1.3 s. Reads are within budget and flat, so the remaining time is backend wait under write load
  and host load. A rerun on a quiet host is needed before tuning further. The bench's raw `onUpdate` Activity subscription
  never splits its page (276–549 documents per refresh), which the app's `usePaginatedQuery` would split. That is
  recorded here but not changed, so the workload stays comparable.
- **An unattributed receipt conflict.** After round 1, receipts also report conflicts on `supplierReceipts` written by
  other receipts (96 at 1×, 39 at 2×). The receipt's own reads of that table are point lookups (reference, order), so the
  conflicting range still needs to be found.
- **Sample counts.** The pilot's ≥ 200 samples per path need faster paths: with the bench's 0.6 s pacing, a receipt must
  average under ~0.9 s to reach 200 in five minutes.
- `.arch-phase` stays **4**. Products stay Off, and no sale-switch default changed.
