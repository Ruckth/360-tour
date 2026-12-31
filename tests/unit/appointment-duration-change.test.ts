// @vitest-environment happy-dom
import { act, createElement, type ComponentProps, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { getFunctionName } from 'convex/server';
import type { Doc, Id } from 'convex/_generated/dataModel';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ConfirmProvider } from '@/components/admin/ConfirmDialog';
import { IntlProvider } from 'use-intl';
import commerce from '../../messages/commerce/en.json';
import { AppointmentSheet } from '@/components/admin/AppointmentSheet';
import { hasDirtyUnsavedGuard } from '@/hooks/use-unsaved-guard';
const intl = { locale: 'en', messages: commerce, timeZone: 'Asia/Bangkok' } as unknown as ComponentProps<typeof IntlProvider>;

const mocks = vi.hoisted(() => ({ update: vi.fn(), intake: null as unknown, addOns: undefined as unknown, finance: undefined as unknown }));
vi.mock('@/platform/localized-navigation', () => ({ Link: ({ children, ...props }: { children: ReactNode }) => createElement('a', props, children) }));
vi.mock('@/components/admin/AppointmentFinancials', () => ({ AppointmentFinancials: () => null, AppointmentMoneyBlock: () => null }));
vi.mock('@/components/admin/AppointmentHistory', () => ({ AppointmentHistory: () => null }));
vi.mock('convex/react', () => ({
  useQuery: (ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
    if (args === 'skip') return undefined;
    if (getFunctionName(ref) === 'pos/orders:appointmentFees') return [];
    if (getFunctionName(ref) === 'services/intake:appointmentDetails') return mocks.intake;
    if (getFunctionName(ref) === 'services/addOns:listAddOns') return mocks.addOns;
    if (getFunctionName(ref) === 'services/admin:getAppointmentFinancials') return mocks.finance;
    if (getFunctionName(ref) === 'pos/orders:ordersForBooking') return { balance: { total: 0, paid: 0, owed: 0, refunded: 0, credit: 0 }, activeOrder: null, orders: [], discardedOrders: [] };
    return undefined;
  },
  useMutation: (ref: Parameters<typeof getFunctionName>[0]) => getFunctionName(ref).endsWith(':updateAppointmentDetails') ? mocks.update : vi.fn(),
  usePaginatedQuery: () => ({ results: [], status: 'Exhausted', loadMore: vi.fn() }),
}));

const start = Date.parse('2030-01-10T14:00:00+07:00');
const thai = {
  _id: 'svc0thai' as Id<'services'>, name: 'Thai massage', category: 'Wellness', slug: 'thai', description: '', status: 'active', durationMin: 60, bufferMin: 15, price: 80000, currency: 'THB',
  staffIds: ['staff0nok' as Id<'staff'>], options: [{ durationMin: 60, price: 80000 }, { durationMin: 90, price: 110000 }],
} as Doc<'services'>;
const appointment = {
  _id: 'appt0001' as Id<'appointments'>, _creationTime: start, serviceId: thai._id, staffId: 'staff0nok' as Id<'staff'>, serviceNameSnapshot: 'Thai massage', staffNameSnapshot: 'Nok',
  status: 'booked', paymentStatus: 'unpaid', price: 80000, currency: 'THB', revision: 2, start, end: start + 60 * 60_000, blockedUntil: start + 75 * 60_000,
  guestName: 'Somchai', guestPhone: '0812345678', guestPhoneDigits: '', amountPaid: 0, amountRefunded: 0, source: 'admin', confirmationCode: 'SVC-0001', accessToken: 'fixture', createdAt: start,
} as Doc<'appointments'>;

let root: Root;
const button = (name: string) => [...document.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === name || b.textContent?.trim() === name)!;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  mocks.update.mockReset().mockResolvedValue(null);
  mocks.intake = null;
  mocks.addOns = undefined;
  mocks.finance = undefined;
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

