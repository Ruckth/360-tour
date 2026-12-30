// @vitest-environment happy-dom
import { chooseOption } from "../support/select-field";
import { act, createElement, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { getFunctionName } from 'convex/server';
import type { Doc, Id } from 'convex/_generated/dataModel';
import { IntlProvider } from 'use-intl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import messages from '../../messages/en.json';
import { appointmentQuestionCatalog } from "convex/shared/intakeCatalog";
import { NewAppointmentDialog } from '@/components/admin/NewAppointmentDialog';
const mocks = vi.hoisted(() => ({ create: vi.fn(), query: vi.fn(), addOns: [] as unknown[] }));
// The leave question has its own tests (leave-questions.test.ts); nothing here closes with typed work.
vi.mock("@/hooks/use-unsaved-guard", () => ({ useUnsavedGuard: () => ({ confirmDiscard: async () => true }) }));
vi.mock('convex/react', () => ({
  useMutation: () => mocks.create,
  useQuery: (ref: Parameters<typeof getFunctionName>[0], args: unknown) => (args === 'skip' ? undefined : getFunctionName(ref).endsWith(':bookingFields') ? mockIntake
    : getFunctionName(ref).endsWith(':listAddOns') ? mocks.addOns : mocks.query(getFunctionName(ref), args)),
}));
const now = Date.parse('2026-11-01T12:00:00+07:00');
const staff = { _id: 'staff1', name: 'Mali', status: 'active', color: '#abc' } as Doc<'staff'>;
const service = { _id: 'service1', name: 'Massage', category: 'Wellness', description: '', slug: 'massage', status: 'active', durationMin: 60, bufferMin: 15, price: 120000, currency: 'THB', staffIds: [staff._id] } as Doc<'services'>;
const intl = { locale: 'en', messages, timeZone: 'Asia/Bangkok' } as unknown as ComponentProps<typeof IntlProvider>;
let root: Root;
let mockIntake: { revision: string; fields: ReturnType<typeof appointmentQuestionCatalog> } | null;
beforeEach(() => {
  mockIntake = null;
  mocks.addOns = [];
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(now);
  mocks.create.mockReset().mockResolvedValue({ appointmentId: 'created1' });
  mocks.query.mockReset().mockImplementation((name: string) => name.endsWith(':listServices') ? [service] : name.endsWith(':listStaff') ? [staff] : name.endsWith(':findOpenSlots') ? [] : name.endsWith(':findNextOpenSlot') ? undefined : { warnings: [], needsReason: false, problem: null });
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ''; vi.unstubAllGlobals(); vi.useRealTimers(); });
it.each([
  ['2020-01-02', Date.parse('2020-01-02T10:07:00+07:00'), 'Completed · Unpaid'],
  ['2026-11-01', now - 30 * 60000, 'In progress · Unpaid'],
])('submits the mounted %s entry at its actual time and displays its default service/payment state', async (date, start, label) => {
  const onCreated = vi.fn();
  await act(async () => root.render(createElement(IntlProvider, intl, createElement(NewAppointmentDialog, { draft: { date, start, staffId: staff._id }, services: [service], staff: [staff], onClose: vi.fn(), onCreated }))));
  expect(document.body.textContent).toContain(label);
  await act(async () => (document.querySelector('form') as HTMLFormElement).requestSubmit());
  expect(mocks.create).toHaveBeenCalledOnce();
  expect(mocks.create.mock.calls[0][0]).toMatchObject({ serviceId: service._id, staffId: staff._id, start });
  // The trusted mutation derives status; the form cannot inject a fictitious paid/completed flag.
  expect(mocks.create.mock.calls[0][0]).not.toHaveProperty('status');
  expect(mocks.create.mock.calls[0][0]).not.toHaveProperty('paymentStatus');
  expect(onCreated).toHaveBeenCalledWith('created1' as Id<'appointments'>, start, expect.anything());
});


/** The person (or Auto) the staff picker has chosen, as it reads: "Mali", "Auto, Mali"; '' when none. */
const chosenStaff = () => document.querySelector('#na-staff [aria-checked=true]')?.getAttribute('aria-label') ?? '';

it("shows a directly operable staff selector and preserves explicit calendar assignment", async () => {
  const start = now + 24 * 60 * 60000;
  await act(async () => root.render(createElement(IntlProvider, intl, createElement(NewAppointmentDialog, { draft: { date: '2026-11-02', start, staffId: staff._id }, services: [service], staff: [staff], onClose: vi.fn(), onCreated: vi.fn() }))));
  expect(document.getElementById('na-staff')?.getAttribute('role')).toBe('radiogroup');
  expect(chosenStaff()).toBe('Mali');
  expect([...document.querySelectorAll('button')].some(b => b.textContent?.trim() === 'Change')).toBe(false);
  expect(staffOptions()).toContain('Auto, Least busy');
});

it("requires an actual person for historical work and keeps archived people marked", async () => {
  const archived = { ...staff, _id: 'staff2', name: 'Nok', status: 'archived' } as Doc<'staff'>;
  mocks.query.mockImplementation((name: string) => name.endsWith(':listServices') ? [service] : name.endsWith(':listStaff') ? [staff, archived] : name.endsWith(':findOpenSlots') ? [] : name.endsWith(':findNextOpenSlot') ? undefined : { warnings: [], needsReason: false, problem: null });
  await act(async () => root.render(createElement(IntlProvider, intl, createElement(NewAppointmentDialog, { draft: { date: '2020-01-02' }, services: [service], staff: [staff, archived], onClose: vi.fn(), onCreated: vi.fn() }))));
  // Nobody is chosen until someone picks who did the work.
  expect(chosenStaff()).toBe('');
  const options = staffOptions();
  expect(options.some(o => o.includes('Auto'))).toBe(false);
  expect(options).toContain('Nok, Archived');
});


const slotAt = (time: string) => ({ start: Date.parse(`2026-11-01T${time}:00+07:00`), staffIds: [staff._id], autoStaffId: staff._id });
const withSlots = (...times: string[]) => mocks.query.mockImplementation((name: string) => name.endsWith(':listServices') ? [service] : name.endsWith(':listStaff') ? [staff] : name.endsWith(':findOpenSlots') ? times.map(slotAt) : { warnings: [], needsReason: false, problem: null });
const timeButton = (label: string) => [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === label) as HTMLButtonElement | undefined;
const staffOptions = () => [...document.querySelectorAll('#na-staff [role=radio]')].map(o => o.getAttribute('aria-label') ?? '');
const setTime = (value: string) => act(async () => {
  const input = document.getElementById('na-actual-time') as HTMLInputElement;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});

it("opens today as a normal booking: 24-hour chips, Auto staff, no time box and one sentence", async () => {
  withSlots('15:00', '16:30');
  await act(async () => root.render(createElement(IntlProvider, intl, createElement(NewAppointmentDialog, { draft: { date: '2026-11-01' }, services: [service], staff: [staff], onClose: vi.fn(), onCreated: vi.fn() }))));
  expect(timeButton('15:00')?.getAttribute('aria-pressed')).toBe('true');
  expect(timeButton('16:30')).toBeDefined();
  expect(timeButton('Other time…')).toBeDefined();
  expect(document.getElementById('na-actual-time')).toBeNull();
  expect(document.body.textContent).not.toContain('Booked · Unpaid');
  expect(document.body.textContent).not.toContain('Past work');
  expect(chosenStaff()).toBe('Auto, Mali');
  expect(timeButton('Book Massage · 15:00')).toBeDefined();
  // No footer Cancel: the dialog closes with ✕.
  expect(timeButton('Cancel')).toBeUndefined();
  await act(async () => (document.querySelector('form') as HTMLFormElement).requestSubmit());
  expect(mocks.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ start: slotAt('15:00').start, staffId: staff._id }));
});

