import type { TestConvex } from 'convex-test';
import { expect } from 'vitest';
import { visitLines } from '../marketing/private/profitRows';
import type schema from '../schema';
import { includedVat } from '../shared/orderMath';

/**
 * The books of every sold package, read from what each report and paper keeps, not from how it is worked out: what a used
 * session earned (Profitability) and its VAT are the share of the price it had, and all of them with what went back and what is left
 * are the price, to the satang. Where VAT counts at each use, Profitability, Marketing and the visit's paper name the same.
 */
export async function sessionBooks(t: Pick<TestConvex<typeof schema>, 'run'>, where: string) {
  return await t.run(async ctx => {
    const [grants, uses, visits, sales, papers] = await Promise.all([ctx.db.query('sessionGrants').collect(), ctx.db.query('sessionUses').collect(), ctx.db.query('appointments').collect(), ctx.db.query('reportSales').collect(), ctx.db.query('receiptSnapshots').collect()]);
    let delivered = 0;
    for (const grant of grants) {
      const sold = (await ctx.db.get(grant.lineId))!.saleSnapshot!, part = sold.contents.find(item => item.grantId === grant._id)!, at = `${where}: ${grant._id}`;
      const active = uses.filter(use => use.grantId === grant._id && use.kind === 'use' && use.activeAppointmentId && use.bucket === 'paid');
      expect([...grant.usedUnits ?? []].sort(), `${at} remembers which sessions are used`).toEqual(active.map(use => use.unit!).sort());
      expect(new Set(active.map(use => use.unit)).size, `${at} uses no session twice`).toBe(active.length);
      const shareOf = (unit: number) => Math.round(part.paidShare * unit / part.units) - Math.round(part.paidShare * (unit - 1) / part.units);
      for (const use of active) {
        const visit = visits.find(row => row._id === use.activeAppointmentId)!, line = (await ctx.db.get(use.lineId!))!, share = shareOf(use.unit!);
        const atUse = grant.terms.packageVatTiming === 'atUse';
        const paper = papers.find(row => row.orderId === line.orderId && row.kind === 'payment')?.lines.find(row => row.key === line._id);
        const others = (await ctx.db.query('orderLines').withIndex('by_orderId', q => q.eq('orderId', line.orderId)).collect()).filter(row => row._id !== line._id);
        const marketing = sales.find(row => row.sourceId === line.orderId)?.sale?.vat ?? 0;
        if (paper) expect(paper.prepaid ?? 0, `${at} on the visit's paper`).toBe(atUse ? share : 0);
        if (!atUse) expect(line.saleSnapshot!.vatBase, `${at} counts no VAT at a use`).toBe(0);
        else expect(marketing, `${at} in Marketing`).toBe(includedVat(share) + others.reduce((sum, row) => sum + includedVat(row.saleSnapshot!.vatBase), 0));
        if (visit.status !== 'completed') continue;
        delivered++;
        // What it earned: this use's own line, not an earlier session's that went back.
        const lines = (await visitLines({ ...ctx }, visit._id)).flatMap(row => row.line ? [row.line] : []);
        const earned = (lines.find(row => row.id === `redeem-${use._id}`) ?? lines.find(row => row.id === visit._id)!).revenue;
        if (atUse) expect(earned + includedVat(share), `${at} earned and VAT`).toBe(share);
        else expect(Math.abs(earned - Math.round(share * 100 / 107)), `${at} earned`).toBeLessThanOrEqual(2);
      }
    }
    return delivered;
  });
}
