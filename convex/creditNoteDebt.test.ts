// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from './_generated/api';
import { NOON } from './testing/customerVisit.test-support';
import { papersOn, papersWorld } from './testing/papers.test-support';

/** A refund on a sale with a live tax invoice owes a credit note from the moment it is stored. */
const modules = import.meta.glob('./**/*.ts');
beforeEach(papersOn);
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

async function invoiced() {
  const w = await papersWorld(modules), orderId = await w.bill([['Oil', 5000]]);
  await w.taxInvoice(await w.pay(orderId));
  const { lines } = (await w.owner.query(api.pos.orders.getOrder, { orderId }))!;
  const refundNow = () => w.owner.mutation(api.pos.commands.refundLine.refundLine, { orderId, lineId: lines[0]._id, amount: 1000, currency: 'THB', method: 'cash', reason: 'Returned', idempotencyKey: 'refund-debt-1' });
  const gaps = () => w.t.run(async ctx => (await ctx.db.query('paperGaps').collect()).map(gap => [gap.kind, gap.state]));
  const nights = async (from: number, to: number) => {
    for (let day = from; day <= to; day++) {
      vi.setSystemTime(NOON + day * 86_400_000);
      await w.t.mutation(internal.pos.paperJobs.check, {});
      for (let round = 0; round < 7; round++) await w.later();
    }
  };
  return { ...w, refundNow, gaps, nights };
}

describe('the credit note a refund owes', () => {
  it('is on record in the refund’s own transaction, and settled by the note', async () => {
    const w = await invoiced();
    await w.refundNow();
    expect(await w.gaps()).toEqual([['creditNote', 'retry']]);
    await w.later();
    expect((await w.documents()).map(row => row.kind)).toEqual(['taxInvoice', 'creditNote']);
    expect(await w.gaps()).toEqual([['creditNote', 'done']]);
  });

  it('waits, however long, while tax documents are switched off before the job runs', async () => {
    const w = await invoiced();
    await w.refundNow();
    vi.stubEnv('TAX_DOCUMENTS_ENABLED', '');
    await w.later();
    await w.nights(1, 9);
    expect((await w.documents()).map(row => row.kind)).toEqual(['taxInvoice']);
    expect(await w.gaps()).toEqual([['creditNote', 'retry']]);
    vi.stubEnv('TAX_DOCUMENTS_ENABLED', 'true');
    await w.nights(10, 10);
    expect((await w.documents()).map(row => row.kind)).toEqual(['taxInvoice', 'creditNote']);
    expect(await w.gaps()).toEqual([['creditNote', 'done']]);
  });
});
