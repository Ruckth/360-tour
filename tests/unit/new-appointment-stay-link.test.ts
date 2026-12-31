// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { getFunctionName } from 'convex/server';
import type { Doc } from 'convex/_generated/dataModel';
import { IntlProvider } from 'use-intl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import messages from '../../messages/en.json';
import commerce from '../../messages/commerce/en.json';
import { NewAppointmentDialog } from '@/components/admin/NewAppointmentDialog';

/*
 * Linking a spa appointment to a hotel stay from New appointment: the stay sent with the booking
 * must belong to the guest named on it, and a typed name is never replaced by a manual stay pick.
 */
const mocks = vi.hoisted(() => ({ create: vi.fn(), query: vi.fn() }));
// The leave question has its own tests (leave-questions.test.ts); nothing here closes with typed work.
vi.mock("@/hooks/use-unsaved-guard", () => ({ useUnsavedGuard: () => ({ confirmDiscard: async () => true }) }));
vi.mock('convex/react', () => ({
  useMutation: () => mocks.create,
  useQuery: (ref: Parameters<typeof getFunctionName>[0], args: unknown) => (args === 'skip' ? undefined : getFunctionName(ref).endsWith(':listAddOns') ? [] : mocks.query(getFunctionName(ref), args)),
}));
const now = Date.parse('2026-11-01T12:00:00+07:00');
const staff = { _id: 'staff1', name: 'Mali', status: 'active', color: '#abc' } as Doc<'staff'>;
const service = { _id: 'service1', name: 'Massage', category: 'Wellness', description: '', slug: 'massage', status: 'active', durationMin: 60, bufferMin: 15, price: 120000, currency: 'THB', staffIds: [staff._id] } as Doc<'services'>;
const intl = { locale: 'en', messages: { ...messages, ...commerce }, timeZone: 'Asia/Bangkok' } as unknown as ComponentProps<typeof IntlProvider>;
const stay = (id: string, guestName: string, checkIn: string, checkOut: string, confirmationCode?: string) =>
  ({ _id: id, guestName, villaName: 'Pool Villa', checkIn, checkOut, status: 'confirmed', confirmationCode });
const lena = stay('bkg-lena', 'Lena Fischer', '2026-10-30', '2026-11-03', 'CONF-LENA');
const anna = stay('bkg-anna', 'Anna Schmidt', '2026-10-29', '2026-11-02', 'CONF-ANNA');
let stays: ReturnType<typeof stay>[] = [];
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(now);
  stays = [lena, anna];
  mocks.create.mockReset().mockResolvedValue({ appointmentId: 'created1' });
  mocks.query.mockReset().mockImplementation((name: string, args: { query?: string }) => {
    if (name.endsWith(':bookingFields')) return null;
    if (name.endsWith(':guestsToBook')) return { stays: [], before: [], more: false };
    if (name.endsWith(':guestContact')) return { phone: '', email: '' };
    if (name.endsWith(':listServices')) return [service];
    if (name.endsWith(':listStaff')) return [staff];
    if (name.endsWith(':findOpenSlots')) return [{ start: Date.parse('2026-11-01T15:00:00+07:00'), staffIds: [staff._id], autoStaffId: staff._id }];
    if (name.endsWith(':searchAttachableStays')) return { limited: false, stays: stays.filter((s) => s.guestName.toLowerCase().includes(args.query!.toLowerCase())) };
    return { warnings: [], needsReason: false, problem: null };
  });
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ''; vi.unstubAllGlobals(); vi.useRealTimers(); });

