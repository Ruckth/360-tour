import { describe, expect, it } from 'vitest';
import { guestCount, namedVillas, planLookups } from '../../convex/concierge/lookups';

const properties = [{ slug: 'pool-villa', name: 'Pool Villa' }, { slug: 'garden-suite', name: 'Garden Suite' }, { slug: 'grand-pool-villa', name: 'Grand Pool Villa' }];
type Line = { role: 'user' | 'assistant'; content: string };
const plan = (message: string, { history = [], pageSlug, isMessaging = true }: { history?: Line[]; pageSlug?: string; isMessaging?: boolean } = {}) =>
	planLookups({ message, history: [...history, { role: 'user', content: message }], properties, pageSlug, isMessaging, today: '2026-12-23' });
const JAN = { checkIn: '2027-01-10', checkOut: '2027-01-12' };
const stay = (propertySlug: string, dates = JAN) => [{ name: 'check_availability', args: { propertySlug, ...dates } }];

describe('planLookups', () => {
	it('checks a named villa for two clear dates', () => {
		expect(plan('Is Pool Villa free 10–12 January for 2? How much?')).toEqual(stay('pool-villa'));
		expect(plan('พูลวิลล่าว่างวันที่ 10-12 มกราคมไหม')).toEqual(stay('pool-villa'));
		expect(plan('1월 10일부터 12일까지 풀빌라 가능한가요?')).toEqual(stay('pool-villa'));
		expect(plan('Can I book the Grand Pool Villa Jan 10-12?')).toEqual(stay('grand-pool-villa'));
		expect(plan('Is Pool Villa or Garden Suite free 10-12 January?').map(lookup => lookup.args.propertySlug).sort()).toEqual(['garden-suite', 'pool-villa']);
	});

	it('uses the villa the talk is about, then the page, else asks for every villa', () => {
		const history: Line[] = [{ role: 'user', content: 'Does Garden Suite have a kitchen?' }, { role: 'assistant', content: 'Yes, Garden Suite has one.' }];
		expect(plan('Is it free 10-12 January?', { history, pageSlug: 'pool-villa' })).toEqual(stay('garden-suite'));
		expect(plan('Is it free 10-12 January?', { pageSlug: 'pool-villa' })).toEqual(stay('pool-villa'));
		expect(plan('What villas are free 10-12 January for 4 people?', { pageSlug: 'pool-villa' })).toEqual([{ name: 'find_available_villas', args: { ...JAN, guests: 4 } }]);
		expect(plan('Anything free 10-12 January?', { history: [{ role: 'assistant', content: 'We have Pool Villa and Garden Suite.' }] })).toEqual([{ name: 'find_available_villas', args: JAN }]);
	});

	it('keeps the earlier dates for "what about the other one?"', () => {
		const history: Line[] = [{ role: 'user', content: 'Is Pool Villa free 10-12 January?' }, { role: 'assistant', content: 'Pool Villa is taken then.' }];
		expect(plan('What about Garden Suite?', { history })).toEqual(stay('garden-suite'));
	});

	it('fetches facts, a price, the villa list or the service list', () => {
		expect(plan('Does Pool Villa have a kitchen?')).toEqual([{ name: 'get_property_details', args: { propertySlug: 'pool-villa' } }]);
		expect(plan('How much is Pool Villa for 3 nights?')).toEqual([{ name: 'calculate_price', args: { propertySlug: 'pool-villa', nights: 3 } }]);
		expect(plan('How much is it?', { pageSlug: 'garden-suite' })).toEqual([{ name: 'get_property_details', args: { propertySlug: 'garden-suite' } }]);
		expect(plan('Which villa is best for a family?')).toEqual([{ name: 'list_properties', args: {} }]);
		expect(plan('มีวิลล่าอะไรบ้าง')).toEqual([{ name: 'list_properties', args: {} }]);
		expect(plan('What services do you offer?')).toEqual([{ name: 'list_services', args: {} }]);
	});

	it.each([
		'yes', 'Hello!', 'Cancel my Pool Villa booking for 10-12 January', 'Move my booking to 10-12 January', 'I have a coupon for Pool Villa 10-12 January', 'How much is a massage?', 'Airport pickup for Pool Villa on 10 January', 'What is the check-in time?', 'Pool Villa or Garden Suite?',
		'Book Pool Villa 10-12 January for 2, Anna, 0812345678', 'When is my stay at Pool Villa?', 'Is the massage free on 10 January?',
	])('leaves %s to the concierge', message => expect(plan(message)).toEqual([]));

	it('still checks the dates of a booking request on the website, which has no chat booking', () => {
		expect(plan('Book Pool Villa 10-12 January for 2', { isMessaging: false })).toEqual(stay('pool-villa'));
	});
});

describe('namedVillas and guestCount', () => {
	it('does not read a longer name as the shorter one', () => {
		expect(namedVillas('Grand Pool Villa', properties).map(villa => villa.slug)).toEqual(['grand-pool-villa']);
		expect(namedVillas('grand pool villa or pool-villa', properties)).toHaveLength(2);
		expect(namedVillas('Whirlpool villas', properties)).toEqual([]);
	});
	it.each([
		['2 adults and 1 child', 3], ['2 adults and a baby', 3], ['ผู้ใหญ่ 2 เด็ก 2', 4], ['ผู้ใหญ่ 2 คน เด็ก 1 คน', 3], ['성인 2명 아이 1명', 3], ['6 guests (4 adults and 2 children)', 6], ['party of 4 people: 2 adults 2 kids', 4], ['4 people', 4], ['one adult', 1], ['1月10日到12日，2个大人1个孩子', 3], ['2位大人和1位孩子', 3], ['大人2名子供1名', 3], ['我们2人', 2], ['大人2人和1个孩子', undefined], ['2个大人一个孩子', undefined], ['2个大人和一个小孩', undefined], ['3个大人两个孩子', undefined], ['2个大人1个小孩', 3], ['我们2个大人1个小朋友', 3], ['2个大人和2个小朋友', 4], ['성인 2명 소아 2명', 4], ['大人2人と赤ちゃん1人です', 3], ['2 adults and two teenagers', 4], ['2 adults and my parents', undefined], ['성인 2명이랑 할머니', undefined], ['2 adults, how much?', 2], ['2 adults, 1 child (5 years old)', 3],
		['ผู้ใหญ่ 2 คน เด็ก 5 ขวบ', undefined], ['성인 2명 아이 5살', undefined], ['大人2人子供5歳', undefined], ['ผู้ใหญ่ 2 เด็ก 7 ขวบ', undefined],
		['a couple with 2 kids', undefined], ['2 kids', undefined], ['2 people and 1 child', undefined], ['2 guests or 4 guests', undefined], ['2 adultes et 2 enfants', undefined],
	])('counts the party in %s', (text, count) => expect(guestCount(text)).toBe(count));
	it.each([['2 adults and 2 kids', 4], ['for 2?', 2], ['for two', 2], ['4 คน', 4], ['3명', 3], ['for 3 nights', undefined], ['for 10 January', undefined], ['How much?', undefined]])('counts %s', (text, count) => expect(guestCount(text)).toBe(count));
});
