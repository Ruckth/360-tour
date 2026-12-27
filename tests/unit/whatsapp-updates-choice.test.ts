import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { WhatsappUpdatesChoice } from '../../src/components/booking/WhatsappUpdatesChoice';

const ready = vi.hoisted(() => ({ value: undefined as boolean | undefined }));
vi.mock('convex/react', () => ({ useQuery: () => ready.value }));

const render = () => renderToStaticMarkup(createElement(WhatsappUpdatesChoice, { label: 'Send my booking updates on WhatsApp.', checked: false, onChange: () => {} }));

describe('the WhatsApp tick on the booking forms', () => {
	it('is not there until WhatsApp updates are ready', () => {
		for (const value of [undefined, false]) {
			ready.value = value;
			expect(render()).toBe('');
		}
	});

	it('starts empty', () => {
		ready.value = true;
		expect(render()).toContain('type="checkbox"');
		expect(render()).not.toContain('checked');
	});
});
