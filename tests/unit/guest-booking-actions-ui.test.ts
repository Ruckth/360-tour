// @vitest-environment happy-dom
import { getFunctionName, type FunctionReference } from 'convex/server';
import { ConvexError } from 'convex/values';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addDays } from '../../convex/shared/dates';
import { resortTodayIso } from '../../convex/shared/time';
import english from '../../messages/en.json';

const messages = english.AccountBookingActions;

type Actions = {
	key: string; kind: 'stay' | 'service'; revision: number;
	cancel: 'self' | 'request' | 'unavailable' | 'wait'; change: 'request' | 'unavailable' | 'self' | 'wait';
	blocker: string | null; policy: string | null;
	requests: { cancel: null | { at: number; state: 'open' | 'in_progress' }; change: null | { at: number; state: 'open' | 'in_progress' } };
};

const state: { actions: Actions | null | undefined } = { actions: undefined };
const calls = { cancel: vi.fn(), request: vi.fn() };

vi.mock('convex/react', () => ({
	useQuery: () => state.actions,
	useMutation: (ref: FunctionReference<'mutation'>) => getFunctionName(ref).endsWith('cancelBooking') ? calls.cancel : calls.request,
}));

const { IntlProvider } = await import('@/platform/intl');
const { GuestBookingActions } = await import('@/components/account/GuestBookingActions');

const base: Actions = { key: 'stay:abc', kind: 'stay', revision: 3, cancel: 'self', change: 'request', blocker: null, policy: 'Free cancellation up to 48 hours before check-in.', requests: { cancel: null, change: null } };

const intl = { locale: 'en', messages: { AccountBookingActions: messages }, timeZone: 'Asia/Bangkok', children: null };
let root: Root;
const render = (actions: Actions | null | undefined) => {
	state.actions = actions;
	return act(async () => root.render(createElement(IntlProvider, intl, createElement(GuestBookingActions, { bookingKey: 'stay:abc' }))));
};
const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.trim() === label);
const dialog = () => document.querySelector<HTMLElement>('[role=dialog]');
const click = (element: HTMLElement | undefined) => act(async () => { element!.click(); });
const setValue = (element: HTMLInputElement | HTMLTextAreaElement, value: string) => act(async () => {
	const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value')!.set!;
	setter.call(element, value);
	element.dispatchEvent(new Event('input', { bubbles: true }));
});
const submit = () => act(async () => { dialog()!.querySelector('form')!.requestSubmit(); });

beforeEach(() => {
	vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
	calls.cancel.mockReset();
	calls.request.mockReset();
	root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
	await act(async () => root.unmount());
	document.body.innerHTML = '';
	vi.unstubAllGlobals();
});

