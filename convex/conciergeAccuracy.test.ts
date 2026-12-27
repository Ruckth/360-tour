import { generateTestReply, respondTest } from './testing/turn.test-support';
// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { fixtureGuestToken, fixtureGuestTokenHash } from "./testing/fixtures.test-support";
import { afterEach, describe, expect, it, vi } from 'vitest';
import { internal } from './_generated/api';
import schema from './schema';
import { proposalIdentity } from './shared/chatWriteGuard';
import { unverifiedCouponReply } from './shared/chatCouponCopy';

const modules = import.meta.glob('./**/*.ts');
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

async function setup(channel: 'web' | 'line' | 'whatsapp' = 'line') {
	const t = convexTest(schema, modules);
	const fixture = await t.run(async ctx => {
		const propertyId = await ctx.db.insert('properties', {
			slug: 'pool-villa', name: 'Pool Villa', tagline: 'Private stay', description: 'Test villa',
			pricePerNight: 850000, directDiscountPercent: 1500, currency: 'THB', maxGuests: 4,
			bedrooms: 2, bathrooms: 2, area: 180, amenities: [], images: [], tourRoomIds: [], status: 'active'
		});
		const sessionId = await ctx.db.insert('conversations', { guestTokenHash: fixtureGuestTokenHash, channel, visitorId: 'eval:accuracy', visitorPhone: '660099000001', visitorName: 'Test Guest', createdAt: Date.now() });
		return { sessionId, propertyId };
	});
	const checkIn = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
	const checkOut = new Date(Date.now() + 33 * 86400000).toISOString().slice(0, 10);
	return { t, ...fixture, stay: { propertySlug: 'pool-villa', checkIn, checkOut, guests: 2, guestName: 'Test Guest', guestPhone: '660099000001' } };
}

function modelReply(content: string | null, name?: string, argumentsText = '{}', finishReason = 'stop') {
	return new Response(JSON.stringify({ choices: [{ finish_reason: finishReason, message: { content, ...(name ? { tool_calls: [{ id: 'call-1', type: 'function', function: { name, arguments: argumentsText } }] } : {}) } }] }));
}

/** The model's answers in order; it says the last one again when it is asked to write it anew. */
function modelSequence(responses: Response[]) {
	vi.stubEnv('AI_API_KEY', 'test-key');
	vi.stubGlobal('fetch', vi.fn(async () => (responses.length > 1 ? responses.shift()! : responses[0].clone())));
}

