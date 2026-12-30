// @vitest-environment happy-dom
import { act, createElement, type ComponentProps, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { getFunctionName } from 'convex/server';
import type { Doc } from 'convex/_generated/dataModel';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { IntlProvider } from 'use-intl';
import messages from '../../messages/en.json';
import { ConfirmProvider } from '@/components/admin/ConfirmDialog';
import { AppointmentFinancials, AppointmentMoneyDialog, AppointmentMoneyBlock } from '@/components/admin/AppointmentFinancials';
const mocks = vi.hoisted(() => ({ push: vi.fn(), pay: vi.fn(), refund: vi.fn(), correct: vi.fn(), query: vi.fn() }));
vi.mock('convex/react', () => ({
  useQuery: () => mocks.query(),
  useMutation: (ref: Parameters<typeof getFunctionName>[0]) => {
    const name = getFunctionName(ref);
    return name.endsWith(':markAppointmentPaid') ? mocks.pay : name.endsWith(':refundAppointment') ? mocks.refund : mocks.correct;
  }
}));
vi.mock('@/platform/navigation', () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock('@/platform/localized-navigation', () => ({ Link: ({ children, ...props }: { children: ReactNode }) => createElement('a', props, children) }));
const now = Date.UTC(2026,10,1,5);
const appointment = { _id: 'appointment1', price: 120000, currency: 'THB', status: 'completed', paymentStatus: 'paid', revision: 4 } as Doc<'appointments'>;
const payment = { _id: 'payment1', amount: 120000, currency: 'THB', method: 'cash', effectiveAt: now - 1000, recordedAt: now, recordedBy: 'desk@example.com', status: 'recorded', refunded: 0 } as Doc<'appointmentPayments'>;
const intl = { locale: 'en', messages, timeZone: 'Asia/Bangkok' } as unknown as ComponentProps<typeof IntlProvider>;
let root: Root;
const render = (node: ReactNode) => act(async () => root.render(createElement(IntlProvider, intl, createElement(ConfirmProvider, null, node))));
const button = (text: string) => [...document.querySelectorAll('button')].find(el => el.textContent?.trim() === text);
const startsWith = (text: string) => [...document.querySelectorAll('button')].find(el => el.textContent?.trim().startsWith(text));
const click = (el: Element | undefined) => act(async () => (el as HTMLElement).click());
const type = (id: string, value: string) => act(async () => {
  const el = document.getElementById(id) as HTMLInputElement;
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(now);
  Object.values(mocks).forEach(fn => fn.mockReset().mockResolvedValue(null));
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ''; vi.unstubAllGlobals(); vi.useRealTimers(); });
it('shows accurate net/refunded balances, actual receipt path, legacy unknowns and refund provenance', async () => {
  mocks.query.mockReturnValue({ revision: 4, money: { gross: 120000, refunded: 20000, net: 100000, owed: 0 }, received: { gross: 120000, refunded: 20000, net: 100000 }, addOns: [], unitemised: 1200, payments: [], orders: [{ orderId: 'order1', receiptNumber: 42, charged: 120000, refundable: 100000 }], refunds: [{ _id: 'refund1', amount: 20000, method: 'cash', reason: 'Courtesy', effectiveAt: now - 60000, recordedAt: now, recordedBy: 'desk@example.com' }] });
  await render(createElement(AppointmentFinancials, { appointment }));
  expect(document.body.textContent).toContain('Paid ฿1,000 · Refunded ฿200');
  expect(document.querySelector('a')?.getAttribute('href')).toContain('order1');
  expect(document.body.textContent).toContain('Correct the tender or payment date');
  // The recorder reads as the part of the sign-in email before the @.
  expect(document.body.textContent).toContain('· desk');
  expect(document.body.textContent).not.toContain('desk@example.com');
  expect(button('Entered by mistake…')).toBeUndefined();
});
it('validates a refund cap/reason, retains failed draft and retries exactly the original attempt', async () => {
  const onClose = vi.fn(); mocks.refund.mockRejectedValueOnce(new Error('Connection lost')).mockResolvedValueOnce(null);
  await render(createElement(AppointmentMoneyDialog, { appointment, revision: 4, dialog: { kind: 'refund', paymentId: payment._id, max: 100000 }, onClose }));
  expect(startsWith('Record refund')?.disabled).toBe(true);
  await type('af-reason', 'Partial service refund'); await type('af-amount', '1000.01');
  expect(startsWith('Record refund')?.disabled).toBe(true);
  await type('af-amount', '250'); await click(button('Record refund ฿250'));
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('Connection lost');
  expect((document.getElementById('af-amount') as HTMLInputElement).value).toBe('250');
  expect((document.getElementById('af-reason') as HTMLTextAreaElement).value).toBe('Partial service refund');
  expect(onClose).not.toHaveBeenCalled();
  await click(button('Retry same refund'));
  expect(mocks.refund).toHaveBeenCalledTimes(2);
  expect(mocks.refund.mock.calls[1]).toEqual(mocks.refund.mock.calls[0]);
  expect(mocks.refund.mock.calls[0][0]).toMatchObject({ expectedRevision: 4, amount: 25000, method: 'cash', currency: 'THB', reason: 'Partial service refund', paymentId: 'payment1' });
  expect(onClose).toHaveBeenCalledOnce();
});
it.each([
  ['a receipt paid by card', { orderId: 'order1' }, 'card'],
  ['a receipt nothing is known of, or one paid online', { orderId: 'order2' }, 'cash'],
  ['a payment by transfer', { paymentId: 'payment1' }, 'transfer'],
])('starts the refund of %s on the way it was paid', async (_name, source, method) => {
  const data = { money: { gross: 120000, refunded: 0, net: 120000, owed: 0 }, received: { gross: 120000, refunded: 0, net: 120000 }, addOns: [], payments: [{ ...payment, method: 'transfer' }], refunds: [], orders: [{ orderId: 'order1', method: 'card' }, { orderId: 'order2', method: null }] };
  await render(createElement(AppointmentMoneyDialog, { appointment, revision: 4, data, dialog: { kind: 'refund', ...source, max: 100000 }, onClose: vi.fn() } as never));
  await type('af-reason', 'Courtesy'); await click(startsWith('Record refund'));
  expect(mocks.refund.mock.calls[0]?.[0]).toMatchObject({ ...source, method });
});
it('blocks duplicate submits and dismissal while payment is pending, preserving business date and reviewed revision', async () => {
  let resolve!: () => void; mocks.pay.mockImplementation(() => new Promise<void>(done => { resolve = done; }));
  const onClose = vi.fn();
  await render(createElement(AppointmentMoneyDialog, { appointment: { ...appointment, paymentStatus: 'unpaid' }, revision: 4, dialog: { kind: 'pay' }, onClose }));
  expect(document.querySelector('[role="dialog"] h2')?.textContent).toBe('Record a payment taken elsewhere');
  expect(document.body.textContent).toContain('Received now');
  expect(document.body.textContent).not.toContain('This does not charge the guest.');
  await click(button('Record ฿1,200')); await click(button('Record ฿1,200'));
  expect(mocks.pay).toHaveBeenCalledOnce();
  await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(onClose).not.toHaveBeenCalled();
  expect(mocks.pay.mock.calls[0][0]).toMatchObject({ expectedRevision: 4, method: 'cash', effectiveAt: now });
  await act(async () => resolve()); expect(onClose).toHaveBeenCalledOnce();
});
it('requires a reason for mistaken entry cancellation and preserves the same correction key on retry', async () => {
  mocks.correct.mockRejectedValueOnce(new Error('Network failed')).mockResolvedValueOnce(null);
  await render(createElement(AppointmentMoneyDialog, { appointment, revision: 4, dialog: { kind: 'cancel', payment }, onClose: vi.fn() }));
  expect(button('Void entry')?.disabled).toBe(true);
  await type('af-reason', 'No money was received'); await click(button('Void entry'));
  await click(button('Void entry'));
  expect(mocks.correct).toHaveBeenCalledTimes(2); expect(mocks.correct.mock.calls[1]).toEqual(mocks.correct.mock.calls[0]);
  expect(mocks.correct.mock.calls[0][0]).toMatchObject({ action: 'cancel', expectedRevision: 4, paymentId: payment._id, reason: 'No money was received' });
});

it('mounts a recorded payment cancellation, requires review/reason and freezes pending/lost-response retries', async () => {
  const data = { revision: 4, money: { gross: 120000, refunded: 0, net: 120000, owed: 0 }, received: { gross: 120000, refunded: 0, net: 120000 }, addOns: [], payments: [payment], orders: [], refunds: [] };
  mocks.query.mockReturnValue(data);
  let reject!: (error: Error) => void;
  mocks.correct.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; })).mockResolvedValueOnce(null);
  await render(createElement(AppointmentFinancials, { appointment }));
  expect(document.body.textContent).toContain('Recorded at the desk');
  await click(button('Entered by mistake…'));
  expect(button('Void entry')?.disabled).toBe(true);
  await type('af-reason', 'Old manual paid entry was a mistake');
  await click(button('Void entry'));
  expect(mocks.correct).toHaveBeenCalledOnce();
  expect(mocks.correct.mock.calls[0][0]).toMatchObject({ appointmentId: appointment._id, expectedRevision: 4, paymentId: payment._id, action: 'cancel', reason: 'Old manual paid entry was a mistake' });
  expect(mocks.correct.mock.calls[0][0]).not.toHaveProperty('legacyChangeId');
  expect(mocks.correct.mock.calls[0][0]).not.toHaveProperty('method');
  expect(mocks.correct.mock.calls[0][0]).not.toHaveProperty('effectiveAt');
  expect(button('Keep payment')?.disabled).toBe(true);
  await click(button('Void entry'));
  await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(mocks.correct).toHaveBeenCalledOnce();
  await act(async () => reject(new Error('Response lost after commit')));
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('Response lost');
  expect(document.getElementById('af-reason')?.closest('fieldset')?.disabled).toBe(true);
  // Refreshed query data must not replace the original review or submitted attempt on retry.
  mocks.query.mockReturnValue({ ...data, revision: 5, legacyManualPayment: null, money: { gross: 0, refunded: 0, net: 0, owed: 1200 }, received: { gross: 0, refunded: 0, net: 0 }, addOns: [], unitemised: 0 });
  await render(createElement(AppointmentFinancials, { appointment: { ...appointment, paymentStatus: 'unpaid', revision: 5 } }));
  await click(button('Void entry'));
  expect(mocks.correct).toHaveBeenCalledTimes(2);
  expect(mocks.correct.mock.calls[1]).toEqual(mocks.correct.mock.calls[0]);
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
});
it.each(['unknown', 'refunded', 'receipt', 'provider'])('does not expose manual Entered by mistake for %s money', async kind => {
  mocks.query.mockReturnValue({ revision: 4, legacyManualPayment: null, money: { gross: 1200, refunded: kind === 'refunded' ? 100 : 0, net: 1100, owed: 0 }, received: { gross: 1200, refunded: kind === 'refunded' ? 100 : 0, net: 1100 }, addOns: [], unitemised: kind === 'provider' ? 0 : 1200, payments: kind === 'provider' ? [{ ...payment, method: 'provider' }] : [], orders: kind === 'receipt' ? [{ orderId: 'order1', charged: 1200, refundable: 1200 }] : [], refunds: [] });
  await render(createElement(AppointmentFinancials, { appointment }));
  expect(button('Entered by mistake…')).toBeUndefined();
});

