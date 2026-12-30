/// <reference lib="es2022.intl" />
import { describe, expect, it } from 'vitest';
import { MESSAGES } from '../../../shared/notifications/types';
import { ALL_TEXTS, approvalRequest, buttonAddress, chooseText, fillText, LIMITS, ourWording, placesOf, sampleValues, sendBody, textName, textsFor, textState } from './template';
import { BUTTONS, EXAMPLES, FOOTER, TEXTS, TEXT_IDS, TEXT_LANGUAGES } from './texts';

const SITE = 'https://resort.example';
const cases = ALL_TEXTS.map(({ id, language }) => ({ id, language, name: `${id} ${language}`, body: TEXTS[id].body[language] }));
const filled = (body: string, values: Record<string, string>) => body.replace(/\{\{(\w+)\}\}/g, (_m, name: string) => values[name]);

describe('every text keeps to Meta’s rules', () => {
	it.each(cases)('$name', ({ id, language, body }) => {
		expect(textName(id)).toMatch(/^[a-z0-9_]{1,512}$/);
		// Braces only around whole names, and no two values with nothing but a space between them.
		expect(body.replace(/\{\{[a-z_]+\}\}/g, '')).not.toMatch(/[{}]/);
		expect(body).not.toMatch(/^\s*\{\{|\}\}\s*$/);
		expect(body).not.toMatch(/\}\}\s*\{\{/);
		expect(body).not.toMatch(/\n{3}|\t| {2}/);
		const places = placesOf(body);
		for (const place of places) expect(EXAMPLES[place], place).toBeTruthy();
		// Enough words around the values: Meta refuses a text that is mostly values.
		// Counted as words of the language: Thai puts no space between them.
		const words = [...new Intl.Segmenter(language, { granularity: 'word' }).segment(body.replace(/\{\{\w+\}\}/g, ' '))].filter((part) => part.isWordLike);
		expect(words.length).toBeGreaterThanOrEqual(places.length * 2 + 3);
		expect(filled(body, sampleValues(id, language).values).length).toBeLessThan(LIMITS.body * 0.75);
		expect(FOOTER[language].length).toBeLessThanOrEqual(LIMITS.footer);
		expect(FOOTER[language]).toContain('STOP');
	});
	it('button labels fit', () => {
		for (const label of Object.values(BUTTONS)) for (const language of TEXT_LANGUAGES) expect(label[language].length).toBeLessThanOrEqual(LIMITS.button);
	});
	it('no two texts have the same words: Meta refuses the second', () => {
		const words = cases.map(({ language, body }) => `${language} ${body}`);
		expect(new Set(words).size).toBe(words.length);
	});
	it('no offers and no mention of email', () => {
		for (const { body } of cases) expect(body).not.toMatch(/\bfree (?!, and)|discount|offer|% |rabatt|angebot|réduction|promo|e-?mail/i);
	});
	it('Thai has no arrival card, in words or as a button: whose first language is Thai needs none', () => {
		for (const id of ['stay_trip', 'stay_trip_ride', 'stay_before', 'stay_before_pickup'] as const) {
			expect(TEXTS[id].body.th).not.toContain('TDAC');
			expect(approvalRequest(id, 'th', SITE)!.components.map((part) => part.type)).toEqual(['BODY', 'FOOTER']);
			expect(approvalRequest(id, 'en', SITE)!.components.map((part) => part.type)).toEqual(['BODY', 'FOOTER', 'BUTTONS']);
		}
		expect(fillText('stay_before', 'th', { values: { name: 'Anna', villa: 'Villa Sample', checkInTime: '14:00', checkIn: 'a', checkOut: 'b', arrivalCard: '' }, link: null }, SITE)).not.toHaveProperty('code');
	});
	it('every guest message has a text, in the four languages; staff messages have none', () => {
		const guest = MESSAGES.filter((message) => textsFor(message).length);
		expect(guest).toEqual(['confirmed', 'pay', 'trip', 'before', 'arrive', 'leave', 'after', 'changed', 'cancelled', 'booked', 'remind', 'thanks', 'moved', 'dropped']);
		expect(new Set(guest.flatMap(textsFor))).toEqual(new Set(TEXT_IDS));
	});
});

describe('choosing a text', () => {
	it('says nothing on WhatsApp when only the therapist changed: no approved text names one', () => {
		expect(chooseText('moved', { onlyTherapist: 'yes' }, null)).toBeNull();
		expect(chooseText('moved', { onlyTherapist: '' }, null)).toBe('appointment_moved');
	});
});