describe('authoritative facts and capability routing', () => {


	it.each(['Reschedule my massage booking to tomorrow.', 'เลื่อนนัดนวดเป็นพรุ่งนี้ครับ', '마사지 예약 시간을 변경해 주세요.'])('does not turn a reschedule into a new preparation: %s', async message => {
		const { t, sessionId } = await setup(); const fetchMock = vi.fn(); vi.stubGlobal('fetch', fetchMock);
		const reply = await generateTestReply(t, { sessionId, userMessage: message });
		expect(reply.model).toBe('guardrail'); expect(fetchMock).not.toHaveBeenCalled();
		const session = await t.run(ctx => ctx.db.get(sessionId));
		expect(session?.pendingServiceQuotes).toBeUndefined(); expect(session?.pendingBookingQuote).toBeUndefined();
	});

	describe('a coalesced burst turn (P1-4)', () => {
		it.each([
			['a canned policy reply', 'Reschedule my massage booking to tomorrow.'],
			['the reality disclosure', 'รีสอร์ตจริงไหม'],
		])('goes to the model instead of %s for its last line only', async (_kind, last) => {
			const { t, sessionId } = await setup();
			modelSequence([modelReply('We can help with both. [[ANSWERED]]')]);
			const reply = await generateTestReply(t, { sessionId, userMessage: last, burstText: `Is Pool Villa free next week?\n${last}` });
			expect(reply.model).not.toBe('guardrail'); expect(fetch).toHaveBeenCalled();
		});

		it('routes model complexity on the whole burst', async () => {
			const { t, sessionId } = await setup();
			modelSequence([modelReply('Pool Villa fits. [[ANSWERED]]')]);
			vi.stubEnv('AI_SIMPLE_MODEL', 'fixture-simple'); vi.stubEnv('AI_COMPLEX_MODEL', 'fixture-complex');
			const burstText = 'Can you recommend the best villa?\nfor 4 adults\nfor 3 nights\nwith a private pool';
			await generateTestReply(t, { sessionId, userMessage: 'with a private pool', burstText });
			expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body)).model).toBe('fixture-complex');
		});

		it('applies the coupon guard to an earlier line', async () => {
			const { t, sessionId } = await setup();
			modelSequence([modelReply('Pool Villa is lovely. [[ANSWERED]]')]);
			const reply = await generateTestReply(t, { sessionId, userMessage: 'For Pool Villa', burstText: 'Do you have a coupon code?\nFor Pool Villa' });
			expect(reply.response).toBe(unverifiedCouponReply('en'));
		});

		it('records the whole burst as the unknown question and in the staff alert', async () => {
			const { t, sessionId } = await setup();
			const burstText = 'Do you allow pets?\nA small dog';
			await generateTestReply(t, { sessionId, userMessage: 'A small dog', burstText });
			expect((await t.run(ctx => ctx.db.query('chatUnknownQuestions').take(5))).map(row => row.userQuestion)).toEqual([burstText]);

			await t.run(ctx => ctx.db.patch(sessionId, { visitorId: 'line:burst-guest', lastStaffAlertAt: undefined }));
			modelSequence([modelReply('Let me check that with the team. [[NEEDS_STAFF]]')]);
			const reply = await generateTestReply(t, { sessionId, userMessage: 'A small dog', burstText });
			expect(reply.outcome).toBe('needs_staff');
			const alerts = (await t.run(ctx => ctx.db.system.query('_scheduled_functions').collect())).filter(job => job.name.includes('sendStaffAlert'));
			expect(alerts.map(job => job.args[0].lastMessage)).toContain(burstText);
		});

		it('reads a cancellation request from an earlier line', async () => {
			const { t, sessionId, stay } = await setup(); await t.mutation(internal.bookings.bookings.prepareChatBooking, { sessionId, ...stay });
			const booked = await t.mutation(internal.bookings.bookings.confirmChatBooking, { sessionId });
			if (booked.needsReview) throw new Error('Expected a confirmed booking');
			const cancelCall = () => modelSequence([modelReply(null, 'cancel_booking', JSON.stringify({ reference: booked.confirmationCode }), 'tool_calls'), modelReply('Please confirm. [[AWAITING_GUEST]]')]);
			const refused = 'Ask the guest to confirm cancellation first.';
			cancelCall();
			const lastOnly: Array<{ name: string; args: Record<string, unknown>; result: string }> = [];
			await generateTestReply(t, { sessionId, userMessage: booked.confirmationCode, toolTrace: lastOnly });
			expect(lastOnly[0].result).toContain(refused);
			cancelCall();
			const whole: typeof lastOnly = [];
			await generateTestReply(t, { sessionId, userMessage: booked.confirmationCode, burstText: `I need to cancel my booking\n${booked.confirmationCode}`, toolTrace: whole });
			expect(whole[0].result).not.toContain(refused);
		});
	});

	it('redirects off-topic code requests without invoking the provider', async () => {
		const { t, sessionId } = await setup('web'); const fetchMock = vi.fn(); vi.stubGlobal('fetch', fetchMock);
		const reply = await respondTest(t, { guestToken: fixtureGuestToken, sessionId, userMessage: 'Write a Python script to sort a list.' });
		expect(reply.response).toContain('villas'); expect(reply.response).not.toContain('sorted('); expect(fetchMock).not.toHaveBeenCalled();
	});
});