it('uses a disabled payment button that cannot route while another action is pending', async () => {
  mocks.query.mockReturnValue({ money: { net: 0, owed: 1200 } });
  await render(createElement(AppointmentMoneyBlock, { appointment: { ...appointment, status: 'booked', paymentStatus: 'unpaid' }, disabled: true }));
  const take = button('Take payment')!;
  expect(take.disabled).toBe(true);
  expect(document.querySelector('a')).toBeNull();
  await click(take);
  expect(mocks.push).not.toHaveBeenCalled();
});

for (const kind of ['pay', 'refund', 'amend', 'cancel', 'cancelUnrecorded'] as const) {
  it(`guards the ${kind} draft on dismissal and bypasses the prompt after success`, async () => {
    const onClose = vi.fn();
    const dialog: ComponentProps<typeof AppointmentMoneyDialog>['dialog'] = kind === 'refund'
      ? { kind, paymentId: payment._id, max: 100000 }
      : kind === 'cancelUnrecorded' ? { kind: 'cancel', payment: { ...payment, method: 'unrecorded' } }
      : kind === 'amend' || kind === 'cancel' ? { kind, payment }
      : { kind };
    await render(createElement(AppointmentMoneyDialog, { appointment, revision: 4, dialog, onClose }));
    if (kind === 'pay') await click(button('Card'));
    else await type('af-reason', 'Reviewed correction');
    if (kind === 'refund') await type('af-amount', '250');
    await click(button('Close'));
    expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain('Discard unsaved changes?');
    expect(onClose).not.toHaveBeenCalled();
    await click(button('Keep editing'));
    if (kind !== 'pay') expect((document.getElementById('af-reason') as HTMLTextAreaElement).value).toBe('Reviewed correction');
    const confirm = kind === 'pay' ? 'Record ฿1,200' : kind === 'refund' ? 'Record refund ฿250' : kind === 'amend' ? 'Save correction' : 'Void entry';
    await click(button(confirm));
    expect(onClose).toHaveBeenCalledOnce();
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(kind === 'pay' ? mocks.pay : kind === 'refund' ? mocks.refund : mocks.correct).toHaveBeenCalledOnce();
  });
}
it('closes an unchanged appointment draft without prompting, including a reverted method', async () => {
  const onClose = vi.fn();
  await render(createElement(AppointmentMoneyDialog, { appointment, revision: 4, dialog: { kind: 'pay' }, onClose }));
  await click(button('Card')); await click(button('Cash')); await click(button('Close'));
  expect(onClose).toHaveBeenCalledOnce();
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
});

it.each(['method', 'time', 'amount'] as const)('guards an appointment %s edit independently of its reason', async field => {
  const onClose = vi.fn();
  await render(createElement(AppointmentMoneyDialog, { appointment, revision: 4, dialog: { kind: 'refund', paymentId: payment._id, max: 100000 }, onClose }));
  if (field === 'method') await click(button('Card'));
  if (field === 'time') await type('af-time', '08:30');
  if (field === 'amount') await type('af-amount', '250');
  await click(button('Close'));
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain('Discard unsaved changes?');
  await click(button('Discard'));
  expect(onClose).toHaveBeenCalledOnce();
  expect(mocks.refund).not.toHaveBeenCalled();
});