it("never offers a time that has already started, and books the first later one", async () => {
  withSlots('09:00', '15:00');
  await act(async () => root.render(createElement(IntlProvider, intl, createElement(NewAppointmentDialog, { draft: { date: '2026-11-01', staffId: staff._id }, services: [service], staff: [staff], onClose: vi.fn(), onCreated: vi.fn() }))));
  expect(timeButton('09:00')).toBeUndefined();
  expect(timeButton('15:00')?.getAttribute('aria-pressed')).toBe('true');
  expect(staffOptions().some(o => o.includes('Auto'))).toBe(true);
});

it("Other time… swaps the chips for a time box; a service that has ended is past work, one that started minutes ago is a booking", async () => {
  withSlots('15:00');
  await act(async () => root.render(createElement(IntlProvider, intl, createElement(NewAppointmentDialog, { draft: { date: '2026-11-01', staffId: staff._id }, services: [service], staff: [staff], onClose: vi.fn(), onCreated: vi.fn() }))));
  await act(async () => timeButton('Other time…')!.click());
  expect(timeButton('15:00')).toBeUndefined();
  expect((document.getElementById('na-actual-time') as HTMLInputElement).value).toBe('15:00');
  // Started one minute ago: still running, so a normal booking, as the server treats it.
  await setTime('11:59');
  expect(document.getElementById('na-actual-time')).not.toBeNull();
  expect(staffOptions().some(o => o.includes('Auto'))).toBe(true);
  await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  // Hours ago: the service and its turnaround have ended, so past work names the person and Auto goes.
  await setTime('08:00');
  expect(staffOptions().some(o => o.includes('Auto'))).toBe(false);
});

