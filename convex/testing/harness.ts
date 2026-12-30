/// <reference types="vite/client" />
import type { convexTest } from 'convex-test';
import type { vi } from 'vitest';
import schema from '../schema';
import { api } from '../_generated/api';
import { asTestOwner } from './staff.test-support';
import type { FunctionArgs } from 'convex/server';

// Match the existing suites' ImportMeta declaration without loading Vite globals.
// Convex discovers every ordinary .ts file as an entry point. Keep test runners
// injected and the Vite-only glob inside the helper, so loading this module in
// Convex never loads Vitest or evaluates import.meta.glob.
export function createHarness(test: typeof convexTest) {
	return test(schema, import.meta.glob('../**/*.ts'));
}
/** Switches the AI on for every chat app, as an owner does in Settings. Without it they are staff only. */
export async function aiAnswersChatApps(t: ReturnType<typeof createHarness>) {
	await t.run(async (ctx) => {
		const channelAi = { line: true, whatsapp: true, facebook: true, instagram: true };
		const row = await ctx.db.query('siteSettings').withIndex('by_key', (q) => q.eq('key', 'default')).unique();
		if (row) await ctx.db.patch(row._id, { channelAi });
		else await ctx.db.insert('siteSettings', { key: 'default', channelAi, updatedAt: Date.now(), updatedByEmail: adminIdentity.email });
	});
	return t;
}
/** A harness whose chat apps are answered by the AI. */
export function createChatHarness(test: typeof convexTest) {
	return aiAnswersChatApps(createHarness(test));
}
export const adminIdentity = { email: 'admin@example.com', emailVerified: true, tokenIdentifier: 'https://test.clerk.dev|admin' };
export function asAdmin(t: ReturnType<typeof createHarness>) {
	return asTestOwner(t, adminIdentity);
}
export function guestSession(t: ReturnType<typeof createHarness>, args: Omit<FunctionArgs<typeof api.messaging.chat.createSession>, 'channel'> = {}) {
	return t.mutation(api.messaging.chat.createSession, { ...args, channel: 'web' });
}
export function fixedClock(clockTools: Pick<typeof vi, 'spyOn'>, now = Date.UTC(2026, 10, 12, 12)) {
	const clock = clockTools.spyOn(Date, 'now').mockReturnValue(now);
	return { now, advance: (ms: number) => { now += ms; clock.mockReturnValue(now); }, restore: () => clock.mockRestore() };
}