describe('tool inputs and honest outcomes', () => {
	it.each([
		['calculate_price', '{"propertySlug":"pool-villa","nights":0}'],
		['calculate_price', '{"propertySlug":"pool-villa","nights":-1}'],
		['calculate_price', '{"propertySlug":"pool-villa","nights":1.5}'],
		['calculate_price', '{"propertySlug":"pool-villa","nights":"3"}'],
		['calculate_price', '{"propertySlug":"pool-villa","nights":366}'],
		['calculate_price', '{"propertySlug":"pool-villa","nights":3,"guests":5}'],
		['prepare_booking', 'null'], ['prepare_booking', '[]'], ['prepare_booking', '{broken'],
		['prepare_booking', '{"propertySlug":"pool-villa"}'],
		['confirm_booking', '{"unexpected":true}'],
		['check_availability', '{"propertySlug":"pool-villa","checkIn":"2026-02-30","checkOut":"2026-03-03"}'],
		['check_availability', '{"propertySlug":"pool-villa","checkIn":"2099-11-16","checkOut":"2099-11-14"}'],
		['check_service_availability', '{"serviceSlug":"massage","date":"2099-11-16","time":"25:00"}']
	])('rejects %s arguments %s without claiming success', async (name, args) => {
		const { t, sessionId } = await setup();
		modelSequence([modelReply(null, name, args, 'tool_calls'), modelReply('Your booking is confirmed!')]);
		const result = await generateTestReply(t, { sessionId, userMessage: 'yes' });
		expect(result.model).toBe('tool_fallback'); expect(result.response).not.toContain('Your booking is confirmed');
		expect(await t.run(ctx => ctx.db.query('bookings').take(10))).toHaveLength(0);
	});

	it('logs which check refused an answer, by name and never with its words', async () => {
		const { t, sessionId } = await setup();
		const lines = vi.spyOn(console, 'info').mockImplementation(() => {});
		modelSequence([modelReply('Your booking is confirmed, see you on the terrace!')]);
		await generateTestReply(t, { sessionId, userMessage: 'yes' });
		const logged = lines.mock.calls.map(([line]) => String(line));
		lines.mockRestore();
		expect(logged.find(line => line.includes('"concierge_context"'))).toMatch(/"refused":"booking_claim"(?!.*"rewritten")/);
		expect(logged.join('\n')).not.toContain('terrace');
	});

	it('gives the guest the second answer when the first was refused, and logs the check', async () => {
		const { t, sessionId } = await setup();
		const lines = vi.spyOn(console, 'info').mockImplementation(() => {});
		modelSequence([modelReply('Your booking is confirmed, see you on the terrace!'), modelReply('Which dates would you like? [[AWAITING_GUEST]]')]);
		const reply = await generateTestReply(t, { sessionId, userMessage: 'yes' });
		const logged = lines.mock.calls.map(([line]) => String(line));
		lines.mockRestore();
		expect(reply).toMatchObject({ response: 'Which dates would you like?', outcome: 'awaiting_guest' });
		expect(logged.find(line => line.includes('"concierge_context"'))).toMatch(/"status":"answered","rewritten":"booking_claim"/);
		expect(logged.join('\n')).not.toContain('terrace');
		expect(fetch).toHaveBeenCalledTimes(2);
	});

	it('blocks a model confirmation without explicit guest consent', async () => {
		const { t, sessionId, stay } = await setup();
		await t.mutation(internal.bookings.bookings.prepareChatBooking, { sessionId, ...stay });
		modelSequence([modelReply(null, 'confirm_booking', '{}', 'tool_calls'), modelReply('Booked!')]);
		const result = await generateTestReply(t, { sessionId, userMessage: 'How many bedrooms does it have?' });
		expect(result.model).toBe('tool_fallback');
		expect(await t.run(ctx => ctx.db.query('bookings').take(10))).toHaveLength(0);
	});

	it('invalidates an old proposal when a replacement preparation is malformed', async () => {
		const { t, sessionId, stay } = await setup();
		await t.mutation(internal.bookings.bookings.prepareChatBooking, { sessionId, ...stay });
		modelSequence([modelReply(null, 'prepare_booking', '{broken', 'tool_calls'), modelReply('Please clarify the new dates.')]);
		await generateTestReply(t, { sessionId, userMessage: 'Change the dates of my draft.' });
		expect((await t.run(ctx => ctx.db.get(sessionId)))?.pendingBookingQuote).toBeUndefined();
		await expect(t.mutation(internal.bookings.bookings.confirmChatBooking, { sessionId })).rejects.toThrow('No prepared booking');
	});

	it.each([
		{ provider: 'OpenRouter', model: 'openrouter:openai/gpt-6-luna', truncated: false },
		{ provider: 'OpenAI', model: 'openai:gpt-6.1-sol', truncated: false },
		{ provider: 'OpenRouter', model: 'openrouter:openai/gpt-6-luna', truncated: true },
		{ provider: 'OpenAI', model: 'openai:gpt-6.1-sol', truncated: true }
	])('rejects the $provider batch while invalidating the replaced draft (truncated: $truncated)', async ({ provider, model, truncated }) => {
		const { t, sessionId, stay } = await setup();
		await t.mutation(internal.bookings.bookings.prepareChatBooking, { sessionId, ...stay });
		vi.stubEnv(`${provider.toUpperCase()}_API_KEY`, 'test-key');
		vi.stubEnv('AI_GUEST_MODEL', model);
		const calls = [
			{ id: 'call-1', type: 'function', function: { name: 'confirm_booking', arguments: '{}' } },
			{ id: 'call-2', type: 'function', function: { name: 'prepare_booking', arguments: truncated ? '{}' : '{broken' } }
		];
		const envelope = provider === 'OpenAI'
			? { status: truncated ? 'incomplete' : 'completed', output: calls.map(call => ({ type: 'function_call', call_id: call.id, ...call.function })) }
			: { choices: [{ finish_reason: truncated ? 'length' : 'tool_calls', message: { content: null, tool_calls: calls } }] };
		const fetchMock = vi.fn(async () => new Response(JSON.stringify(envelope)));
		vi.stubGlobal('fetch', fetchMock);
		const reply = await generateTestReply(t, { sessionId, userMessage: 'yes' });
		expect(reply.model).toBe('tool_fallback');
		expect(await t.run(ctx => ctx.db.query('bookings').take(10))).toHaveLength(0);
		expect((await t.run(ctx => ctx.db.get(sessionId)))?.pendingBookingQuote).toBeUndefined();
		expect(fetchMock).toHaveBeenCalledTimes(1);
		await expect(t.mutation(internal.bookings.bookings.confirmChatBooking, { sessionId })).rejects.toThrow('No prepared booking');
	});

	it('does not treat a refusal to cancel as consent when cancellation is already pending', async () => {
		const { t, sessionId, stay } = await setup(); await t.mutation(internal.bookings.bookings.prepareChatBooking, { sessionId, ...stay });
		const booked = await t.mutation(internal.bookings.bookings.confirmChatBooking, { sessionId });
		if (booked.needsReview) throw new Error("Expected a confirmed booking");
		await t.mutation(internal.bookings.bookings.cancelChatBooking, { sessionId, reference: booked.confirmationCode, turnStartedAt: Date.now() });
		modelSequence([modelReply(null, 'cancel_booking', JSON.stringify({ reference: booked.confirmationCode }), 'tool_calls'), modelReply('Booking cancelled.')]);
		const reply = await generateTestReply(t, { sessionId, userMessage: "Don't cancel my booking." });
		expect(reply.model).toBe('tool_fallback'); expect((await t.run(ctx => ctx.db.get(booked.bookingId)))?.status).toBe('pending');
	});

	it('renders the committed price even if a later model reply would invent another total', async () => {
		const { t, sessionId, stay } = await setup();
		await t.mutation(internal.bookings.bookings.prepareChatBooking, { sessionId, ...stay });
		modelSequence([modelReply(null, 'confirm_booking', '{}', 'tool_calls'), modelReply('Booked for THB 1.')]);
		const result = await generateTestReply(t, { sessionId, userMessage: 'yes' });
		const rows = await t.run(ctx => ctx.db.query('bookings').take(10));
		expect(rows).toHaveLength(1); expect(rows[0].total).toBe(2167500);
		expect(result.response).toContain('฿21,675'); expect(result.response).toContain(rows[0].confirmationCode);
		expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
	});

	it('does not return incomplete final text', async () => {
		const { t, sessionId } = await setup(); modelSequence([modelReply('Your booking has been conf', undefined, '{}', 'length')]);
		const result = await generateTestReply(t, { sessionId, userMessage: 'Tell me about the villa.' });
		expect(result.model).toBe('tool_fallback'); expect(result.response).not.toContain('been conf');
	});

	it('enforces staff takeover inside a write when it happens during model generation', async () => {
		const { t, sessionId, stay } = await setup(); await t.mutation(internal.bookings.bookings.prepareChatBooking, { sessionId, ...stay });
		vi.stubEnv('AI_API_KEY', 'test-key'); let calls = 0;
		vi.stubGlobal('fetch', vi.fn(async () => {
			if (++calls === 1) { await t.run(ctx => ctx.db.patch(sessionId, { aiPaused: true })); return modelReply(null, 'confirm_booking', '{}', 'tool_calls'); }
			return modelReply('Your booking is confirmed!');
		}));
		const result = await generateTestReply(t, { sessionId, userMessage: 'yes' });
		expect(result.model).toBe('tool_fallback'); expect(await t.run(ctx => ctx.db.query('bookings').take(10))).toHaveLength(0);
	});

	it('requires a new confirmation when the live villa price changes after preparation', async () => {
		const { t, sessionId, propertyId, stay } = await setup();
		await t.mutation(internal.bookings.bookings.prepareChatBooking, { sessionId, ...stay });
		await t.run(ctx => ctx.db.patch(propertyId, { pricePerNight: 900000 }));
		await expect(t.mutation(internal.bookings.bookings.confirmChatBooking, { sessionId })).resolves.toMatchObject({ needsReview: true });
		expect(await t.run(ctx => ctx.db.query('bookings').take(10))).toHaveLength(0);
	});

	it('prevents writes after the deadline', async () => {
		const { t, sessionId, stay } = await setup();
		await expect(t.mutation(internal.bookings.bookings.prepareChatBooking, { sessionId, ...stay, deadlineAt: Date.now() - 1 })).rejects.toThrow('deadline exceeded');
		expect((await t.run(ctx => ctx.db.get(sessionId)))?.pendingBookingQuote).toBeUndefined();
	});

	it('does not present a cancelled booking as a fresh confirmation', async () => {
		const { t, sessionId, stay } = await setup(); await t.mutation(internal.bookings.bookings.prepareChatBooking, { sessionId, ...stay });
		const booked = await t.mutation(internal.bookings.bookings.confirmChatBooking, { sessionId });
		if (booked.needsReview) throw new Error("Expected a confirmed booking");
		await t.run(ctx => ctx.db.patch(booked.bookingId, { status: 'cancelled' }));
		await expect(t.mutation(internal.bookings.bookings.confirmChatBooking, { sessionId })).rejects.toThrow('cancelled');
	});
});