it("a calendar slot that started before now opens as past work with the time box", async () => {
  withSlots('15:00');
  await act(async () => root.render(createElement(IntlProvider, intl, createElement(NewAppointmentDialog, { draft: { date: '2026-11-01', start: now - 2 * 60 * 60000, staffId: staff._id }, services: [service], staff: [staff], onClose: vi.fn(), onCreated: vi.fn() }))));
  expect(document.body.textContent).toContain('Past work · Verify service and staff.');
  expect(document.querySelectorAll('input[type=time]')).toHaveLength(1);
  expect(timeButton('15:00')).toBeUndefined();
  expect(staffOptions().some(o => o.includes('Auto'))).toBe(false);
});

const thai = { ...service, _id: 'thai1', name: 'Thai massage', durationMin: 60, price: 80000, options: [{ durationMin: 60, price: 80000 }, { durationMin: 90, price: 110000 }, { durationMin: 120, price: 140000 }] } as Doc<'services'>;
const withThai = () => mocks.query.mockImplementation((name: string) => name.endsWith(':listServices') ? [thai] : name.endsWith(':listStaff') ? [staff] : name.endsWith(':findOpenSlots') ? [slotAt('14:00')] : { warnings: [], needsReason: false, problem: null });
const renderThai = () => act(async () => root.render(createElement(IntlProvider, intl, createElement(NewAppointmentDialog, { draft: { date: '2026-11-01' }, services: [thai], staff: [staff], onClose: vi.fn(), onCreated: vi.fn() }))));
const radio = (minutes: number) => document.querySelector<HTMLInputElement>(`input[type=radio][value="${minutes}"]`)!;

it("books the chosen length: slots re-query with it, the summary and button name it, and it is remembered", async () => {
  window.localStorage.clear();
  withThai();
  await renderThai();
  // The default length is pre-selected; a single-length service has no chips at all.
  expect(document.querySelector('fieldset legend')?.textContent).toBe('Service');
  expect([...document.querySelectorAll('legend')].map(legend => legend.textContent)).toContain('Duration');
  expect(radio(60).checked).toBe(true);
  expect(timeButton('Thai massage · from ฿800')).toBeDefined();
  await act(async () => radio(90).click());
  const slotCalls = mocks.query.mock.calls.filter(([name]) => name.endsWith(':findOpenSlots'));
  expect(slotCalls.at(-1)?.[1]).toEqual({ serviceId: thai._id, durationMin: 90, date: '2026-11-01', staffId: undefined });
  expect(mocks.query.mock.calls.filter(([name]) => name.endsWith(':previewAppointmentTime')).at(-1)?.[1]).toMatchObject({ durationMin: 90 });
  expect(document.body.textContent).toContain('90 min · ฿1,100 · 15 min turnaround');
  expect(timeButton('Book Thai massage · 90 min · 14:00')).toBeDefined();
  await act(async () => (document.querySelector('form') as HTMLFormElement).requestSubmit());
  expect(mocks.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ serviceId: thai._id, durationMin: 90, expectedPrice: 110000, start: slotAt('14:00').start }));
  expect(JSON.parse(window.localStorage.getItem('admin.staff.lastDurations')!)).toEqual({ [thai._id]: 90 });
  // The next booking starts on the last length used for this service.
  await act(async () => root.unmount());
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await renderThai();
  expect(radio(90).checked).toBe(true);
});

it("leaves single-length bookings unchanged: no duration in the slot query or the payload", async () => {
  withSlots('15:00');
  await act(async () => root.render(createElement(IntlProvider, intl, createElement(NewAppointmentDialog, { draft: { date: '2026-11-01' }, services: [service], staff: [staff], onClose: vi.fn(), onCreated: vi.fn() }))));
  expect(document.querySelectorAll('input[type=radio]')).toHaveLength(0);
  expect(mocks.query.mock.calls.find(([name]) => name.endsWith(':findOpenSlots'))?.[1]).not.toHaveProperty('durationMin');
  await act(async () => (document.querySelector('form') as HTMLFormElement).requestSubmit());
  expect(mocks.create.mock.calls[0][0]).not.toHaveProperty('durationMin');
});

it("keeps the chosen time through a duration change, or clears it and says so; never picks another", async () => {
  const open: Record<number, string[]> = { 60: ['13:00', '14:00', '15:00'], 90: ['13:00', '14:00'], 120: ['12:30', '15:00'] };
  mocks.query.mockImplementation((name: string, args: { durationMin?: number }) => name.endsWith(':listServices') ? [thai] : name.endsWith(':listStaff') ? [staff] : name.endsWith(':findOpenSlots') ? open[args.durationMin ?? 60].map(slotAt) : { warnings: [], needsReason: false, problem: null });
  window.localStorage.clear();
  await renderThai();
  await act(async () => timeButton('14:00')!.click());
  await act(async () => radio(90).click());
  expect(timeButton('14:00')?.getAttribute('aria-pressed')).toBe('true');
  expect(timeButton('Book Thai massage · 90 min · 14:00')).toBeDefined();
  await act(async () => radio(120).click());
  // 14:00 isn't open for 120 min: nothing is chosen (not 12:30 or 15:00) and the form says why.
  expect([...document.querySelectorAll('button[aria-pressed=true]')].map(b => b.textContent)).not.toContain('12:30');
  expect(timeButton('12:30')?.getAttribute('aria-pressed')).toBe('false');
  expect(timeButton('15:00')?.getAttribute('aria-pressed')).toBe('false');
  expect(document.querySelector('[role=status]:not([aria-label])')?.textContent).toBe("14:00 isn't open for 120 min. Pick another time.");
  expect(timeButton('Book appointment')?.disabled).toBe(true);
  await act(async () => (document.querySelector('form') as HTMLFormElement).requestSubmit());
  expect(mocks.create).not.toHaveBeenCalled();
  await act(async () => timeButton('15:00')!.click());
  expect(document.body.textContent).not.toContain("isn't open for");
  await act(async () => (document.querySelector('form') as HTMLFormElement).requestSubmit());
  expect(mocks.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ durationMin: 120, start: slotAt('15:00').start }));
});

