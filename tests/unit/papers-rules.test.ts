import { describe, expect, it } from 'vitest';
import { includedVat } from '../../convex/shared/orderMath';
import {
  bahtInThaiWords, cleanBuyer, creditValues, paperActions, paperNumber, paperTotalsOf, refundLines, sellerProblem, validTaxId, type Credited, type PaperFacts, type PaperLine,
} from '../../convex/shared/papers';

const line = (key: string, amount: number, vatBase = amount): PaperLine => ({ key, name: key, qty: 1, unitPrice: amount, amount, covered: amount, vatProfile: vatBase ? 'standard' : 'exempt', vatBase });

describe('numbers and names', () => {
  it('checks the thirteenth digit of a tax ID', () => {
    expect(validTaxId('0105561000003')).toBe(true);
    expect(validTaxId('0-1055-61000-00-3')).toBe(true);
    expect(validTaxId('0105561000007')).toBe(false);
    expect(validTaxId('0000000000000')).toBe(false);
    expect(validTaxId('010556100000')).toBe(false);
  });
  it('writes kind, year, branch code and running number', () => {
    expect(paperNumber('taxInvoice', 2026, '00000', 123)).toBe('T2026-00000-000123');
    expect(paperNumber('invoice', 2027, '00002', 1)).toBe('INV2027-00002-000001');
    expect(paperNumber('creditNote', 2026, '00000', 1_000_000)).toBe('CN2026-00000-1000000');
    expect(() => paperNumber('creditNote', 2026, '00000', 0)).toThrow();
  });
  it('asks a company for its tax ID and branch, and a person only for name and address', () => {
    expect(cleanBuyer({ name: ' Fern  Trading ', address: '1 Bay Road', taxId: '0-1055-61000-00-3', branchCode: '00000' }, true))
      .toEqual({ buyer: { name: 'Fern Trading', address: '1 Bay Road', taxId: '0105561000003', branchCode: '00000' } });
    expect(cleanBuyer({ name: 'Mali', address: '2 Hill Road' }, false)).toEqual({ buyer: { name: 'Mali', address: '2 Hill Road' } });
    for (const [input, company] of [[{ name: '', address: 'x' }, false], [{ name: 'A' }, false], [{ name: 'A', address: 'x' }, true], [{ name: 'A', address: 'x', taxId: '123' }, false],
      [{ name: 'A', address: 'x', taxId: '0105561000003' }, true], [{ name: 'A', address: 'x', taxId: '0105561000003', branchCode: '1' }, true], [{ name: 'A', address: 'x', email: 'a@b' }, false]] as const) {
      expect(cleanBuyer(input, company)).toHaveProperty('problem');
    }
  });
  it('makes no tax paper for a branch without its real details', () => {
    const seller = { legalName: 'Fern Resort', address: '1 Bay Road', taxId: '0105561000003', branchCode: '00000', phone: '' };
    expect(sellerProblem(seller)).toBeNull();
    for (const change of [{ taxId: '0000000000000' }, { branchCode: 'HQ' }, { address: ' ' }]) expect(sellerProblem({ ...seller, ...change })).toBeTruthy();
  });
  it('says money in Thai words', () => {
    expect([10700, 1, 0, 2100, 1100, 100_000_000, 1_234_567_89, 10_100_000_050].map(bahtInThaiWords)).toEqual([
      'หนึ่งร้อยเจ็ดบาทถ้วน', 'หนึ่งสตางค์', 'ศูนย์บาทถ้วน', 'ยี่สิบเอ็ดบาทถ้วน', 'สิบเอ็ดบาทถ้วน', 'หนึ่งล้านบาทถ้วน',
      'หนึ่งล้านสองแสนสามหมื่นสี่พันห้าร้อยหกสิบเจ็ดบาทแปดสิบเก้าสตางค์', 'หนึ่งร้อยเอ็ดล้านบาทห้าสิบสตางค์',
    ]);
  });
});

