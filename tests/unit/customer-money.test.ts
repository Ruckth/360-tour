import { describe, expect, it } from 'vitest';
import type { TransactionRow } from '@/components/admin/customers/customer-transactions';
import { entryCells, entryMatches, entryStatus, joinRows, sortEntries, type About } from '@/components/admin/customer-visit/money/join';
import { docParam, paperRefOf, primaryPaper, sendAddress, type Paper } from '@/components/admin/customer-visit/money/model';

/** The Money tab's own rules. The figures themselves come from the server (convex/customers.transactions.test.ts). */
const row = (more: Record<string, unknown>) => ({ key: 'k', at: 1, currency: 'THB', amount: 100000, paid: 0, status: 'noPayment', ...more }) as unknown as TransactionRow;
const paper = (more: Record<string, unknown>) => ({ kind: 'receipt', status: 'issued', number: 'R-000001', events: [], ...more }) as unknown as Paper;

describe('sending', () => {
  it('uses the last address sent to, else the buyer\'s email, else their phone, else none', () => {
    const buyer = paper({ buyer: { name: 'Example', email: 'a@example.com', phone: '+66810000001' } });
    expect(sendAddress(buyer, [])).toEqual({ way: 'email', to: 'a@example.com' });
    expect(sendAddress(buyer, [paper({ events: [{ kind: 'sent', channel: 'email', to: 'old@example.com', at: 1 }, { kind: 'sent', channel: 'whatsapp', to: '+66810000002', at: 2 }] })])).toEqual({ way: 'whatsapp', to: '+66810000002' });
    expect(sendAddress(paper({ buyer: { name: 'Example', phone: '+66810000001' } }), [])).toEqual({ way: 'whatsapp', to: '+66810000001' });
    expect(sendAddress(paper({}), [])).toBeNull();
  });

  it('hands over the tax invoice that counts, never one that no longer does', () => {
    const receipt = paper({ at: 1 }), tax = paper({ kind: 'taxInvoice', at: 2 });
    expect(primaryPaper([receipt, tax])).toBe(tax);
    expect(primaryPaper([receipt, paper({ kind: 'taxInvoice', status: 'cancelled' })])).toBe(receipt);
    expect(primaryPaper([paper({ kind: 'creditNote' })])).toBeUndefined();
  });
});

describe('one row for one thing', () => {
  const none = new Map<string, About>(), noPapers = new Map<string, Paper[]>();
  const receipt = row({ key: 'r', kind: 'receipt', orderId: 'o1', title: 'Receipt R-000001', amount: 10000000, paid: 7000000, status: 'paid', voided: false });
  const visit = row({ key: 'v', kind: 'visit', appointmentId: 'a1', service: 'Massage', staff: 'T', visitStatus: 'completed', amount: null, paid: 3000000, status: 'onBill', onBill: { orderId: 'o1', title: 'Receipt R-000001' } });
  const session = row({ key: 'p', kind: 'package', change: 'consume', label: 'Massage x10', before: 10, after: 9 });

  it('puts the visit on its receipt and the session on its visit, and adds Paid up once', () => {
    const entries = joinRows([session, receipt, visit], new Map([['p', { key: 'p', appointmentId: 'a1' } as About]]));
    expect(entries.map((entry) => [entry.head.key, entry.rows.map((one) => one.key)])).toEqual([['r', ['p', 'r', 'v']]]);
    expect(entryCells(entries[0])).toEqual({ amount: '฿100,000', paid: null });
    expect(entryStatus(entries[0])?.text).toBe('Paid');
  });

  it('keeps a voided receipt and another currency in rows of their own', () => {
    expect(joinRows([{ ...receipt, voided: true } as TransactionRow, visit], none)).toHaveLength(2);
    expect(joinRows([{ ...receipt, currency: 'USD' } as TransactionRow, visit], none)).toHaveLength(2);
  });

  it('adds an open bill\'s deposit to its amount only as far as the row shows it paid', () => {
    const bill = row({ key: 'b', kind: 'bill', orderId: 'o2', title: 'Order 2', amount: 70000, paid: 0, deposits: 30000, status: 'unpaid' });
    const part = { ...visit, onBill: { orderId: 'o2', title: 'Order 2' }, paid: 30000 } as TransactionRow;
    expect(entryCells(joinRows([bill, part], none)[0])).toEqual({ amount: '฿1,000', paid: 'Paid ฿300' });
    expect(entryCells(joinRows([bill], none)[0])).toEqual({ amount: '฿700', paid: null });
  });

  it('says an arrived visit has arrived, not that it is coming up', () => {
    const today = { ...visit, onBill: null, amount: 100000, paid: 0, status: 'upcoming', visitStatus: 'arrived' } as TransactionRow;
    expect(entryStatus(joinRows([today], none)[0])?.text).toBe('Arrived');
  });

  it('finds the visit by its receipt number, with or without commas, and sorts the largest first', () => {
    const other = row({ key: 's', kind: 'receipt', orderId: 'o3', title: 'Receipt R-000002', amount: 380000000, paid: 380000000, status: 'paid', voided: false });
    const entries = joinRows([receipt, visit, other], none);
    expect(entries.filter((one) => entryMatches(one, none, noPapers, 'r-000001 massage')).map((one) => one.key)).toEqual(['r']);
    expect(entries.filter((one) => entryMatches(one, none, noPapers, '3,800,000')).map((one) => one.key)).toEqual(['s']);
    expect(sortEntries(entries, 'date', none)).toBe(entries);
    expect(sortEntries(entries, 'amount', none).map((one) => one.key)).toEqual(['s', 'r']);
  });
});

describe('the address', () => {
  it('keeps one paper in the address, and reads nothing else from it', () => {
    expect(paperRefOf(docParam({ documentId: 'abc1' } as Paper['ref']))).toEqual({ documentId: 'abc1' });
    expect(paperRefOf('s_abc1')).toEqual({ snapshotId: 'abc1' });
    for (const bad of [undefined, '', 'x_abc', 'd_a/b']) expect(paperRefOf(bad)).toBeNull();
  });
});
