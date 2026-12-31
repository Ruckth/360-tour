// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getFunctionName, type FunctionReference } from 'convex/server';
import type { Doc, Id } from 'convex/_generated/dataModel';
import { resortDateTime } from 'convex/shared/time';
import { ConfirmProvider } from '@/components/admin/ConfirmDialog';
import { RescheduleDialog } from '@/components/admin/RescheduleDialog';
import { TurnaroundDialog } from '@/components/admin/TurnaroundDialog';

const state = vi.hoisted(() => ({ queries: {} as Record<string, (args: unknown) => unknown>, mutation: vi.fn() }));
vi.mock('@/platform/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('convex/react', () => ({
  useMutation: () => state.mutation,
  useQuery: (ref: FunctionReference<'query'>, args: unknown) => args === 'skip' ? undefined : state.queries[getFunctionName(ref).split(':').pop()!]?.(args),
}));

const HOUR = 3_600_000;
const start = Date.now() + 48 * HOUR - ((Date.now() + 48 * HOUR) % (15 * 60_000));
const appointment = {
  _id: 'a1' as Id<'appointments'>, _creationTime: 0, serviceId: 's1' as Id<'services'>, staffId: 'mali' as Id<'staff'>, start, end: start + HOUR, blockedUntil: start + HOUR + 15 * 60_000,
  status: 'booked', guestName: 'Ann', guestPhone: '+66', price: 100000, currency: 'THB', paymentStatus: 'unpaid', revision: 0,
} as unknown as Doc<'appointments'>;
let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  state.queries = {}; state.mutation.mockReset();
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});
const button = (label: string) => [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === label)!;
const render = (node: ReturnType<typeof createElement>) => act(async () => root.render(createElement(ConfirmProvider, null, node)));
const type = (selector: string, value: string) => act(async () => {
  const input = document.querySelector<HTMLInputElement>(selector)!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});

it('F11: a longer turnaround names its first blocker and the maximum that fits before any write', async () => {
  const previewArgs: unknown[] = [];
  state.queries.previewAppointmentTurnaround = (args) => { previewArgs.push(args); return { problem: null, blocker: { kind: 'appointment', start: start + HOUR + 15 * 60_000 }, maxMin: 15 }; };
  await render(createElement(TurnaroundDialog, { appointment, initialMin: 30, onClose: vi.fn() }));
  expect(previewArgs).toContainEqual({ appointmentId: 'a1', turnaroundMin: 30 });
  const alert = document.querySelector('[role="alert"]')!.textContent!;
  expect(alert).toContain('by another appointment');
  expect(alert).toContain('No longer turnaround fits');
  expect(button('Save turnaround').disabled).toBe(true);
  expect(state.mutation).not.toHaveBeenCalled();
});

it('F11: a turnaround that fits stays saveable through the existing write-time check', async () => {
  state.queries.previewAppointmentTurnaround = () => ({ problem: null, blocker: null, maxMin: null });
  await render(createElement(TurnaroundDialog, { appointment, initialMin: 30, onClose: vi.fn() }));
  expect(button('Save turnaround').disabled).toBe(false);
});

it('F10: the staff picker shows open-time counts for the selected day, including zero', async () => {
  const slot = (offset: number, staffIds: string[]) => ({ start: start + offset * 15 * 60_000, staffIds });
  state.queries.rescheduleOptions = () => ({ staff: [{ _id: 'mali', name: 'Mali' }, { _id: 'nok', name: 'Nok' }, { _id: 'pim', name: 'Pim' }], slots: [slot(0, ['mali', 'nok']), slot(1, ['nok']), slot(2, ['nok'])] });
  state.queries.previewAppointmentTime = () => ({ warnings: [], needsReason: false, problem: null });
  await render(createElement(RescheduleDialog, { appointment, serviceName: 'Massage', staffById: new Map(), onClose: vi.fn() }));
  const labels = [...document.querySelectorAll('#rs-staff [role="radio"]')].map(option => option.getAttribute('aria-label'));
  expect(labels).toEqual(['Mali, 1 open', 'Nok, 3 open', 'Pim, 0 open']);
});

it('213: says when the shift ends and links to that day’s hours, before the move is saved', async () => {
  state.queries.rescheduleOptions = () => ({ staff: [{ _id: 'mali', name: 'Mali' }], slots: [] });
  state.queries.previewAppointmentTime = () => ({ warnings: [], needsReason: false, problem: 'Mali’s shift ends at 00:00.', shiftDay: '2026-12-31' });
  await render(createElement(RescheduleDialog, { appointment, serviceName: 'Massage', staffById: new Map(), initial: { staffId: 'mali' as Id<'staff'>, start: start + 15 * 60_000 }, onClose: vi.fn() }));
  expect(document.body.textContent).toContain('Mali’s shift ends at 00:00.');
  const link = [...document.querySelectorAll('a')].find((a) => a.textContent === 'Mali’s hours that day (new tab)')!;
  expect(link.getAttribute('href')).toBe('/admin/staff/roster?date=2026-12-31&staff=mali');
  expect(button('Confirm reschedule').disabled).toBe(true);
});