it("names the selected staff member when switching staff makes the retained time unavailable", async () => {
  const nok = { ...staff, _id: 'staff2' as Id<'staff'>, name: 'Nok' };
  const massage = { ...thai, staffIds: [staff._id, nok._id] };
  mocks.query.mockImplementation((name: string, args: { staffId?: Id<'staff'> }) => {
    if (name.endsWith(':listServices')) return [massage];
    if (name.endsWith(':listStaff')) return [staff, nok];
    if (name.endsWith(':findOpenSlots')) return (args.staffId === nok._id ? ['15:00'] : ['14:00']).map(slotAt);
    return { warnings: [], needsReason: false, problem: null };
  });
  window.localStorage.clear();
  await renderThai();
  await act(async () => timeButton('14:00')!.click());
  await act(async () => radio(90).click());
  const nokOption = [...document.querySelectorAll<HTMLButtonElement>('#na-staff [role=radio]')].find(option => option.getAttribute('aria-label') === 'Nok')!;
  await act(async () => nokOption.click());
  expect(chosenStaff()).toBe('Nok');
  expect(document.querySelector('[role=status]:not([aria-label])')?.textContent).toBe("Nok isn't available at 14:00. Pick another time.");
  expect(timeButton('15:00')?.getAttribute('aria-pressed')).toBe('false');
  expect(timeButton('Book appointment')?.disabled).toBe(true);
});

it('shows the selected stay’s linked appointment before a service is picked', async () => {
  const stay = { bookingId: 'booking1' as Id<'bookings'>, guestName: 'Mia', guestPhone: '+66812345678', villaName: 'Pool Villa' };
  mocks.query.mockImplementation((name: string, args: unknown) => {
    if (name.endsWith(':stayAppointments') && JSON.stringify(args) === JSON.stringify({ bookingId: stay.bookingId })) {
      return { appointments: [{ _id: 'appointment1', serviceName: 'Herbal compress', start: now, status: 'booked' }], complete: true };
    }
    return undefined;
  });
  await act(async () => root.render(createElement(IntlProvider, intl, createElement(NewAppointmentDialog, {
    draft: { date: '2026-11-01', stay }, services: [service], staff: [staff], onClose: vi.fn(), onCreated: vi.fn(),
  }))));
  const linked = document.querySelector('[aria-label="Linked spa appointments"]');
  expect(linked?.textContent).toMatch(/Herbal compress.*booked/);
  expect(mocks.create).not.toHaveBeenCalled();
});

it("D20 keeps the choices after a submit-time slot conflict and lets staff choose another time", async () => {
  withSlots('15:00', '16:30');
  mocks.create.mockImplementationOnce(async () => {
    withSlots('16:30');
    throw new Error('That time was just taken. Please choose another time.');
  });
  const onCreated = vi.fn();
  await act(async () => root.render(createElement(IntlProvider, intl, createElement(NewAppointmentDialog, {
    draft: { date: '2026-11-01', staffId: staff._id },
    services: [service], staff: [staff], onClose: vi.fn(), onCreated,
  }))));
  const form = document.querySelector('form')!;
  const guest = document.querySelector<HTMLInputElement>('#na-name')!;
  guest.value = 'Mia';
  await act(async () => form.requestSubmit());
  expect(document.body.textContent).toContain('That time was just taken');
  expect(document.body.textContent).toContain('15:00 is no longer open');
  expect(chosenStaff()).toBe('Mali');
  expect(guest.value).toBe('Mia');
  expect(form.querySelector<HTMLButtonElement>('button[type=submit]')?.disabled).toBe(true);
  expect(onCreated).not.toHaveBeenCalled();

  await act(async () => timeButton('16:30')!.click());
  await act(async () => form.requestSubmit());
  expect(mocks.create).toHaveBeenLastCalledWith(expect.objectContaining({
    start: slotAt('16:30').start, staffId: staff._id, serviceId: service._id, guestName: 'Mia',
  }));
  expect(onCreated).toHaveBeenCalledOnce();
});