describe('money back', () => {
  /** Pays `parts` back one after the other. */
  const run = (paid: PaperLine[], parts: Array<{ key: string | null; amount: number }>) => {
    let credited: Credited[] = [];
    return parts.map(part => { const step = refundLines(paid, credited, [part]); credited = step.credited; return step; });
  };
  const sum = (steps: ReturnType<typeof run>, field: 'total' | 'vatBase' | 'vat' | 'exempt') => steps.reduce((n, step) => n + step.totals[field], 0);

  it('part refunds close to the satang, for the money and for the VAT', () => {
    const paid = [line('a', 10001), line('b', 33333, 11111), line('c', 7, 0)], totals = paperTotalsOf(paid);
    const steps = run(paid, [{ key: 'a', amount: 1 }, { key: 'b', amount: 11111 }, { key: 'a', amount: 3333 }, { key: 'b', amount: 1 }, { key: 'a', amount: 6667 }, { key: 'b', amount: 22221 }, { key: 'c', amount: 7 }]);
    for (const field of ['total', 'vatBase', 'vat', 'exempt'] as const) expect(sum(steps, field), field).toBe(totals[field]);
    expect(steps.map(step => step.totals.total)).toEqual([1, 11111, 3333, 1, 6667, 22221, 7]);
  });
  it('holds for many odd splits', () => {
    for (let seed = 1; seed < 200; seed++) {
      const paid = [line('a', seed * 97 + 1), line('b', seed * 31 + 5, seed * 13)], parts: Array<{ key: string; amount: number }> = [];
      for (const row of paid) for (let left = row.amount, n = seed; left > 0; n = n * 7 % 101 + 1) { const amount = Math.min(left, n * 11 + 1); parts.push({ key: row.key!, amount }); left -= amount; }
      const steps = run(paid, parts), totals = paperTotalsOf(paid);
      expect([sum(steps, 'total'), sum(steps, 'vatBase'), sum(steps, 'vat')]).toEqual([totals.total, totals.vatBase, totals.vat]);
      expect(steps.every(step => step.totals.vat >= 0 && step.totals.vatBase >= 0)).toBe(true);
    }
  });
  it('spreads money of no line over what is left, and never says less than was paid back', () => {
    const paid = [line('a', 100), line('b', 300, 0)];
    const { lines, totals } = refundLines(paid, [], [{ key: null, amount: 200 }]);
    expect(lines.map(row => row.amount)).toEqual([50, 150]);
    expect(totals).toMatchObject({ total: 200, vatBase: 50, exempt: 150 });
    const over = refundLines(paid, [], [{ key: 'a', amount: 500 }]);
    expect(over.totals.total).toBe(500);
    expect(over.lines.at(-1)).toMatchObject({ name: 'Refund', amount: 100, vatBase: 0 });
  });
  it('shows the first value, the right value and the difference, also after an earlier credit', () => {
    const paid = paperTotalsOf([line('a', 10700)]);
    expect(creditValues(paid, { total: 0, vatBase: 0 }, { total: 3210, vatBase: 3210, exempt: 0, vat: 210 }))
      .toEqual({ before: { total: 10700, vatBase: 10700, exempt: 0, vat: 700 }, after: { total: 7490, vatBase: 7490, exempt: 0, vat: 490 } });
    const again = creditValues(paid, { total: 3210, vatBase: 3210 }, { total: 7490, vatBase: 7490, exempt: 0, vat: 490 });
    expect(again).toEqual({ before: { total: 7490, vatBase: 7490, exempt: 0, vat: 700 - includedVat(3210) }, after: { total: 0, vatBase: 0, exempt: 0, vat: 0 } });
  });
});

describe('what can be done with a paper now', () => {
  const facts: PaperFacts = {
    kind: 'receipt', status: 'issued', mayTax: true, mayRefund: true, mayMoney: true, taxOn: true, linksOn: true, linksLeft: true, printed: false, vat: 700, sellerProblem: null,
    liveTaxInvoice: null, refunded: false, hadTaxInvoice: false, named: true, liveCreditNote: null, original: true, creditWaits: false, liveCredits: false, creditsWait: false, payer: 'same', bill: null,
  };
  const ok = { ok: true }, no = { ok: false, why: expect.any(String) };
  it('one tax invoice, only from a live receipt with VAT that was not refunded', () => {
    expect(paperActions(facts)).toEqual({ print: 'original', send: ok, taxInvoice: ok, creditNote: null, replace: null, cancel: null, skipCredit: null });
    expect(paperActions({ ...facts, refunded: true, hadTaxInvoice: true }).taxInvoice).toEqual(ok);
    for (const change of [{ liveTaxInvoice: 'T1' }, { status: 'cancelled' }, { refunded: true }, { named: false }, { vat: 0 }, { sellerProblem: 'x' }, { mayTax: false }] as const) expect(paperActions({ ...facts, ...change }).taxInvoice).toEqual(no);
    expect(paperActions({ ...facts, taxOn: false }).taxInvoice).toBeNull();
  });
  it('one credit note for a refund, by someone who may refund', () => {
    const refund = { ...facts, kind: 'refund' as const };
    expect(paperActions(refund)).toMatchObject({ creditNote: ok, taxInvoice: null });
    for (const change of [{ liveCreditNote: 'CN1' }, { mayRefund: false }, { original: false }, { sellerProblem: 'x' }]) expect(paperActions({ ...refund, ...change }).creditNote).toEqual(no);
    // Someone can say it needs none, only while one is missing.
    expect(paperActions(refund).skipCredit).toBeNull();
    expect(paperActions({ ...refund, creditWaits: true }).skipCredit).toEqual(ok);
    expect(paperActions({ ...refund, creditWaits: true, mayRefund: false }).skipCredit).toEqual(no);
  });
  it('fixing: a live credit note stops only the cancel, not for a paid or changed bill, not twice', () => {
    const taxInvoice = { ...facts, kind: 'taxInvoice' as const }, invoice = { ...facts, kind: 'invoice' as const };
    expect(paperActions(taxInvoice)).toMatchObject({ replace: ok, cancel: ok });
    for (const change of [{ liveCredits: true }, { creditsWait: true }]) expect(paperActions({ ...taxInvoice, ...change })).toMatchObject({ replace: ok, cancel: no });
    expect(paperActions({ ...invoice, bill: 'open' })).toMatchObject({ replace: ok, cancel: ok, send: ok });
    for (const bill of ['paid', 'partPaid', 'closed'] as const) expect(paperActions({ ...invoice, bill })).toMatchObject({ replace: no, cancel: ok, send: bill === 'closed' ? no : ok });
    // The payer was corrected: made again for that person, if the asker may open them.
    expect(paperActions({ ...taxInvoice, payer: 'changed' }).replace).toEqual(ok);
    for (const payer of ['away', 'nobody'] as const) expect(paperActions({ ...taxInvoice, payer })).toMatchObject({ replace: no, cancel: ok });
    for (const status of ['replaced', 'cancelled'] as const) expect(paperActions({ ...taxInvoice, status })).toMatchObject({ replace: no, cancel: no, send: no });
    expect(paperActions({ ...facts, kind: 'creditNote' })).toMatchObject({ replace: null, cancel: ok });
  });
  it('the second print is a copy, and links run out', () => {
    expect(paperActions({ ...facts, printed: true, linksLeft: false })).toMatchObject({ print: 'copy', send: no });
    expect(paperActions({ ...facts, linksOn: false }).send).toBeNull();
  });
});