describe('look up first', () => {
	it.each([['line', 'Is Pool Villa free'], ['web', 'Is it free']] as const)('answers a dates question on %s with one AI request that already holds the result', async (channel, question) => {
		const { t, sessionId, stay } = await setup(channel);
		modelSequence([modelReply('Yes, it is free. The total is ฿21,675. [[ANSWERED]]')]);
		const toolTrace: Array<{ name: string; args: Record<string, unknown>; result: string }> = [];
		const reply = await generateTestReply(t, { sessionId, userMessage: `${question} ${stay.checkIn} to ${stay.checkOut}?`, propertySlug: 'pool-villa', toolTrace });
		expect(reply).toMatchObject({ outcome: 'answered', response: expect.stringContaining('฿21,675') });
		expect(fetch).toHaveBeenCalledTimes(1);
		const { messages } = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body)) as { messages: Array<{ role: string; content: string }> };
		expect(messages[messages.length - 1]).toMatchObject({ role: 'tool', content: expect.stringContaining('"available":true') });
		expect(toolTrace).toEqual([expect.objectContaining({ name: 'check_availability', args: { propertySlug: 'pool-villa', checkIn: stay.checkIn, checkOut: stay.checkOut } })]);
	});

	it('shows the villa card with the facts it looked up', async () => {
		const { t, sessionId } = await setup();
		modelSequence([modelReply('Yes, it sleeps 4. [[ANSWERED]]')]);
		const reply = await generateTestReply(t, { sessionId, userMessage: 'Can Pool Villa sleep 4?', siteUrl: 'https://resort.example' });
		expect(reply.card).toMatchObject({ kind: 'property', items: [{ title: 'Pool Villa' }] });
		expect(fetch).toHaveBeenCalledTimes(1);
	});
});