const render = () => act(async () => root.render(createElement(IntlProvider, intl, createElement(NewAppointmentDialog, {
  draft: { date: '2026-11-01', staffId: staff._id }, services: [service], staff: [staff], onClose: vi.fn(), onCreated: vi.fn(),
}))));
const input = (id: string) => document.getElementById(id) as HTMLInputElement;
/** Types like a person: React sees an input event with the new value. */
async function type(el: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  // The staying-guest suggestions wait for a short pause in typing.
  await act(async () => new Promise((resolve) => setTimeout(resolve, 300)));
}
const suggestions = () => [...document.querySelectorAll<HTMLButtonElement>('[aria-label="Staying guests"] button')];
const button = (text: string | RegExp) => [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => typeof text === 'string' ? b.textContent?.trim() === text : text.test(b.textContent ?? ''));
const submit = () => act(async () => document.querySelector('form')!.requestSubmit());
const sent = () => mocks.create.mock.calls.at(-1)![0] as { guestName: string; guestPhone: string; bookingId?: string };

it('unlinks a suggested stay when the guest name is then changed to someone else', async () => {
  await render();
  await type(input('na-name'), 'Lena');
  await act(async () => suggestions()[0].click());
  expect(input('na-name').value).toBe('Lena Fischer');
  await type(input('na-name'), 'Maya Lin');
  expect(document.body.textContent).toContain('Stay unlinked');
  expect(document.body.textContent).not.toContain('Attached hotel stay');
  await submit();
  expect(sent()).toMatchObject({ guestName: 'Maya Lin' });
  expect(sent().bookingId).toBeUndefined();
});

it('keeps a suggested stay while the name still matches it', async () => {
  await render();
  await type(input('na-name'), 'Lena');
  await act(async () => suggestions()[0].click());
  await type(input('na-phone'), '+49 151 0000');
  await submit();
  expect(sent()).toMatchObject({ guestName: 'Lena Fischer', guestPhone: '+49 151 0000', bookingId: 'bkg-lena' });
});

it('tells same-name stays apart by their dates and code, and links the one tapped', async () => {
  // A turnover day: the outgoing and the arriving guest share a name and a villa.
  stays = [stay('bkg-out', 'Lena Fischer', '2026-10-28', '2026-11-01', 'CONF-OUT'), stay('bkg-in', 'Lena Fischer', '2026-11-01', '2026-11-04', 'CONF-IN')];
  await render();
  await type(input('na-name'), 'Lena');
  const labels = suggestions().map((b) => b.textContent);
  expect(labels).toHaveLength(2);
  expect(new Set(labels).size).toBe(2);
  expect(labels[1]).toMatch(/1 Nov.*4 Nov.*CONF-IN/);
  await act(async () => suggestions()[1].click());
  await submit();
  expect(sent()).toMatchObject({ guestName: 'Lena Fischer', bookingId: 'bkg-in' });
});

it('offers no one-tap link when two stays would still look the same, and points to the stay picker', async () => {
  stays = [stay('bkg-1', 'Lena Fischer', '2026-11-01', '2026-11-04'), stay('bkg-2', 'Lena Fischer', '2026-11-01', '2026-11-04')];
  await render();
  await type(input('na-name'), 'Lena');
  expect(suggestions()).toHaveLength(0);
  expect(document.body.textContent).toContain('Several stays match');
  await submit();
  expect(sent().bookingId).toBeUndefined();
});

it('a manual stay pick keeps the typed name and phone (a companion booking)', async () => {
  await render();
  await type(input('na-name'), 'Ann');
  await type(input('na-phone'), '+66 81 000 0000');
  await act(async () => (document.querySelector('details summary') as HTMLElement).click());
  await type(input('na-stay'), 'Anna');
  await act(async () => button(/^Anna Schmidt · Pool Villa/)!.click());
  expect(input('na-name').value).toBe('Ann');
  await submit();
  expect(sent()).toMatchObject({ guestName: 'Ann', guestPhone: '+66 81 000 0000', bookingId: 'bkg-anna' });
});

it('a manual stay pick fills an empty guest name', async () => {
  await render();
  await act(async () => (document.querySelector('details summary') as HTMLElement).click());
  await type(input('na-stay'), 'Anna');
  await act(async () => button(/^Anna Schmidt · Pool Villa/)!.click());
  expect(input('na-name').value).toBe('Anna Schmidt');
  await submit();
  expect(sent()).toMatchObject({ guestName: 'Anna Schmidt', bookingId: 'bkg-anna' });
});