describe('GuestBookingActions', () => {
	it('renders nothing for a booking the server does not answer, and a status while loading', async () => {
		await render(null);
		expect(document.querySelector('[data-testid=booking-actions]')).toBeNull();
		await render(undefined);
		expect(document.querySelector('[role=status]')?.textContent).toContain(messages.loading);
	});

	it('cancels after confirmation with the revision shown, focusing Keep booking first', async () => {
		calls.cancel.mockResolvedValue({ state: 'cancelled' });
		await render(base);
		expect(button(messages.askCancel)).toBeUndefined();
		await click(button(messages.cancelBooking));
		expect(dialog()?.textContent).toContain(messages.cancelBody);
		expect(dialog()?.textContent).toContain(base.policy);
		expect(document.activeElement?.textContent).toBe(messages.keepBooking);
		const confirm = [...dialog()!.querySelectorAll('button')].find(b => b.textContent === messages.cancelBooking);
		await click(confirm);
		expect(calls.cancel).toHaveBeenCalledExactlyOnceWith({ key: 'stay:abc', expectedRevision: 3 });
		expect(dialog()).toBeNull();
		expect(document.querySelector('[role=status][aria-live=polite]')?.textContent).toBe(messages.cancelledDone);
	});

	it('keeps the dialog open with an actionable message when the booking changed meanwhile', async () => {
		calls.cancel.mockRejectedValue(new ConvexError({ code: 'STALE', message: 'changed' }));
		await render(base);
		await click(button(messages.cancelBooking));
		// Even if the live query advances the revision while the confirmation dialog is open,
		// confirming must still send the revision the guest reviewed so the server catches STALE.
		await render({ ...base, revision: 4 });
		await click([...dialog()!.querySelectorAll('button')].find(b => b.textContent === messages.cancelBooking));
		expect(calls.cancel).toHaveBeenCalledExactlyOnceWith({ key: 'stay:abc', expectedRevision: 3 });
		expect(dialog()?.querySelector('[role=alert]')?.textContent).toBe(messages.errors.stale);
	});

	it('offers only a request, with the reason, when the resort handles the cancellation', async () => {
		calls.request.mockResolvedValue({ state: 'requested', at: 1 });
		await render({ ...base, cancel: 'request', blocker: 'money' });
		expect(button(messages.cancelBooking)).toBeUndefined();
		expect(document.querySelector('[data-testid=booking-actions-why]')?.textContent).toBe(messages.why.money);
		await click(button(messages.askCancel));
		expect(dialog()?.textContent).toContain(messages.askCancelBody);
		expect(dialog()?.querySelector('input[type=date]')).toBeNull();
		await setValue(dialog()!.querySelector('textarea')!, '  Flight cancelled ');
		await submit();
		expect(calls.request).toHaveBeenCalledExactlyOnceWith({ key: 'stay:abc', kind: 'cancel', message: 'Flight cancelled', preferredFrom: null, preferredTo: null });
		expect(document.querySelector('[role=status][aria-live=polite]')?.textContent).toBe(messages.requestSent);
	});

	it('validates a date change before sending and labels every field', async () => {
		calls.request.mockResolvedValue({ state: 'already_requested', at: 1 });
		await render({ ...base, cancel: 'request', blocker: 'money' });
		await click(button(messages.askChangeDates));
		const [from, to] = [...dialog()!.querySelectorAll<HTMLInputElement>('input[type=date]')];
		for (const field of [from, to, dialog()!.querySelector('textarea')!]) expect(document.querySelector(`label[for="${field.id}"]`)).not.toBeNull();
		await submit();
		expect(dialog()?.querySelector('[role=alert]')?.textContent).toBe(messages.errors.sayWhat);
		const day = (n: number) => addDays(resortTodayIso(), n);
		await setValue(from, day(10));
		await setValue(to, day(10));
		await submit();
		expect(dialog()?.querySelector('[role=alert]')?.textContent).toBe(messages.errors.checkoutAfter);
		expect(from.getAttribute('aria-describedby')).toBe(dialog()!.querySelector('[role=alert]')!.parentElement!.id);
		await setValue(to, day(12));
		await submit();
		expect(calls.request).toHaveBeenCalledExactlyOnceWith({ key: 'stay:abc', kind: 'change', message: '', preferredFrom: day(10), preferredTo: day(12) });
		expect(document.querySelector('[role=status][aria-live=polite]')?.textContent).toBe(messages.alreadyRequested);
	});

	it('shows an open request instead of a second button, and nothing to do for a finished booking', async () => {
		await render({ ...base, cancel: 'request', blocker: 'confirmed', requests: { cancel: { at: Date.UTC(2026, 11, 4, 5), state: 'open' }, change: null } });
		expect(button(messages.askCancel)).toBeUndefined();
		expect(document.body.textContent).toContain('You asked to cancel on Dec 4, 2026');
		await render({ ...base, cancel: 'unavailable', change: 'unavailable', blocker: 'finished' });
		expect(document.querySelectorAll('[data-testid=booking-actions] button')).toHaveLength(0);
		expect(document.body.textContent).toContain(messages.why.finished);
	});
});
