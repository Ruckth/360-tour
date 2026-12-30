import { describe, expect, it } from 'vitest';
import { lineText } from './private/line/guest';
import type { Content } from './private/content';

const stay = (values: Record<string, string> = {}): Content => ({
	locale: 'en', subject: 'Subject', title: 'Title', blocks: [], link: null,
	values: { villa: 'Villa Sample', checkIn: 'Fri, Nov 13', checkOut: 'Mon, Nov 16', checkInTime: '14:00', checkOutTime: '11:00', ...values },
});

describe('a LINE message says what the email says', () => {
	it('check-out names the free late check-out', () => {
		expect(lineText('leave', stay({ lateCheckOutTime: '14:00' })).split('\n').slice(2)).toEqual([
			'Check-out is by 11:00 on Mon, Nov 16.', 'Your direct booking includes free late check-out until 14:00.',
		]);
		expect(lineText('leave', stay({ lateCheckOutTime: '' }))).not.toContain('late');
	});

	it('after a stay it asks how it was, and where to say', () => {
		expect(lineText('after', stay()).split('\n').slice(2)).toEqual(['How was your stay? Tell us here in this chat, also if something was not right.']);
	});

	it('after a visit it asks how they feel', () => {
		expect(lineText('thanks', { locale: 'en', subject: 'Thank you for your visit', title: 'Thank you', blocks: [], link: null, values: {} }).split('\n')).toEqual([
			'Thank you for your visit', 'How do you feel today? Tell us here in this chat, also if something was not right.',
		]);
	});

	it.each(['cancelled', 'dropped'] as const)('%s invites a question', (message) => {
		expect(lineText(message, stay())).toContain('Questions? Send them here in this chat.');
	});
});
