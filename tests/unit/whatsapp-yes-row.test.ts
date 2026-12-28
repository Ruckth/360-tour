import { getFunctionName } from 'convex/server';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import type { Id } from '../../convex/_generated/dataModel';
import { ConfirmProvider } from '../../src/components/admin/ConfirmDialog';
import { WhatsappYesRow } from '../../src/components/admin/WhatsappYesRow';

type Said = { is: 'yes' | 'no' | 'stopped' | 'none'; at: number | null; byGuest: boolean; ofStay: boolean };
const answers = vi.hoisted(() => ({ ready: true as boolean | undefined, said: undefined as Said | null | undefined, asked: [] as unknown[] }));
vi.mock('convex/react', () => ({
	useMutation: () => async () => {},
	useQuery: (ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
		if (getFunctionName(ref).endsWith('whatsappUpdatesReady')) return answers.ready;
		answers.asked.push(args);
		return answers.said;
	},
}));

const at = Date.UTC(2026, 10, 3, 5), none: Said = { is: 'none', at: null, byGuest: false, ofStay: false };
const render = (said?: Said | null) => { answers.said = said; return renderToStaticMarkup(createElement(ConfirmProvider, null, createElement(WhatsappYesRow, { record: { appointmentId: 'a1' as Id<'appointments'> } }))); };
beforeEach(() => Object.assign(answers, { ready: true, asked: [] }));

it('shows nothing and asks nothing more while WhatsApp isn’t ready', () => {
	for (const ready of [undefined, false]) { answers.ready = ready; expect(render(none)).toBe(''); }
	expect(answers.asked).toEqual([]);
});

it('shows nothing until the answer is there, or to someone who may not see it', () => {
	expect([render(undefined), render(null)]).toEqual(['', '']);
	expect(answers.asked).toEqual([{ record: { appointmentId: 'a1' } }, { record: { appointmentId: 'a1' } }]);
});

it.each([
	['their own yes', { ...none, is: 'yes', at, byGuest: true }, /Yes, from the guest .*3 Nov.*Remove yes/],
	['one staff wrote down', { ...none, is: 'yes', at }, /Yes, recorded by staff .*3 Nov.*Remove yes/],
	['the stay’s', { ...none, is: 'yes', at, byGuest: true, ofStay: true }, /Yes, from the stay .*3 Nov.*Remove yes/],
	['one staff took away', { ...none, is: 'no', at }, /No, yes removed by staff .*3 Nov.*Record yes/],
	['a stop', { ...none, is: 'stopped', at }, /Stopped by the guest .*3 Nov.*Record new yes/],
	['nothing yet', none, /No yes yet.*Record yes/],
] as const)('%s', (_name, said, words) => { expect(render(said)).toMatch(words); });
