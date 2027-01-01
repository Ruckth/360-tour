// @vitest-environment edge-runtime
import { afterEach, expect, it, vi } from 'vitest';
import { moneyDay } from '../tests/support/money-day-fixture';
import { NOON } from '../tests/support/voucher-desk-fixture';
import { api } from './_generated/api';
import { resortTodayIso } from './shared/time';

/*
 * The figures of Today and Reports on one set of data, written down before the end-of-day and end-of-month pages were
 * built (20 December to 27 December 2026). They only add to what is shown: none of these may move.
 */
vi.setConfig({ testTimeout: 60_000 });
afterEach(() => { vi.useRealTimers(); });

const today = resortTodayIso(NOON);
const sum = <T,>(rows: readonly T[], of: (row: T) => number) => rows.reduce((total, row) => total + of(row), 0);

it('leaves every total of Today and Reports as it was', async () => {
  const s = await moneyDay();
  const money = (await s.owner.query(api.marketing.report.dayMoney, { day: today }))!;
  const figures: Record<string, unknown> = { today: [money.in, money.out, money.methods.map(row => [row.method, row.in, row.out]).sort()] };
  for (const basis of ['cash', 'cohort'] as const) {
    const report = await s.owner.query(api.marketing.report.getReport, { from: '2026-12-20', to: today, basis });
    figures[basis] = {
      sales: report.sales.length, collected: sum(report.sales, row => row.collected), refunded: sum(report.sales, row => row.refunded), discount: sum(report.sales, row => row.discount),
      saleValue: sum(report.sales, row => row.saleValue ?? 0), vat: sum(report.sales, row => row.vat ?? 0),
      events: [sum(report.events.filter(row => row.kind === 'payment'), row => row.amount), sum(report.events.filter(row => row.kind === 'refund'), row => row.amount)],
      held: sum(report.sales.flatMap(row => row.held ?? []), row => row.amount),
      tenders: [sum(report.tenderByDay, row => row.moneyIn), sum(report.tenderByDay, row => row.moneyOut)],
      vouchers: report.voucherByDay.length,
    };
  }
  expect(figures).toMatchInlineSnapshot(`
    {
      "cash": {
        "collected": 1440000,
        "discount": 0,
        "events": [
          1440000,
          25000,
        ],
        "held": 60000,
        "refunded": 25000,
        "saleValue": 1230000,
        "sales": 7,
        "tenders": [
          1440000,
          25000,
        ],
        "vat": 80467,
        "vouchers": 0,
      },
      "cohort": {
        "collected": 1440000,
        "discount": 0,
        "events": [
          0,
          0,
        ],
        "held": 0,
        "refunded": 25000,
        "saleValue": 1230000,
        "sales": 7,
        "tenders": [
          1440000,
          25000,
        ],
        "vat": 80467,
        "vouchers": 0,
      },
      "today": [
        900000,
        25000,
        [
          [
            "card",
            250000,
            0,
          ],
          [
            "cash",
            200000,
            25000,
          ],
          [
            "stripe",
            50000,
            0,
          ],
          [
            "transfer",
            400000,
            0,
          ],
        ],
      ],
    }
  `);
});