it('changes the booked length with duration chips, confirms the new end and price, and sends the option terms', async () => {
  await act(async () => root.render(createElement(IntlProvider, intl, createElement(ConfirmProvider, null, createElement(AppointmentSheet, {
    appointment, services: [thai], staffById: new Map(), serviceById: new Map([[thai._id, thai]]), onBookAgain: vi.fn(), onClose: vi.fn(),
  })))));
  await act(async () => button('Edit appointment').click());
  const radio = (minutes: number) => document.querySelector<HTMLInputElement>(`input[type=radio][value="${minutes}"]`)!;
  expect(radio(60).checked).toBe(true);
  await act(async () => radio(90).click());
  await act(async () => document.querySelector('form')!.requestSubmit());
  const dialog = document.querySelector('[role=alertdialog], [role=dialog]:last-of-type')!;
  expect(dialog.textContent).toContain('From: Thai massage · 60 min · 14:00 – 15:00');
  expect(dialog.textContent).toContain('To: Thai massage · 90 min · 14:00 – 15:30 · 15 min turnaround · available again 15:45 · ฿1,100.');
  await act(async () => button('Change service').click());
  expect(mocks.update).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    appointmentId: appointment._id, expectedRevision: 2, serviceId: thai._id, durationMin: 90,
    expectedService: { durationMin: 90, bufferMin: 15, price: 110000, currency: 'THB' },
  }));
});

it('saves guest details alone without touching the service or its length', async () => {
  await act(async () => root.render(createElement(IntlProvider, intl, createElement(ConfirmProvider, null, createElement(AppointmentSheet, {
    appointment, services: [thai], staffById: new Map(), serviceById: new Map([[thai._id, thai]]), onBookAgain: vi.fn(), onClose: vi.fn(),
  })))));
  await act(async () => button('Edit appointment').click());
  await act(async () => document.querySelector('form')!.requestSubmit());
  expect(mocks.update).toHaveBeenCalledOnce();
  expect(mocks.update.mock.calls[0][0]).not.toHaveProperty('durationMin');
  expect(mocks.update.mock.calls[0][0]).not.toHaveProperty('serviceId');
});

it('says when the guest\'s contact isn\'t shown, and saves the visit without sending an empty one as a change', async () => {
  const hidden = { ...appointment, guestPhone: '', contactHidden: true as const };
  await act(async () => root.render(createElement(IntlProvider, intl, createElement(ConfirmProvider, null, createElement(AppointmentSheet, {
    appointment: hidden, services: [thai], staffById: new Map(), serviceById: new Map([[thai._id, thai]]), onBookAgain: vi.fn(), onClose: vi.fn(),
  })))));
  expect(document.body.textContent).toContain('You can’t see this guest’s phone, email or notes.');
  await act(async () => button('Edit appointment').click());
  expect(document.body.textContent).toContain('Saving keeps them.');
  expect(document.querySelector('form input[type="tel"], form input[type="email"], form textarea')).toBeNull();
  await act(async () => document.querySelector('form')!.requestSubmit());
  expect(mocks.update).toHaveBeenCalledOnce();
  expect(mocks.update.mock.calls[0][0]).toMatchObject({ guestName: 'Somchai', guestPhone: '' });
  expect(mocks.update.mock.calls[0][0].guestEmail || mocks.update.mock.calls[0][0].notes || undefined).toBeUndefined();
});

