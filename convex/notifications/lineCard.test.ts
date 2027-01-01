import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { lineCardValidator } from '../shared/notifications/lineCard';
import { cardMessage } from './private/line/card';
import { guestCard, lineText } from './private/line/guest';
import type { Content } from './private/content';

const SITE = 'https://resort.example', PHOTO = '/villas/sample.webp', TRIP = `${SITE}/trip/secret`, PAY = `${SITE}/payment/1`, MAP = 'https://maps.example/place';
beforeEach(() => { vi.stubEnv('SITE_URL', SITE); vi.stubEnv('MESSAGING_IMAGE_SECRET', 'test_only'); });
afterEach(() => vi.unstubAllEnvs());

const button = (label: string, href: string) => ({ type: 'button' as const, label, href });
const stay = (values: Record<string, string> = {}, extra: Partial<Content> = {}): Content => ({
	locale: 'en', subject: 'Your stay at Villa Sample is confirmed', title: 'Title', link: TRIP, photo: PHOTO, blocks: [button('Open My trip', TRIP)],
	values: { villa: 'Villa Sample', checkIn: 'Fri, Nov 13', checkOut: 'Mon, Nov 16', checkInTime: '14:00', checkOutTime: '11:00', ...values }, ...extra,
});
/** Every word and link of a card, in order. */
const said = (card: NonNullable<ReturnType<typeof guestCard>>) => [card.title, ...card.facts.map((fact) => fact.text), ...card.buttons.map((one) => one.url)];

describe('a booking message on LINE as a picture card', () => {
	it('says what the text says: the dates large, the same facts, the link as the email’s button', () => {
		const content = stay({ reference: 'AB12', address: '1 Beach Road' });
		expect(guestCard('confirmed', content)).toEqual({
			photo: `${SITE}${PHOTO}`, title: 'Your stay at Villa Sample is confirmed',
			facts: [
				{ text: 'Fri, Nov 13 – Mon, Nov 16', large: true }, { text: 'Booking reference: AB12' },
				{ text: 'Check-in is from 14:00 on Fri, Nov 13.' }, { text: 'Check-out is by 11:00 on Mon, Nov 16.' }, { text: 'Address: 1 Beach Road' },
			],
			buttons: [{ label: 'Open My trip', url: `${TRIP}?openExternalBrowser=1` }],
		});
	});

	it.each(['confirmed', 'changed', 'cancelled', 'pay', 'trip', 'before', 'arrive', 'receipt', 'leave', 'after'] as const)('%s: nothing of the text is missing and nothing is added', (message) => {
		const values = {
			reference: 'AB12', address: '1 Beach Road', contact: '+66 2 000 0000', money: message === 'pay' ? '' : 'Paid: ฿10,000\nLeft to pay: ฿5,000', amountPaid: '฿10,000', amountDue: '฿5,000', payLink: PAY,
			arrivalCard: 'https://tdac.immigration.go.th', changed: 'Your dates changed.\nThe total changed.', directions: message === 'arrive' ? MAP : '', flight: 'pickup', lateCheckOutTime: '14:00',
		};
		const content = stay(values, { blocks: [button('Get directions', MAP), button('Pay online', PAY), button('Open My trip', TRIP), button('Open the arrival card', values.arrivalCard)] });
		const card = guestCard(message, content)!, words = said(card), text = lineText(message, content).split('\n');
		const inText = text.flatMap((line) => line === 'Villa Sample · Fri, Nov 13 – Mon, Nov 16' ? ['Fri, Nov 13 – Mon, Nov 16'] : line.startsWith('Get directions: ') ? [line.slice('Get directions: '.length)] : [line]);
		expect([...words].sort()).toEqual(inText.sort());
	});

	it('the email’s order decides which button stands first', () => {
		const card = (blocks: Content['blocks']) => guestCard('pay', stay({ amountDue: '฿5,000', payLink: PAY }, { blocks }))!.buttons.map((one) => one.label);
		expect(card([button('Pay online', PAY), button('Open My trip', TRIP)])).toEqual(['Pay online', 'Open My trip']);
		expect(card([button('Open My trip', TRIP), button('Pay online', PAY)])).toEqual(['Open My trip', 'Pay online']);
	});

	it('names the villa when the title doesn’t', () => {
		expect(guestCard('trip', stay({}, { subject: 'Your trip is soon' }))!.facts.slice(0, 2)).toEqual([{ text: 'Villa Sample' }, { text: 'Fri, Nov 13 – Mon, Nov 16', large: true }]);
	});

	it.each<[string, Content]>([
		['there is no picture of the villa', stay({}, { photo: undefined })],
		['its picture is not one of ours', stay({}, { photo: 'https://elsewhere.example/a.jpg' })],
		['a link has no button', stay({}, { blocks: [] })],
		['a button’s words are too long', stay({}, { blocks: [button('x'.repeat(41), TRIP)] })],
		['the message is longer than a notification may be', stay({ address: 'x'.repeat(1500) })],
	])('the text goes when %s', (_why, content) => {
		expect(guestCard('confirmed', content)).toBeNull();
		expect(lineText('confirmed', content)).toContain('Villa Sample · Fri, Nov 13 – Mon, Nov 16');
	});

	it('the text goes while pictures are not set up', () => {
		vi.stubEnv('MESSAGING_IMAGE_SECRET', '');
		expect(guestCard('confirmed', stay())).toBeNull();
	});

	it('is sent as one bubble with the text beside it, the same on every attempt', async () => {
		const content = stay(), card = guestCard('confirmed', content)!, text = lineText('confirmed', content);
		const message = await cardMessage(card, text);
		expect(message).toEqual(await cardMessage(card, text));
		expect(message).toMatchObject({ type: 'flex', altText: text, contents: { type: 'bubble', hero: { type: 'image' }, footer: { contents: [{ style: 'primary', action: { type: 'uri', label: 'Open My trip', uri: `${TRIP}?openExternalBrowser=1` } }] } } });
		const photo = new URL(message!.contents.hero.url);
		expect([photo.origin, photo.pathname, photo.searchParams.get('src')]).toEqual([SITE, '/api/messaging/image', `${SITE}${PHOTO}`]);
		expect(photo.searchParams.get('sig')).toMatch(/^[a-f0-9]{64}$/);
		// What is kept with the message until it has gone: the card and no more.
		expect(Object.keys(lineCardValidator.fields).sort()).toEqual(Object.keys(card).sort());
	});
});
