// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { papersOn, papersWorld } from './testing/papers.test-support';

/** A receipt says what went back since, and leads to each refund's paper; its own words and money don't change. */
const modules = import.meta.glob('./**/*.ts');
beforeEach(papersOn);
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

describe('a receipt after a refund', () => {
  it('lists the money back with each refund’s paper', async () => {
    const w = await papersWorld(modules), orderId = await w.bill([['Oil', 5000]]);
    const snapshotId = await w.pay(orderId);
    const before = await w.get({ snapshotId });
    expect(before).toMatchObject({ refunded: 0, refunds: [] });
    await w.refund(orderId, 1000);
    await w.refund(orderId, 500);
    const after = await w.get({ snapshotId });
    expect(after.refunded).toBe(1500);
    expect(after.refunds.map(row => row.total)).toEqual([1000, 500]);
    expect([after.lines, after.totals]).toEqual([before.lines, before.totals]);
    const paper = await w.get({ snapshotId: after.refunds[0].snapshotId });
    expect(paper).toMatchObject({ kind: 'refund', totals: { total: 1000 }, refunds: [] });
  });
});