it('asks before closing the sheet or opening its editor loses typed service details answers', async () => {
  mocks.intake = {
    snapshot: { fields: [{ key: 'pressure', label: 'Pressure', type: 'text', purpose: 'care', subject: 'occupant', stage: 'beforeService', audience: ['desk'], visibility: 'standard', required: false }] },
    bookingAnswers: {}, beforeServiceAnswers: {}, revision: 1,
  };
  const onClose = vi.fn();
  await act(async () => root.render(createElement(IntlProvider, intl, createElement(ConfirmProvider, null, createElement(AppointmentSheet, {
    appointment: { ...appointment, intakeRevision: 'rev-1' }, services: [thai], staffById: new Map(), serviceById: new Map([[thai._id, thai]]), onBookAgain: vi.fn(), onClose,
  })))));
  const answer = document.getElementById('ap-later-pressure') as HTMLInputElement;
  expect(hasDirtyUnsavedGuard()).toBe(false);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(answer, 'Firm');
    answer.dispatchEvent(new Event('input', { bubbles: true }));
  });
  // Registered: links, Back and reload ask too.
  expect(hasDirtyUnsavedGuard()).toBe(true);
  const dialog = () => document.querySelector('[role=alertdialog]');
  await act(async () => button('Edit appointment').click());
  expect(dialog()?.textContent).toContain('Discard unsaved changes?');
  await act(async () => button('Keep editing').click());
  expect((document.getElementById('ap-later-pressure') as HTMLInputElement).value).toBe('Firm');
  await act(async () => button('Close').click());
  expect(dialog()?.textContent).toContain('Discard unsaved changes?');
  expect(onClose).not.toHaveBeenCalled();
  await act(async () => button('Discard').click());
  expect(onClose).toHaveBeenCalledOnce();
});

const pressureIntake = (saved: Record<string, string>) => ({
  snapshot: { fields: [{ key: 'pressure', label: 'Pressure', type: 'text', purpose: 'care', subject: 'occupant', stage: 'beforeService', audience: ['desk'], visibility: 'standard', required: false }] },
  bookingAnswers: {}, beforeServiceAnswers: saved, revision: 1,
});
async function answerPressure(value: string) {
  const answer = document.getElementById('ap-later-pressure') as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(answer, value);
    answer.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

it('counts a service details answer put back to its saved value as nothing to lose', async () => {
  mocks.intake = pressureIntake({ pressure: 'Soft' });
  const onClose = vi.fn();
  await act(async () => root.render(createElement(IntlProvider, intl, createElement(ConfirmProvider, null, createElement(AppointmentSheet, {
    appointment: { ...appointment, intakeRevision: 'rev-1' }, services: [thai], staffById: new Map(), serviceById: new Map([[thai._id, thai]]), onBookAgain: vi.fn(), onClose,
  })))));
  await answerPressure('Firm');
  expect(hasDirtyUnsavedGuard()).toBe(true);
  await answerPressure('Soft');
  expect(hasDirtyUnsavedGuard()).toBe(false);
  expect(button('Save service details').disabled).toBe(true);
  await act(async () => button('Close').click());
  expect(document.querySelector('[role=alertdialog]')).toBeNull();
  expect(onClose).toHaveBeenCalledOnce();
});

it('asks before Book again drops a typed service details answer', async () => {
  mocks.intake = pressureIntake({});
  const onBookAgain = vi.fn();
  const sheet = (status: Doc<'appointments'>['status']) => createElement(IntlProvider, intl, createElement(ConfirmProvider, null, createElement(AppointmentSheet, {
    appointment: { ...appointment, status, intakeRevision: 'rev-1' }, services: [thai], staffById: new Map(), serviceById: new Map([[thai._id, thai]]), onBookAgain, onClose: vi.fn(),
  })));
  await act(async () => root.render(sheet('booked')));
  await answerPressure('Firm');
  // The guest doesn't arrive while staff are still typing: the sheet now offers Book again.
  await act(async () => root.render(sheet('no_show')));
  const dialog = () => document.querySelector('[role=alertdialog]');
  await act(async () => button('Book again').click());
  expect(dialog()?.textContent).toContain('Discard unsaved changes?');
  await act(async () => button('Keep editing').click());
  expect(onBookAgain).not.toHaveBeenCalled();
  await act(async () => button('Book again').click());
  await act(async () => button('Discard').click());
  expect(onBookAgain).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ _id: appointment._id, status: 'no_show' }));
});