it("keeps the tapped slot's time across a service change, and moves to the next open time when it no longer fits", async () => {
  const facial = { ...service, _id: 'facial1', name: 'Facial', durationMin: 90 } as Doc<'services'>;
  // Massage is open at 15:00; the longer Facial only from 16:30.
  mocks.query.mockImplementation((name: string, args: { serviceId?: string }) => name.endsWith(':listServices') ? [service, facial] : name.endsWith(':listStaff') ? [staff]
    : name.endsWith(':findOpenSlots') ? (args.serviceId === facial._id ? ['16:30'] : ['14:00', '15:00', '16:30']).map(slotAt) : { warnings: [], needsReason: false, problem: null });
  await act(async () => root.render(createElement(IntlProvider, intl, createElement(NewAppointmentDialog, {
    draft: { date: '2026-11-01', staffId: staff._id, start: slotAt('15:00').start }, services: [service, facial], staff: [staff], onClose: vi.fn(), onCreated: vi.fn(),
  }))));
  const chip = (name: string) => [...document.querySelectorAll('button')].find(b => b.textContent?.startsWith(`${name} ·`)) as HTMLButtonElement;
  await act(async () => chip('Massage').click());
  expect(timeButton('15:00')?.getAttribute('aria-pressed')).toBe('true');
  await act(async () => chip('Facial').click());
  expect(document.body.textContent).toContain("That time isn't open. Showing the next open time.");
  expect(timeButton('16:30')?.getAttribute('aria-pressed')).toBe('true');
  await act(async () => chip('Massage').click());
  // Back on Massage the tapped 15:00 is still the wanted time.
  expect(timeButton('15:00')?.getAttribute('aria-pressed')).toBe('true');
  await act(async () => (document.querySelector('form') as HTMLFormElement).requestSubmit());
  expect(mocks.create).toHaveBeenLastCalledWith(expect.objectContaining({ serviceId: service._id, start: slotAt('15:00').start }));
});


it('discards the unsaved arrival flight when staff switches a transfer to an airport drop-off', async () => {
  const transfer = { ...service, name: 'Airport Transfer', slug: 'airport-transfer' };
  mockIntake = { revision: 'transfer-v1', fields: appointmentQuestionCatalog('airport-transfer').filter(field => ['party', 'pickup', 'drop', 'airport', 'flight'].includes(field.key)) };
  mocks.query.mockImplementation((name: string) => name.endsWith(':listServices') ? [transfer] : name.endsWith(':listStaff') ? [staff] : name.endsWith(':findOpenSlots') ? [slotAt('15:00')] : { warnings: [], needsReason: false, problem: null });
  await act(async () => root.render(createElement(IntlProvider, intl, createElement(NewAppointmentDialog, {
    draft: { date: '2026-11-01' }, services: [transfer], staff: [staff], onClose: vi.fn(), onCreated: vi.fn(),
  }))));
  const setAnswer = (key: string, value: string) => act(async () => {
    const control = document.getElementById(`na-intake-${key}`)!;
    const prototype = HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(control, value);
    control.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await setAnswer('party', '2');
  await setAnswer('pickup', 'Villa reception');
  await setAnswer('drop', 'Samui airport');
  await chooseOption(document.getElementById('na-intake-airport')!, 'Yes');
  await setAnswer('flight', 'PG123');
  await chooseOption(document.getElementById('na-intake-airport')!, 'No');
  expect(document.getElementById('na-intake-flight')).toBeNull();
  await act(async () => document.querySelector('form')!.requestSubmit());
  expect(mocks.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    intakeRevision: 'transfer-v1', intakeAnswers: { party: 2, pickup: 'Villa reception', drop: 'Samui airport', airport: false },
  }));
});


it('offers a private callback for allergy concerns alongside chef menu preferences', async () => {
  const chef = { ...service, name: 'Private chef dinner', slug: 'private-chef-dinner' };
  mockIntake = { revision: 'chef-v2', fields: appointmentQuestionCatalog(chef.slug) };
  mocks.query.mockImplementation((name: string) => name.endsWith(':listServices') ? [chef] : name.endsWith(':listStaff') ? [staff] : name.endsWith(':findOpenSlots') ? [slotAt('15:00')] : { warnings: [], needsReason: false, problem: null });
  await act(async () => root.render(createElement(IntlProvider, intl, createElement(NewAppointmentDialog, {
    draft: { date: '2026-11-01' }, services: [chef], staff: [staff], onClose: vi.fn(), onCreated: vi.fn(),
  }))));
  expect(document.getElementById('na-intake-menu')).not.toBeNull();
  expect(document.getElementById('na-intake-callback')).not.toBeNull();
  expect(document.body.textContent).toContain('Offer a private callback for allergy or health concerns.');
});