describe('asking for approval', () => {
	it('a booking text with named values, examples, the stop line and its button', () => {
		expect(approvalRequest('stay_confirmed_link', 'de', SITE)).toMatchObject({
			name: 'stay_confirmed_link_v1', language: 'de', category: 'UTILITY', parameter_format: 'NAMED',
			components: [
				{ type: 'BODY', example: { body_text_named_params: expect.arrayContaining([{ param_name: 'check_in', example: 'Sa., 14. Nov. 2026' }]) } },
				{ type: 'FOOTER', text: FOOTER.de },
				{ type: 'BUTTONS', buttons: [{ type: 'URL', text: BUTTONS.trip.de, url: `${SITE}/de/trip/{{page_end}}`, example: ['sample-page'] }] },
			],
		});
		expect(approvalRequest('stay_trip', 'en', SITE)).toMatchObject({ message_send_ttl_seconds: 43_200, components: [{}, {}, { buttons: [{ url: 'https://tdac.immigration.go.th' }] }] });
		expect(approvalRequest('stay_confirmed', 'en', null)).not.toHaveProperty('message_send_ttl_seconds');
	});
	it('a button names its value in the address, and the send uses that name: only small letters and underscores, once, at the end', () => {
		for (const { id, language } of ALL_TEXTS) {
			const buttons = JSON.parse(JSON.stringify(approvalRequest(id, language, SITE))).components[2]?.buttons as { url: string; param_name?: string; example?: string[] }[] | undefined;
			const [, name] = /^https:\/\/[^{}]+\{\{([a-z_]+)\}\}$/.exec(buttons?.[0].url ?? '') ?? [];
			const sent = sendBody(id, language, sampleValues(id, language)).template.components.find((part) => part.type === 'button');
			expect(sent?.parameters.map((item) => item.parameter_name)).toEqual(name ? [name] : undefined);
			expect(Object.keys(buttons?.[0] ?? {})).not.toContain('param_name');
			if (name) expect(placesOf(TEXTS[id].body[language])).not.toContain(name);
		}
	});
	it('a text with a page of ours can’t be asked for without a site address', () => {
		expect(approvalRequest('stay_pay', 'en', null)).toBeNull();
		expect(buttonAddress('card', 'fr', null)).toEqual({ start: 'https://tdac.immigration.go.th', own: false });
	});
});

describe('an approved text against ours', () => {
	const meta = (change: Record<string, unknown> = {}) => ({ ...approvalRequest('stay_confirmed_link', 'en', SITE)!, status: 'APPROVED', id: '1', ...change });
	const state = (template: Record<string, unknown>, site: string | null = SITE) => textState(template, 'stay_confirmed_link', 'en', site);
	const components = () => structuredClone(meta().components) as { type: string; text?: string; buttons?: Record<string, unknown>[] }[];
	it('word for word ours: approved', () => {
		expect(state(meta())).toEqual({ state: 'approved' });
		// Their own order, line ends and spaces say nothing.
		const parts = components().reverse();
		parts.find((part) => part.type === 'BODY')!.text = `${TEXTS.stay_confirmed_link.body.en.replaceAll('\n', '\r\n')} `;
		expect(state(meta({ components: parts, parameter_format: 'named' }))).toEqual({ state: 'approved' });
		// Meta may write the button's one value as a number.
		parts.find((part) => part.type === 'BUTTONS')!.buttons![0].url = `${SITE}/trip/{{1}}`;
		expect(state(meta({ components: parts }))).toEqual({ state: 'approved' });
	});
	it.each([
		['one word', (parts: ReturnType<typeof components>) => { parts[0].text = parts[0].text!.replace('thank you', 'thanks'); }],
		['the stop line', (parts: ReturnType<typeof components>) => { parts.splice(1, 1); }],
		['a header more', (parts: ReturnType<typeof components>) => { parts.push({ type: 'HEADER', text: 'Sale' }); }],
		['where the button goes', (parts: ReturnType<typeof components>) => { parts[2].buttons![0].url = 'https://other.example/trip/{{1}}'; }],
		['a second button', (parts: ReturnType<typeof components>) => { parts[2].buttons!.push({ type: 'QUICK_REPLY', text: 'Book again' }); }],
		['a value’s name', (parts: ReturnType<typeof components>) => { parts[0].text = parts[0].text!.replace('{{villa}}', '{{total}}'); }],
	])('different in %s: changed', (_what, change) => {
		const parts = components();
		change(parts);
		expect(state(meta({ components: parts }))).toEqual({ state: 'changed' });
	});
	it('our site moved: changed, so no guest gets the old address', () => { expect(state(meta(), 'https://new.example')).toEqual({ state: 'changed' }); });
	it('numbered values instead of named ones: changed', () => { expect(state(meta({ parameter_format: 'POSITIONAL' }))).toEqual({ state: 'changed' }); });
	it.each([
		[{ status: 'PENDING' }, { state: 'waiting' }], [{ status: 'IN_APPEAL' }, { state: 'waiting' }], [{ status: 'SOMETHING_NEW' }, { state: 'waiting' }],
		[{ status: 'REJECTED', rejected_reason: 'PROMOTIONAL' }, { state: 'refused', code: 'promotional' }],
		[{ status: 'REJECTED', rejected_reason: 'Call +66 81 000 0000' }, { state: 'refused', code: 'other' }],
		[{ status: 'PAUSED' }, { state: 'refused', code: 'paused' }], [{ status: 'DISABLED' }, { state: 'refused', code: 'disabled' }],
		[{ category: 'MARKETING' }, { state: 'refused', code: 'incorrect_category' }],
	])('%j', (change, expected) => { expect(state(meta(change))).toEqual(expected); });
});

