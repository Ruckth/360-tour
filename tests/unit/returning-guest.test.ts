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

/* A guest who comes back is picked from the saved ones, not typed again (New appointment; New booking is in returning-guest-stay.test.ts). */
const mocks = vi.hoisted(() => ({ create: vi.fn(), query: vi.fn() }));
const guard = vi.hoisted(() => ({ confirmDiscard: async () => true }));
vi.mock('@/hooks/use-unsaved-guard', () => ({ useUnsavedGuard: () => guard }));
vi.mock('convex/react', () => ({
  useMutation: () => mocks.create,
  useQuery: (ref: Parameters<typeof getFunctionName>[0], args: unknown) => (args === 'skip' ? undefined : mocks.query(getFunctionName(ref).split(':').pop(), args)),
}));
const staff = { _id: 'staff1', name: 'Mali', status: 'active', color: '#abc' } as Doc<'staff'>;
const service = { _id: 'service1', name: 'Massage', category: 'Wellness', description: '', slug: 'massage', status: 'active', durationMin: 60, bufferMin: 15, price: 120000, currency: 'THB', staffIds: [staff._id] } as Doc<'services'>;
const intl = { locale: 'en', messages: { ...messages, ...commerce }, timeZone: 'Asia/Bangkok' } as unknown as ComponentProps<typeof IntlProvider>;
const maya = { customerId: 'maya', name: 'Maya Sample', contact: { kind: 'phone', last4: '4821' }, last: null, sessions: [] };
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.parse('2026-11-01T12:00:00+07:00'));
  mocks.create.mockReset().mockResolvedValue({ appointmentId: 'created1' });
  mocks.query.mockReset().mockImplementation((name: string, args: { query?: string }) => {
    if (name === 'guestsToBook') return { stays: [], before: 'maya sample'.startsWith(args.query!.toLowerCase()) || args.query!.includes('4821') ? [maya] : [], more: false };
    if (name === 'guestContact') return { phone: '+66810004821', email: 'maya@example.com', language: 'de' };
    if (name === 'searchAttachableStays') return { limited: false, stays: [] };
    if (name === 'listServices') return [service];
    if (name === 'listStaff') return [staff];
    if (name === 'listAddOns') return [];
    if (name === 'findOpenSlots') return [{ start: Date.parse('2026-11-01T15:00:00+07:00'), staffIds: [staff._id], autoStaffId: staff._id }];
    if (name === 'bookingFields' || name === 'savedMessageLanguage') return null;
    return name === 'previewAppointmentTime' ? { warnings: [], needsReason: false, problem: null } : undefined;
  });
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ''; vi.unstubAllGlobals(); vi.useRealTimers(); });

const render = () => act(async () => root.render(createElement(IntlProvider, intl, createElement(NewAppointmentDialog, {
  draft: { date: '2026-11-01', staffId: staff._id }, services: [service], staff: [staff], onClose: vi.fn(), onCreated: vi.fn(),
}))));
const input = (id: string) => document.getElementById(id) as HTMLInputElement;
async function type(id: string, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(id), value);
    input(id).dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => new Promise((resolve) => setTimeout(resolve, 300)));
}
const saved = () => [...document.querySelectorAll<HTMLButtonElement>('[aria-label="Saved guests"] button')];
const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === text)!;
const click = (el: HTMLElement) => act(async () => el.click());
const submit = () => act(async () => document.querySelector('form')!.requestSubmit());
const sent = () => mocks.create.mock.calls.at(-1)![0] as Record<string, unknown>;

it('103: two letters find a saved guest; picking fills name, phone, email and language and links the profile', async () => {
  await render();
  await type('na-name', 'M');
  expect(saved()).toHaveLength(0);
  await type('na-name', 'Ma');
  expect(saved()[0].textContent).toContain('Maya SamplePhone ending 4821');
  await click(saved()[0]);
  expect([input('na-name').value, input('na-phone').value, input('na-email').value]).toEqual(['Maya Sample', '+66810004821', 'maya@example.com']);
  expect(document.body.textContent).toContain('Linked to their saved profile.');
  expect(saved()).toHaveLength(0);
  await submit();
  expect(sent()).toMatchObject({ guestName: 'Maya Sample', guestPhone: '+66810004821', guestEmail: 'maya@example.com', customerId: 'maya', found: true, guestLocale: 'de' });
});

it('103: the choice can be taken back, leaving what was typed', async () => {
  await render();
  await type('na-email', 'other@example.com');
  await type('na-name', 'Ma');
  await click(saved()[0]);
  await click(button('Not them'));
  expect([input('na-name').value, input('na-phone').value, input('na-email').value]).toEqual(['Ma', '', 'other@example.com']);
  await submit();
  expect(sent()).toMatchObject({ guestName: 'Ma', guestEmail: 'other@example.com' });
  expect(sent().customerId).toBeUndefined();
});

it('103: what was already typed is never replaced without saying so', async () => {
  await render();
  await type('na-phone', '+66 81 999 9999');
  await type('na-name', 'Ma');
  await click(saved()[0]);
  expect(input('na-phone').value).toBe('+66 81 999 9999');
  expect(document.body.textContent).toContain('Saved phone: +66810004821. What was typed is kept.');
  await click(button('Use saved phone'));
  expect(input('na-phone').value).toBe('+66810004821');
});

it('103: another name is another person, and typing a new one needs no pick', async () => {
  await render();
  await type('na-name', 'Ma');
  await click(saved()[0]);
  await type('na-name', 'Nina New');
  expect([input('na-phone').value, input('na-email').value]).toEqual(['', '']);
  await submit();
  expect(sent()).toMatchObject({ guestName: 'Nina New', guestPhone: '' });
  expect(sent().customerId).toBeUndefined();
  expect(sent().found).toBeUndefined();
});

