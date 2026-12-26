import { getFunctionName } from 'convex/server';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import type { Id } from '../../convex/_generated/dataModel';
import { WhatsappYesRow } from '../../src/components/admin/WhatsappYesRow';

const answers = vi.hoisted(() => ({ ready: true as boolean | undefined, stoppedAt: null as number | null, asked: [] as unknown[] }));
vi.mock('convex/react', () => ({
	useMutation: () => async () => {},
	useQuery: (ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
		if (getFunctionName(ref).endsWith('whatsappUpdatesReady')) return answers.ready;
		answers.asked.push(args);
		return args === 'skip' ? undefined : answers.stoppedAt;
	},
}));

const yes = { at: Date.UTC(2026, 10, 1, 5), wording: 'whatsapp-updates-v1', by: 'guest' };
const render = (given?: typeof yes) => renderToStaticMarkup(createElement(WhatsappYesRow, { record: { bookingId: 'b1' as Id<'bookings'> }, yes: given }));
beforeEach(() => Object.assign(answers, { ready: true, stoppedAt: null, asked: [] }));

it('shows nothing and asks nothing more while WhatsApp isn’t ready', () => {
	for (const ready of [undefined, false]) { answers.ready = ready; expect(render(yes)).toBe(''); }
	expect(answers.asked).toEqual([]);
});

it('shows the yes, or that there is none', () => {
	expect(render(yes)).toMatch(/Yes, from the guest .*1 Nov.*Remove yes/);
	expect(render()).toMatch(/No yes yet.*Record yes/);
	expect(answers.asked).toEqual([{ record: { bookingId: 'b1' } }, 'skip']);
});

it('says when the guest stopped, and lets staff record a new yes', () => {
	answers.stoppedAt = Date.UTC(2026, 10, 3, 5);
	expect(render(yes)).toMatch(/Stopped by the guest .*3 Nov.*Record new yes/);
	expect(render(yes)).not.toContain('Remove yes');
});
