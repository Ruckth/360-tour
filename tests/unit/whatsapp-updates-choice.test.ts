import { getFunctionName } from 'convex/server';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WhatsappUpdatesChoice } from '../../src/components/booking/WhatsappUpdatesChoice';
import { locales } from '../../src/i18n/routing';

const answers = vi.hoisted(() => ({ ready: undefined as boolean | undefined, profile: undefined as { businessName: string } | undefined, asked: [] as string[] }));
vi.mock('convex/react', () => ({
	useQuery: (ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
		if (args === 'skip') return undefined;
		const name = getFunctionName(ref);
		answers.asked.push(name);
		return name.endsWith('whatsappUpdatesReady') ? answers.ready : answers.profile;
	},
}));
beforeEach(() => Object.assign(answers, { ready: true, profile: { businessName: 'Sample Resort' }, asked: [] }));

const render = () => renderToStaticMarkup(createElement(WhatsappUpdatesChoice, { label: (resort) => `Updates from ${resort} on WhatsApp.`, checked: false, onChange: () => {} }));

describe('the WhatsApp tick on the booking forms', () => {
	it('is not there, and asks nothing more, until WhatsApp updates are ready', () => {
		for (const ready of [undefined, false]) {
			Object.assign(answers, { ready, asked: [] });
			expect(render()).toBe('');
			expect(answers.asked).toEqual(['notifications/booking:whatsappUpdatesReady']);
		}
	});

	it('is not there until it can say who will write', () => {
		answers.profile = undefined;
		expect(render()).toBe('');
	});

	it('names the resort and starts empty', () => {
		expect(render()).toContain('Updates from Sample Resort on WhatsApp.');
		expect(render()).toContain('type="checkbox"');
		expect(render()).not.toContain('checked');
	});

	it.each(locales)('names the resort and WhatsApp in %s, the same on the forms and in the chat', async (locale) => {
		const words = (await import(`../../messages/${locale}.json`)).default as { Booking: { whatsappUpdates: string }; Chat: { whatsappUpdates: string } };
		expect(words.Booking.whatsappUpdates).toMatch(/\{resort\}[\s\S]*WhatsApp|WhatsApp[\s\S]*\{resort\}/);
		expect(words.Chat.whatsappUpdates).toBe(words.Booking.whatsappUpdates);
	});
});