const hotStones = { _id: 'addon1', name: 'Hot stones', durationMin: 15, price: 40000, currency: 'THB', categories: ['Wellness'], serviceIds: [], status: 'active' };
const addOnBox = () => [...document.querySelectorAll('label')].find(l => l.textContent === 'Hot stones · +15 min · ฿400')?.querySelector('input');

it('ticks an add-on: open times, the footer and the booking count its minutes and price', async () => {
  mocks.addOns = [hotStones];
  withSlots('15:00');
  await act(async () => root.render(createElement(IntlProvider, intl, createElement(NewAppointmentDialog, { draft: { date: '2026-11-01' }, services: [service], staff: [staff], onClose: vi.fn(), onCreated: vi.fn() }))));
  expect(mocks.query.mock.calls.find(([name]) => name.endsWith(':findOpenSlots'))?.[1]).not.toHaveProperty('addOnIds');
  await act(async () => addOnBox()!.click());
  expect(mocks.query.mock.calls.filter(([name]) => name.endsWith(':findOpenSlots')).at(-1)?.[1]).toMatchObject({ addOnIds: ['addon1'] });
  expect(document.querySelector('[aria-live=polite]')?.textContent).toBe('Massage 60 + Hot stones · 75 min · ฿1,600');
  await act(async () => (document.querySelector('form') as HTMLFormElement).requestSubmit());
  expect(mocks.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ addOnIds: ['addon1'], expectedAddOns: { minutes: 15, price: 40000 }, expectedPrice: 120000 }));
});

it("shows the chosen therapist's day on the Day rail and offers ways out of an add-on clash", async () => {
  mocks.addOns = [hotStones];
  const rail = (addOnsDurationMin: number) => ({
    working: true, workStartMin: 600, workEndMin: 1020, busyBlocks: [{ startMin: 870, endMin: 960, label: 'Booked' }],
    startTimes: [{ startMin: 840, available: true }, { startMin: 855, available: addOnsDurationMin === 0 }], serviceDurationMin: 60, addOnsDurationMin, turnaroundMin: 15,
  });
  mocks.query.mockImplementation((name: string, args: { addOnIds?: string[]; start?: number }) => {
    const withAddOns = Boolean(args.addOnIds?.length);
    if (name.endsWith(':listServices')) return [service];
    if (name.endsWith(':listStaff')) return [staff];
    if (name.endsWith(':openTimesRail')) return rail(withAddOns ? 15 : 0);
    if (name.endsWith(':findOpenSlots')) return (withAddOns ? ['14:00'] : ['14:00', '14:15']).map(slotAt);
    if (name.endsWith(':previewAppointmentTime') && args.start === slotAt('14:15').start && withAddOns) {
      return { warnings: [], needsReason: false, problem: 'Mali isn’t free for the extra 15 minutes.', fix: { extraMin: 15, nearestStart: slotAt('14:00').start, otherStaff: { _id: 'staff2', name: 'Nok' } } };
    }
    return { warnings: [], needsReason: false, problem: null };
  });
  await act(async () => root.render(createElement(IntlProvider, intl, createElement(NewAppointmentDialog, { draft: { date: '2026-11-01', staffId: staff._id }, services: [service], staff: [staff], onClose: vi.fn(), onCreated: vi.fn() }))));
  expect(document.body.textContent).toContain('Open times · Mali');
  expect(document.body.textContent).toContain('Works 10:00–17:00');
  await act(async () => addOnBox()!.click());
  const railTime = (label: string) => document.querySelector<HTMLButtonElement>(`[role=radio][aria-label^="${label},"]`)!;
  expect(railTime('14:00').getAttribute('aria-checked')).toBe('true');
  expect(railTime('14:15').getAttribute('aria-label')).toBe('14:15, doesn’t fit');
  await act(async () => railTime('14:15').click());
  expect(document.querySelector('[role=status]:not([aria-label])')?.textContent).toBe('Mali isn’t free for the extra 15 minutes.');
  expect(timeButton('Nearest time: 14:00')).toBeDefined();
  expect(timeButton('Nok at 14:15')).toBeDefined();
  expect(timeButton('Book appointment')?.disabled).toBe(true);
  await act(async () => timeButton('Keep 14:15 without add-ons')!.click());
  expect(addOnBox()!.checked).toBe(false);
  expect(railTime('14:15').getAttribute('aria-checked')).toBe('true');
  await act(async () => (document.querySelector('form') as HTMLFormElement).requestSubmit());
  expect(mocks.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ start: slotAt('14:15').start, staffId: staff._id }));
  expect(mocks.create.mock.calls[0][0]).not.toHaveProperty('addOnIds');
});