const hot = { _id: 'addon0hot' as Id<'serviceAddOns'>, name: 'Hot stones', durationMin: 15, price: 40000, currency: 'THB', categories: ['Wellness'], serviceIds: [], status: 'active' };
const aroma = { ...hot, _id: 'addon0aroma' as Id<'serviceAddOns'>, name: 'Aroma oil upgrade', durationMin: 0, price: 20000 };
const withHotStones = {
  ...appointment, serviceDurationMin: 60, end: start + 75 * 60_000, blockedUntil: start + 90 * 60_000,
  addOns: [{ addOnId: hot._id, name: 'Hot stones', minutes: 15, price: 40000 }],
} as Doc<'appointments'>;
const renderSheet = (row: Doc<'appointments'>) => act(async () => root.render(createElement(IntlProvider, intl, createElement(ConfirmProvider, null, createElement(AppointmentSheet, {
  appointment: row, services: [thai], staffById: new Map(), serviceById: new Map([[thai._id, thai]]), onBookAgain: vi.fn(), onClose: vi.fn(),
})))));

it('shows the add-ons as sold, the whole time and the total, and changes them in one save', async () => {
  mocks.addOns = [aroma, hot];
  await renderSheet(withHotStones);
  const text = document.body.textContent;
  expect(text).toContain('Thai massage · 60 min · ฿800');
  expect(text).toContain('Hot stones · +15 min · ฿400');
  expect(text).toContain('14:00 – 15:15 (75 min)');
  expect(text).toMatch(/Total\s*฿1,200/);
  await act(async () => button('Change add-ons').click());
  const box = (label: string) => [...document.querySelectorAll('label')].find(l => l.textContent?.startsWith(label))!.querySelector('input')!;
  expect(box('Hot stones').checked).toBe(true);
  await act(async () => box('Aroma oil upgrade').click());
  expect(document.body.textContent).toContain('14:00 – 15:15 (75 min), then 15 min turnaround');
  expect(document.body.textContent).toContain('Total ฿1,400');
  await act(async () => button('Save add-ons').click());
  expect(mocks.update).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    appointmentId: appointment._id, expectedRevision: 2, guestName: 'Somchai', addOnIds: [hot._id, aroma._id], expectedAddOns: { minutes: 15, price: 60000 },
  }));
});

it('says why paid appointments keep their add-ons, and keeps the add-on minutes through a service change', async () => {
  mocks.addOns = [hot];
  await renderSheet({ ...withHotStones, paymentStatus: 'paid' });
  expect(button('Change add-ons')).toBeUndefined();
  expect(document.body.textContent).toContain("Already paid, so the add-ons can't change.");
  await renderSheet(withHotStones);
  await act(async () => button('Edit appointment').click());
  await act(async () => document.querySelector<HTMLInputElement>('input[type=radio][value="90"]')!.click());
  await act(async () => document.querySelector('form')!.requestSubmit());
  expect(document.querySelector('[role=alertdialog], [role=dialog]:last-of-type')?.textContent).toContain('To: Thai massage 90 + Hot stones · 14:00 – 15:45');
});

it('offers no add-on row for a service without add-ons', async () => {
  mocks.addOns = [];
  await renderSheet(appointment);
  expect(button('Change add-ons')).toBeUndefined();
  expect(document.body.textContent).not.toContain('Add-ons');
  expect(document.body.textContent).not.toContain('Total');
});