it('F13: on an overridden date the disabled weekly option links to that person and weekday in Roster', async () => {
  state.queries.previewBreakChange = () => ({ problem: null, conflicts: [], affectedDates: [], keptDates: [], previewThrough: null });
  const plan = { shifts: [{ start: '09:00', end: '18:00' }], breaks: [{ start: '12:00', end: '13:00', label: 'Lunch' }] };
  const block = { kind: 'break', staffId: 'mali', start, end: start + HOUR, label: 'Lunch', date: '2026-12-01', original: plan.breaks[0], plan, override: true };
  const { BreakEditDialog } = await import('@/components/admin/BreakEditDialog');
  await render(createElement(BreakEditDialog, { block: block as never, staffName: 'Mali', onClose: vi.fn() }));
  expect(document.querySelector<HTMLInputElement>('input[name="break-scope"]:disabled')).toBeTruthy();
  const link = document.querySelector<HTMLAnchorElement>('a[href="/admin/staff/roster?date=2026-12-01&staff=mali"]')!;
  expect(link.textContent).toBe("Open Mali's Tuesday in Roster");
});

const rowNames = () => [...document.querySelectorAll('tbody th')].map((cell) => cell.textContent);

it('13: rescheduling draws no table until something differs, then only what differs', async () => {
  state.queries.rescheduleOptions = () => ({ staff: [{ _id: 'mali', name: 'Mali' }], slots: [] });
  state.queries.previewAppointmentTime = () => ({ warnings: [], needsReason: false, problem: null });
  await render(createElement(RescheduleDialog, { appointment, serviceName: 'Massage', staffById: new Map(), onClose: vi.fn() }));
  expect(document.querySelector('table')).toBeNull();
  expect(document.body.textContent).not.toContain('No change');
  await act(async () => root.unmount());
  root = createRoot(document.body.appendChild(document.createElement('div')));
  // Fifteen minutes later on the same day: the day and the person stay, so they aren't listed.
  await render(createElement(RescheduleDialog, { appointment, serviceName: 'Massage', staffById: new Map(), initial: { staffId: 'mali' as Id<'staff'>, start: start + 15 * 60_000 }, onClose: vi.fn() }));
  expect(rowNames()).toEqual(['Service time', 'Occupied until']);
});

it('13: a figure the save records stays in sight even when it does not move', async () => {
  const { ChangeConfirmDialog } = await import('@/components/admin/ChangeConfirmDialog');
  await render(createElement(ChangeConfirmDialog, {
    title: 'Record', confirmLabel: 'Save', onConfirm: async () => {}, onClose: vi.fn(),
    rows: [{ label: 'Amount', before: '฿500', after: '฿500', keep: true }, { label: 'Name', before: 'a', after: 'a' }],
  }));
  expect(rowNames()).toEqual(['Amount']);
});

const later = (minutes: number, extra: Record<string, unknown> = {}) => ({ ...appointment, _id: `n${minutes}`, guestName: 'Bee', start: appointment.blockedUntil + minutes * 60_000, end: appointment.blockedUntil + (minutes + 60) * 60_000, blockedUntil: appointment.blockedUntil + (minutes + 60) * 60_000, ...extra }) as unknown as Doc<'appointments'>;
const segment = (name: string) => document.querySelector<HTMLElement>(`[data-segment="${name}"]`);

it('16: the turnaround window draws service, turnaround and the same therapist’s next booking', async () => {
  state.queries.previewAppointmentTurnaround = () => ({ problem: null, blocker: null, maxMin: null });
  const others = [appointment, later(30), later(5, { staffId: 'nok', _id: 'other-person' }), later(0, { status: 'cancelled', _id: 'gone' })];
  await render(createElement(TurnaroundDialog, { appointment, appointments: others, onClose: vi.fn() }));
  const width = () => parseFloat(segment('turnaround')!.style.width);
  const short = width();
  expect(segment('service')).not.toBeNull();
  expect(segment('next')).not.toBeNull();
  expect(segment('overlap')).toBeNull();
  expect(document.body.textContent).toContain('Next: Bee at');
  await type('#ta-minutes', '30');
  expect(width()).toBeGreaterThan(short);
  expect(document.querySelector('table')).not.toBeNull();
});

it('16: names the day of a next booking that is not on the same day, and speaks only for this day when there is none', async () => {
  state.queries.previewAppointmentTurnaround = () => ({ problem: null, blocker: null, maxMin: null });
  // Ten at night at the resort, whatever the clock says now.
  const late = resortDateTime('2027-01-10', '22:00'), one = { ...appointment, start: late, end: late + HOUR, blockedUntil: late + HOUR };
  const morning = resortDateTime('2027-01-11', '09:00'), next = { ...one, _id: 'n1' as Id<'appointments'>, guestName: 'Bee', start: morning, end: morning + HOUR, blockedUntil: morning + HOUR };
  const words = async (appointments: Doc<'appointments'>[]) => {
    await render(createElement(TurnaroundDialog, { key: appointments.length, appointment: one, appointments, onClose: vi.fn() }));
    return document.body.textContent;
  };
  expect(await words([one, next])).toContain('Next: Bee at 09:00 the next day');
  expect(await words([one])).toContain('Nothing booked after it that day');
});

it('16: says in words where the turnaround runs into the next booking', async () => {
  state.queries.previewAppointmentTurnaround = () => ({ problem: null, blocker: { kind: 'appointment', start: appointment.blockedUntil + 10 * 60_000 }, maxMin: 25 });
  await render(createElement(TurnaroundDialog, { appointment, appointments: [appointment, later(10)], initialMin: 40, onClose: vi.fn() }));
  expect(segment('overlap')).not.toBeNull();
  const alert = document.querySelector('[role="alert"]')!.textContent!;
  expect(alert).toContain('Runs 15 min into Bee’s booking at');
  expect(alert).toContain('Up to 25 min fits.');
  expect(button('Save turnaround').disabled).toBe(true);
});