const nok = { ...staff, _id: 'staff2', name: 'Nok' } as Doc<'staff'>;
const pair = { ...service, staffIds: [staff._id, nok._id] } as Doc<'services'>;
const aroma = { ...hotStones, _id: 'addon2', name: 'Aroma oil upgrade', durationMin: 0, price: 20000 };
const box = (label: string) => [...document.querySelectorAll('label')].find(l => l.textContent?.startsWith(label))?.querySelector('input');
const railTime = (label: string) => document.querySelector<HTMLButtonElement>(`[role=radio][aria-label^="${label},"]`)!;
/** Mali's day: 14:00 fits; 14:15 fits only without timed add-ons (`times` lists the open ones). */
function railDay(open: { times?: string[]; rail?: 'loading' } = {}) {
  mocks.query.mockImplementation((name: string, args: { addOnIds?: string[]; start?: number; staffId?: string }) => {
    // Nok is free all afternoon.
    const timed = Boolean(args.addOnIds?.includes('addon1')) && args.staffId !== nok._id;
    if (name.endsWith(':listServices')) return [pair];
    if (name.endsWith(':listStaff')) return [staff, nok];
    if (name.endsWith(':openTimesRail')) {
      if (open.rail === 'loading') return undefined;
      const times = open.times ?? ['14:00', '14:15'];
      return {
        working: true, workStartMin: 600, workEndMin: 1020, busyBlocks: [{ startMin: 870, endMin: 960, label: 'Booked' }], serviceDurationMin: 60, addOnsDurationMin: timed ? 15 : 0, turnaroundMin: 15,
        startTimes: times.map((time) => ({ startMin: Number(time.slice(0, 2)) * 60 + Number(time.slice(3)), available: !timed || time === '14:00' })),
      };
    }
    if (name.endsWith(':findOpenSlots')) return (open.times ?? ['14:00', '14:15']).filter((time) => !timed || time === '14:00').map(slotAt);
    if (name.endsWith(':previewAppointmentTime') && args.start === slotAt('14:15').start && timed) {
      return { warnings: [], needsReason: false, problem: 'Mali isn’t free for the extra 15 minutes.', fix: { extraMin: 15, nearestStart: slotAt('14:00').start, otherStaff: { _id: nok._id, name: 'Nok' } } };
    }
    if (name.endsWith(':previewAppointmentTime') && args.start === slotAt('14:00').start && !(open.times ?? ['14:00']).includes('14:00')) {
      return { warnings: [], needsReason: false, problem: 'The staff member is not available for the full service and turnaround.', fix: { extraMin: null, nearestStart: slotAt('14:15').start, otherStaff: null } };
    }
    return { warnings: [], needsReason: false, problem: null };
  });
}
const renderDialog = (draft: Parameters<typeof NewAppointmentDialog>[0]['draft']) =>
  act(async () => root.render(createElement(IntlProvider, intl, createElement(NewAppointmentDialog, { draft, services: [pair], staff: [staff, nok], onClose: vi.fn(), onCreated: vi.fn() }))));

it('recovers from an add-on clash with the nearest time or another therapist at the same time', async () => {
  mocks.addOns = [hotStones];
  railDay();
  await renderDialog({ date: '2026-11-01', staffId: staff._id });
  await act(async () => box('Hot stones')!.click());
  await act(async () => railTime('14:15').click());
  await act(async () => timeButton('Nearest time: 14:00')!.click());
  expect(railTime('14:00').getAttribute('aria-checked')).toBe('true');
  expect(document.querySelector('[role=status]:not([aria-label])')?.textContent).toBe('');
  await act(async () => railTime('14:15').click());
  await act(async () => timeButton('Nok at 14:15')!.click());
  expect(chosenStaff()).toBe('Nok');
  await act(async () => (document.querySelector('form') as HTMLFormElement).requestSubmit());
  expect(mocks.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ staffId: nok._id, start: slotAt('14:15').start, addOnIds: ['addon1'] }));
});

it('says a chosen time is no longer open when someone else takes it, not that it was struck', async () => {
  railDay();
  await renderDialog({ date: '2026-11-01', staffId: staff._id });
  await act(async () => railTime('14:00').click());
  railDay({ times: ['14:15'] });
  await renderDialog({ date: '2026-11-01', staffId: staff._id });
  expect(document.querySelector('[role=status]:not([aria-label])')?.textContent).toBe('14:00 is no longer open. Pick another time.');
  expect(timeButton('Nearest time: 14:15')).toBeDefined();
});

it('keeps an add-on with no extra minutes when keeping the time without the extra minutes', async () => {
  mocks.addOns = [aroma, hotStones];
  railDay();
  await renderDialog({ date: '2026-11-01', staffId: staff._id });
  await act(async () => box('Aroma oil upgrade')!.click());
  await act(async () => box('Hot stones')!.click());
  await act(async () => railTime('14:15').click());
  await act(async () => timeButton('Keep 14:15 without the extra 15 min')!.click());
  expect(box('Hot stones')!.checked).toBe(false);
  expect(box('Aroma oil upgrade')!.checked).toBe(true);
  await act(async () => (document.querySelector('form') as HTMLFormElement).requestSubmit());
  expect(mocks.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ start: slotAt('14:15').start, addOnIds: ['addon2'], expectedAddOns: { minutes: 0, price: 20000 } }));
});