const stretch = { ...thai, _id: 'svc0stretch' as Id<'services'>, name: 'Stretch', options: undefined, durationMin: 45, bufferMin: 10, price: 150000 } as Doc<'services'>;
const facial = { ...stretch, _id: 'svc0facial' as Id<'services'>, name: 'Facial', category: 'Face' } as Doc<'services'>;
const renderWith = (row: Doc<'appointments'>, services = [thai, stretch, facial]) => act(async () => root.render(createElement(IntlProvider, intl, createElement(ConfirmProvider, null, createElement(AppointmentSheet, {
  appointment: row, services, staffById: new Map(), serviceById: new Map(services.map((s) => [s._id, s])), onBookAgain: vi.fn(), onClose: vi.fn(),
})))));
const chooseService = async (name: string) => {
  await act(async () => document.querySelector<HTMLElement>('[aria-label=Service]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
  await act(async () => ([...document.querySelectorAll<HTMLElement>('[role=option]')].find((option) => option.textContent?.startsWith(name))!).click());
};

it('names the add-ons that stay and the ones a new service drops, and saves exactly those', async () => {
  mocks.addOns = [hot];
  const both = { ...withHotStones, end: start + 75 * 60_000, addOns: [...withHotStones.addOns!, { addOnId: 'addon0mask' as Id<'serviceAddOns'>, name: 'Eye mask', minutes: 0, price: 10000 }] } as Doc<'appointments'>;
  await renderWith(both);
  await act(async () => button('Edit appointment').click());
  await chooseService('Stretch');
  expect(document.body.textContent).toContain('Eye mask doesn\'t go with Stretch and will be removed. Hot stones stays as sold.');
  await act(async () => document.querySelector('form')!.requestSubmit());
  const confirm = document.querySelector('[role=alertdialog], [role=dialog]:last-of-type')!.textContent;
  expect(confirm).toContain('To: Stretch 45 + Hot stones · 14:00 – 15:00');
  expect(confirm).toContain('Removes Eye mask.');
  await act(async () => button('Change service').click());
  expect(mocks.update).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ serviceId: stretch._id, addOnIds: [hot._id], expectedAddOns: { minutes: 15, price: 40000 } }));
  mocks.update.mockClear();
  await renderWith(both);
  await act(async () => button('Edit appointment').click());
  await chooseService('Facial');
  expect(document.body.textContent).toContain('Hot stones, Eye mask don\'t go with Facial and will be removed.');
  await act(async () => document.querySelector('form')!.requestSubmit());
  await act(async () => button('Change service').click());
  expect(mocks.update).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ serviceId: facial._id, addOnIds: [], expectedAddOns: { minutes: 0, price: 0 } }));
});

it.each([
  [{ status: 'in_service' }, 'Add-ons can only change while the appointment is booked or arrived.'],
  [{ paymentStatus: 'refunded' }, "Refunded, so the add-ons can't change."],
  [{ amountPaid: 30000 }, "A deposit is paid, so the add-ons can't change."],
  [{ stripeCheckoutExpiresAt: Date.now() + 600_000 }, "Checkout is in progress, so the add-ons can't change."],
  [{}, 'It’s on open order #77. Remove it from that order before changing the add-ons.'],
])('says why the add-ons are locked: %o', async (patch, reason) => {
  mocks.addOns = [hot];
  mocks.finance = { openOrderNumber: 77, money: { owed: 0 } };
  await renderSheet({ ...withHotStones, ...patch } as Doc<'appointments'>);
  expect(button('Change add-ons')).toBeUndefined();
  expect(document.body.textContent).toContain(reason);
});

it('lets staff remove add-ons once the service is priced as a range, and shows loading instead of "no longer offered"', async () => {
  const ranged = { ...thai, options: [{ durationMin: 60, price: 80000, rangedPrice: { minimum: 80000, maximum: 120000, deposit: 30000, conditions: 'Oil' } }] } as Doc<'services'>;
  await act(async () => root.render(createElement(IntlProvider, intl, createElement(ConfirmProvider, null, createElement(AppointmentSheet, {
    appointment: withHotStones, services: [ranged], staffById: new Map(), serviceById: new Map([[ranged._id, ranged]]), onBookAgain: vi.fn(), onClose: vi.fn(),
  })))));
  await act(async () => button('Change add-ons').click());
  expect(document.querySelector('[role=status][aria-label="Loading add-ons"]')).not.toBeNull();
  expect(document.body.textContent).not.toContain('No longer offered');
  expect(button('Save add-ons').disabled).toBe(true);
});

it('offers the guest’s own page from the appointment while the visit page is off', async () => {
  const linked = () => document.querySelector('a[href="/admin/customers/cust0somchai"]');
  await renderSheet(appointment);
  expect(linked()).toBeNull();
  await renderSheet({ ...appointment, attendeeId: 'cust0somchai' as Id<'customers'> });
  expect(linked()?.textContent).toBe('View customer');
});
