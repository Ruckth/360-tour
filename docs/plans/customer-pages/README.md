# Customer pages — plan

Status: design proposal, 2026-11-28. No application code changed.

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

1. **MVP:** directory + profile on existing `convex/pos/customers.ts` (search, edit, archive, merge, orders, history). The MVP Money card shows POS spend and how many bills are open (not what they owe); voucher and package balances arrive with the Phase 3 ledger, branch-aware and resolved to the canonical (kept) customer. POS-spend-only score with Referrals unavailable and Retention marked "Limited data".
2. **Linked stays:** `bookings.customerId` with unambiguous phone/email auto-link + staff review, property→branch, Today board.
3. **History & value:** `customerMetrics`, indexed sorts, timeline, package/voucher ledger, full score, finance gating.
4. **Follow-ups:** claims/outcomes, consent-aware review/return/birthday flows, conversation and review linking, credit, memberships.

## Decisions needed

1. **Tier badge for front desk / ops managers?** design.md hides tier behind finance access, while metrics.md says it is spend-only, reveals no margin, and helps VIP hospitality at check-in. *Recommend: show it.*
2. **Who gets the credit when payer ≠ guest?** Revenue to the payer (`orders.customerId`), Retention to the staying guest (`bookings.customerId`)?
3. **Stay costs:** property-level cost schedules (cleaning, per-night, OTA fee %) or per-booking entry? Until one exists, Margin covers spa/services only.
4. **Tier clawback:** revert a promotion only on void or a full refund within 30 days?
5. **Score anchors:** keep fixed (฿300k revenue cap, ฿200k referral cap) or auto-calibrate once there are 100+ customers?

## Decided

- **Unpaid amount deferred to Phase 3; it needs Checkout's live pricing.** The Phase 1 Money card shows POS spend and how many bills are open, not what they owe.

## Risks

- **`appointments.attendeeId` may never be set in production** (research found only tests writing it). The MVP's service-margin and retention fallback depend on it, so confirm this before Phase 1.
- Bookings, chats and reviews aren't linked to customer records, so Retention and Referrals stay partial until Phase 2.
- Customers, bookings and orders have no branch field yet, so legacy records are owner-only until then.
- Merge moves only orders. Totals must follow `mergedInto` until merge covers every linked domain.
- **Phase 3, pre-existing:** `listCustomerOrders`: Convex ignores maximumRowsRead/maximumBytesRead when an end cursor is set, so a reactive page can grow (e.g. a merge moving many orders into an open profile) and read every row's refunds. Same as main; the Phase 3 timeline should replace it with server-bounded ranges.