it('books again with the add-ons booked last time that are still offered', async () => {
  mocks.addOns = [aroma];
  railDay();
  const rebook = { _id: 'appt1', serviceId: pair._id, serviceDurationMin: 60, start: now - 86400000, end: now - 86400000 + 3600000, guestName: 'Lena', guestPhone: '', confirmationCode: 'SVC-1',
    addOns: [{ addOnId: 'addon2', name: 'Aroma oil upgrade', minutes: 0, price: 20000 }, { addOnId: 'addon1', name: 'Hot stones', minutes: 15, price: 40000 }] } as unknown as Doc<'appointments'>;
  await renderDialog({ date: '2026-11-01', rebook });
  expect(box('Aroma oil upgrade')!.checked).toBe(true);
  expect(box('Hot stones')).toBeUndefined();
});

it('waits for the Day rail instead of flashing plain time chips', async () => {
  railDay({ rail: 'loading' });
  await renderDialog({ date: '2026-11-01', staffId: staff._id });
  expect(document.querySelector('[role=status][aria-label="Finding open times"]')).not.toBeNull();
  expect(timeButton('14:00')).toBeUndefined();
});

it("booking again for a guest whose language was only noticed: nobody chose one yet, and picking English counts", async () => {
  mocks.query.mockImplementation((name: string) => name.endsWith(':listServices') ? [service] : name.endsWith(':listStaff') ? [staff] : name.endsWith(':findOpenSlots') ? [slotAt('15:00')]
    : name.endsWith(':savedMessageLanguage') ? null : { warnings: [], needsReason: false, problem: null });
  const rebook = { _id: 'old1', serviceId: service._id, staffId: staff._id, guestName: 'Lena', guestPhone: '+66810000001', noticedLocale: 'de' } as Doc<'appointments'>;
  await act(async () => root.render(createElement(IntlProvider, intl, createElement(NewAppointmentDialog, { draft: { date: '2026-11-01', rebook }, services: [service], staff: [staff], onClose: vi.fn(), onCreated: vi.fn() }))));
  expect(document.getElementById('na-language')?.textContent).toBe('Not chosen (guest used Deutsch)');
  await chooseOption(document.getElementById('na-language')!, 'English');
  await act(async () => (document.querySelector('form') as HTMLFormElement).requestSubmit());
  expect(mocks.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ rebookedFromId: rebook._id, guestLocale: 'en' }));
});

const pastShift = { warnings: [], needsReason: false, problem: 'Mali’s shift ends at 00:00.', shiftDay: '2026-11-02' };
const withShiftEnd = (open = ['14:00']) => mocks.query.mockImplementation((name: string, args: { start?: number }) => name.endsWith(':listServices') ? [service] : name.endsWith(':listStaff') ? [staff]
  : name.endsWith(':findOpenSlots') ? open.map(slotAt) : name.endsWith(':findNextOpenSlot') ? undefined : name.endsWith(':previewAppointmentTime') && args.start === slotAt('23:30').start ? pastShift : { warnings: [], needsReason: false, problem: null });
const hoursLink = () => [...document.querySelectorAll('a')].find(a => a.textContent === 'Mali’s hours that day (new tab)');
const fromCalendar = () => act(async () => root.render(createElement(IntlProvider, intl, createElement(NewAppointmentDialog, { draft: { date: '2026-11-01', start: slotAt('23:30').start, staffId: staff._id }, services: [service], staff: [staff], onClose: vi.fn(), onCreated: vi.fn() }))));

it("says before saving that a time picked on the calendar runs past the shift, with a link to that day's hours", async () => {
  withShiftEnd();
  await fromCalendar();
  expect(document.body.textContent).toContain('Mali’s shift ends at 00:00. No open times after that. Showing the first open time.');
  expect(hoursLink()?.getAttribute('href')).toBe('/admin/staff/roster?date=2026-11-02&staff=staff1');
  expect(hoursLink()?.getAttribute('target')).toBe('_blank');
});

it("says it too when nothing else is open that day", async () => {
  withShiftEnd([]);
  await fromCalendar();
  expect([...document.querySelectorAll('[role=status]')].map(el => el.textContent)).toContain('Mali’s shift ends at 00:00.');
  expect(hoursLink()).toBeDefined();
});

it("says the same for a typed time", async () => {
  withShiftEnd();
  await act(async () => root.render(createElement(IntlProvider, intl, createElement(NewAppointmentDialog, { draft: { date: '2026-11-01', staffId: staff._id }, services: [service], staff: [staff], onClose: vi.fn(), onCreated: vi.fn() }))));
  expect(hoursLink()).toBeUndefined();
  await act(async () => timeButton('Other time…')!.click());
  await setTime('23:30');
  expect(document.body.textContent).toContain('Mali’s shift ends at 00:00. No open times after that.');
  expect(hoursLink()).toBeDefined();
});