describe('a guest’s values', () => {
	const values = {
		name: 'Sample Guest', villa: 'Villa Sample', checkIn: 'Sat, Nov 14, 2026', checkOut: 'Tue, Nov 17, 2026', checkInTime: '14:00', checkOutTime: '11:00', guests: '2', total: '฿30,000',
		amountDue: '฿30,000', payLink: `${SITE}/booking/pay?bookingId=b1&token=t1`, arrivalCard: 'https://tdac.immigration.go.th', address: '1 Sample Road', contact: 'stay@example.com', flight: '',
	};
	const fill = (id: Parameters<typeof fillText>[0], change: Record<string, string> = {}, link: string | null = `${SITE}/trip/secret`) => fillText(id, 'en', { values: { ...values, ...change }, link }, SITE);
	it('go in by name, the link as the end of the button’s address', () => {
		const text = fill('stay_confirmed_link');
		expect(text).toMatchObject({ values: { name: 'Sample Guest', check_in_time: '14:00' }, suffix: 'secret' });
		expect(sendBody('stay_confirmed_link', 'en', text as { values: Record<string, string> })).toMatchObject({
			type: 'template', template: {
				name: 'stay_confirmed_link_v1', language: { code: 'en' },
				components: [{ type: 'body', parameters: expect.arrayContaining([{ type: 'text', parameter_name: 'villa', text: 'Villa Sample' }]) }, { type: 'button', sub_type: 'url', index: '0', parameters: [{ parameter_name: 'page_end', text: 'secret' }] }],
			},
		});
		expect(fill('stay_pay')).toMatchObject({ suffix: 'bookingId=b1&token=t1' });
		expect(fill('stay_trip')).not.toHaveProperty('suffix');
	});
	it('line breaks and tabs in a value become spaces', () => { expect(fill('stay_arrive', { address: '1 Sample Road\n\tKoh   Samui' })).toMatchObject({ values: { address: '1 Sample Road Koh Samui' } }); });
	it('a value we don’t have, a page of another site or too long a text: another app', () => {
		expect(fill('stay_arrive', { address: ' ' })).toEqual({ code: 'value_missing' });
		expect(fill('stay_confirmed_link', {}, null)).toEqual({ code: 'value_missing' });
		expect(fill('stay_confirmed_link', {}, 'https://other.example/trip/secret')).toEqual({ code: 'value_missing' });
		expect(fill('stay_pay', { payLink: '' })).toEqual({ code: 'value_missing' });
		expect(fill('stay_trip', { arrivalCard: '' })).toEqual({ code: 'value_missing' });
		expect(fill('stay_confirmed', { name: 'A'.repeat(1000) })).toEqual({ code: 'too_long' });
	});
	it('the text says all the message has to say, or another app does', () => {
		expect([chooseText('confirmed', values, null), chooseText('confirmed', values, 'x'), chooseText('trip', { ...values, flight: 'ride' }, null), chooseText('before', values, null)])
			.toEqual(['stay_confirmed', 'stay_confirmed_link', 'stay_trip_ride', 'stay_before']);
		expect([chooseText('booked', { ride: 'ride', askFlight: 'What?' }, null), chooseText('booked', { ride: '', askFlight: 'What?' }, null), chooseText('moved', { ride: '', askFlight: '' }, null)])
			.toEqual(['appointment_booked_flight', null, 'appointment_moved']);
		expect([chooseText('leave', values, null), chooseText('leave', { ...values, lateCheckOutTime: '14:00' }, null)]).toEqual(['stay_leave', 'stay_leave_late']);
		expect(fill('stay_leave_late', { lateCheckOutTime: '14:00' })).toMatchObject({ values: { check_out_time: '11:00', late_check_out_time: '14:00' } });
	});
	it('our wording is known without asking Meta', () => { expect(ourWording('stay_after', 'fr', null)).toContain('Comment s’est passé votre séjour'); });
});