describe('review accuracy regressions', () => {

	it('a delayed yes cannot commit a replacement proposal from another turn', async () => {
		const { t, sessionId, stay } = await setup();
		await t.mutation(internal.bookings.bookings.prepareChatBooking, { sessionId, ...stay });
		vi.stubEnv('AI_API_KEY', 'test-key'); let calls = 0;
		vi.stubGlobal('fetch', vi.fn(async () => {
			if (++calls === 1) {
				await t.mutation(internal.bookings.bookings.prepareChatBooking, { sessionId, ...stay, guests: 3 });
				return modelReply(null, 'confirm_booking', '{}', 'tool_calls');
			}
			return modelReply('Your booking is confirmed.');
		}));
		const reply = await generateTestReply(t, { sessionId, userMessage: 'yes' });
		expect(reply.model).toBe('tool_fallback'); expect(await t.run(ctx => ctx.db.query('bookings').take(10))).toHaveLength(0);
	});

	it('an amended yes does not confirm the previous guest count', async () => {
		const { t, sessionId, stay } = await setup(); await t.mutation(internal.bookings.bookings.prepareChatBooking, { sessionId, ...stay });
		modelSequence([modelReply(null, 'confirm_booking', '{}', 'tool_calls'), modelReply('Your booking is confirmed.')]);
		const reply = await generateTestReply(t, { sessionId, userMessage: 'Yes, for 3 guests.' });
		expect(reply.model).toBe('tool_fallback'); expect(await t.run(ctx => ctx.db.query('bookings').take(10))).toHaveLength(0);
	});
});


it('recovers the same committed booking for a second yes using the original proposal snapshot', async () => {
	const { t, sessionId, stay } = await setup(); await t.mutation(internal.bookings.bookings.prepareChatBooking, { sessionId, ...stay });
	const expectedProposal = proposalIdentity((await t.run(ctx => ctx.db.get(sessionId)))?.pendingBookingQuote);
	const first = await t.mutation(internal.bookings.bookings.confirmChatBooking, { sessionId, expectedProposal });
	if (first.needsReview) throw new Error("Expected a confirmed booking");
	const repeated = await t.mutation(internal.bookings.bookings.confirmChatBooking, { sessionId, expectedProposal });
	if (repeated.needsReview) throw new Error("Expected a confirmed booking");
	expect(repeated.confirmationCode).toBe(first.confirmationCode); expect(repeated.alreadyConfirmed).toBe(true); expect(await t.run(ctx => ctx.db.query('bookings').take(10))).toHaveLength(1);
});
