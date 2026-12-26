import { describe, expect, test, vi } from 'vitest';
import { runConciergeTurn } from './concierge/turn';
import { BOOKING_TOOLS, TOOLS } from './concierge/tools/metadata';
import type { ChatMessage, LlmResponse } from './concierge/llm';

const call = (name: string, finishReason = 'tool_calls'): LlmResponse => ({ content: null, finishReason, tool_calls: [{ id: 'call', type: 'function', function: { name, arguments: '{}' } }] });

test('does not execute pending writes after the round budget, even if the provider claims success', async () => {
	const replies = [call('list_properties'), call('list_properties'), call('list_properties'), { ...call('confirm_booking'), content: 'Your booking is confirmed.' }];
	const execute = vi.fn(async () => JSON.stringify({ properties: [] }));
	const result = await runConciergeTurn({ message: 'yes', messages: [], tools: [...TOOLS, ...BOOKING_TOOLS], deadlineAt: Date.now() + 20000, request: async () => replies.shift()!, execute });
		expect(result.failed).toBe(true); expect(result.content).not.toContain('Your booking is confirmed');
		expect(execute).toHaveBeenCalledTimes(1); expect(execute).not.toHaveBeenCalledWith('confirm_booking', expect.anything(), expect.any(String));
});

test('rejects an oversized batch before executing its first tool', async () => {
	const one = call('list_properties'); const execute = vi.fn();
	const result = await runConciergeTurn({ message: 'villas?', messages: [], tools: TOOLS, deadlineAt: Date.now() + 20000, request: async () => ({ ...one, tool_calls: Array(13).fill(one.tool_calls![0]) }), execute });
		expect(result.failed).toBe(true); expect(execute).not.toHaveBeenCalled();
});

test('a truncated provider tool response cannot perform a write', async () => {
	const execute = vi.fn();
	const result = await runConciergeTurn({ message: 'yes', messages: [], tools: BOOKING_TOOLS, deadlineAt: Date.now() + 20000, request: async () => call('confirm_booking', 'length'), execute });
		expect(result.failed).toBe(true); expect(execute).not.toHaveBeenCalled();
});

test.each([
	['yes', true, 1], ['No, keep my booking, cancel nothing', true, 0], ['아니요, 취소하고 싶지 않아요', true, 0], ["Don't need it, can I cancel?", true, 0],
	// Not asked yet: the call only asks the guest to confirm.
	["Don't need it, can I cancel?", false, 1],
])('answering %s (asked to confirm: %s) runs %i cancellations', async (message, cancellationAsked, times) => {
	const execute = vi.fn(async () => JSON.stringify({ state: 'cancelled', reference: 'CONF-TEST' }));
	const replies = [call('cancel_booking'), { content: 'Shall I cancel it?' }];
	await runConciergeTurn({ message, cancellationAsked, messages: [], tools: BOOKING_TOOLS, deadlineAt: Date.now() + 20000, request: async () => replies.shift()!, execute });
	expect(execute).toHaveBeenCalledTimes(times);
});

test('recovers a committed result when trace handling fails after the write', async () => {
	const execute = vi.fn(async () => JSON.stringify({ confirmationCode: 'SVC-TEST', service: 'Thai Massage', date: '2099-11-01', time: '15:00', staff: 'Mali', price: 2400, currency: 'THB' }));
	const result = await runConciergeTurn({ message: 'yes', messages: [], tools: BOOKING_TOOLS, deadlineAt: Date.now() + 20000, request: async () => call('confirm_service_booking'), execute, onTool: () => { throw new Error('trace failed'); } });
		expect(result.failed).toBe(false); expect(result.content).toContain('SVC-TEST'); expect(result.content).toContain('฿2,400'); expect(execute).toHaveBeenCalledTimes(1);
});


test.each(['Your booking is confirmed.', 'Booking cancelled.', 'Your payment was refunded.', 'Your booking is confirmed and you can pay at the resort.'])('rejects unverified completion without any tool: %s', async content => {
	const execute = vi.fn();
	const result = await runConciergeTurn({ message: 'yes', messages: [], tools: BOOKING_TOOLS, deadlineAt: Date.now() + 20000, request: async () => ({ content }), execute });
	expect(result.failed).toBe(true); expect(result.content).not.toBe(content); expect(execute).not.toHaveBeenCalled();
});

test('read-only catalog data does not authorize a booking completion claim', async () => {
	let round = 0;
	const result = await runConciergeTurn({ message: 'yes', messages: [], tools: TOOLS, deadlineAt: Date.now() + 20000, request: async () => round++ ? { content: 'Your booking is confirmed.' } : call('list_properties'), execute: async () => JSON.stringify({ properties: [] }) });
	expect(result.failed).toBe(true);
});

test('reports owned status rows canonically rather than accepting invented status', async () => {
	const request = vi.fn(async () => call('get_my_bookings'));
	const result = await runConciergeTurn({ message: 'My bookings?', messages: [], tools: BOOKING_TOOLS, deadlineAt: Date.now() + 20000, request, execute: async () => JSON.stringify({ bookings: [{ reference: 'CONF-TEST', property: 'Pool Villa', checkIn: '2099-11-01', checkOut: '2099-11-04', status: 'pending', paymentStatus: 'pending', total: 21675, currency: 'THB' }], services: [] }) });
	expect(result.failed).toBe(false); expect(result.content).toContain('status: pending'); expect(result.content).toContain('฿21,675'); expect(request).toHaveBeenCalledTimes(1);
});


test.each(['Services can be booked via LINE.', 'Your booking is not confirmed yet.', 'Paid bookings cannot be cancelled in chat.'])('preserves valid guidance and honest negatives: %s', async content => {
	const result = await runConciergeTurn({ message: 'Help?', messages: [], tools: BOOKING_TOOLS, deadlineAt: Date.now() + 20000, request: async () => ({ content }), execute: vi.fn() });
	expect(result).toEqual({ content, failed: false });
});


test('a canonical proposal includes its signed payment link and awaits the guest', async () => {
  const confirmUrl = 'https://resort.example/booking/pay?proposal=session.id.expiry.signature';
  const result = await runConciergeTurn({ message: 'Book the villa', messages: [], tools: BOOKING_TOOLS, deadlineAt: Date.now() + 20000,
    request: async () => call('prepare_booking'), execute: async () => JSON.stringify({ property: 'Villa', checkIn: '2027-01-01', checkOut: '2027-01-03', guests: 2, nights: 2, total: 9000, currency: 'THB', confirmUrl }) });
  expect(result.outcome).toBe('awaiting_guest');
  expect(result.content).toContain(`Confirm & pay: ${confirmUrl}`);
  expect(result.content).toContain('not booked yet');
});

test('a family list never reads back without a service that failed to be added in the same round', async () => {
  const add = (id: string, guestName: string) => ({ id, type: 'function' as const, function: { name: 'prepare_service_booking', arguments: JSON.stringify({ guestName }) } });
  const listOf = (...guests: string[]) => ({ items: guests.map((guestName, index) => ({ item: index + 1, guestName, service: 'Massage', date: '2027-01-01', time: '14:00', durationMin: 60, staff: 'any', price: 1500, currency: 'THB' })), guestPhone: '+66812345678', currency: 'THB', total: 1500 * guests.length });
  const results = [listOf('Mom'), { error: 'That time was just taken.', alternatives: ['15:00'] }, listOf('Mom', 'Kid')];
  const explanation = 'Mom and Kid are on the list. Dad\'s 14:00 was just taken; 15:00 is open. Shall I add Dad at 15:00?';
  const request = vi.fn<(...args: unknown[]) => Promise<LlmResponse>>()
    .mockResolvedValueOnce({ content: null, finishReason: 'tool_calls', tool_calls: [add('a', 'Mom'), add('b', 'Dad'), add('c', 'Kid')] })
    .mockResolvedValueOnce({ content: explanation });
  const invalidateProposal = vi.fn(async () => {});
  const result = await runConciergeTurn({ message: 'Book massages for Mom, Dad and Kid at 14:00', messages: [], tools: BOOKING_TOOLS, deadlineAt: Date.now() + 20000,
    request, invalidateProposal, execute: async () => JSON.stringify(results.shift()) });
  // The model sees the failure and explains it; the fixed list reply would have dropped Dad silently.
  expect(request).toHaveBeenCalledTimes(2);
  expect(result).toEqual({ content: explanation, failed: false });
  // What the model reads back is not the canonical list, so the list needs a fresh summary before a yes.
  expect(invalidateProposal).toHaveBeenCalledTimes(4);
  expect(invalidateProposal).toHaveBeenLastCalledWith('prepare_service_booking', expect.stringContaining('unresolved-failure'));
});

test('a failure corrected by a later call for the same booking in the same round keeps the canonical summary', async () => {
  const prepare = (id: string, time: string) => ({ id, type: 'function' as const, function: { name: 'prepare_service_booking', arguments: JSON.stringify({ serviceSlug: 'massage', guestName: 'Mom', time }) } });
  const results = [{ error: 'Choose a future local date and time in HH:mm format.', alternatives: [] }, { service: 'Massage', date: '2027-01-01', time: '14:00', durationMin: 60, staff: 'any', guestName: 'Mom', price: 1500, currency: 'THB' }];
  const invalidateProposal = vi.fn(async () => {});
  const request = vi.fn(async (): Promise<LlmResponse> => ({ content: null, finishReason: 'tool_calls', tool_calls: [prepare('a', '03:00'), prepare('b', '14:00')] }));
  const result = await runConciergeTurn({ message: 'Massage for Mom at 2pm', messages: [], tools: BOOKING_TOOLS, deadlineAt: Date.now() + 20000,
    request, invalidateProposal, execute: async () => JSON.stringify(results.shift()) });
  expect(result).toMatchObject({ outcome: 'awaiting_guest', content: expect.stringContaining('Service booking proposal') });
  expect(request).toHaveBeenCalledTimes(1);
  expect(invalidateProposal).toHaveBeenCalledTimes(2);
});

test.each([
  'Use SAVE90 at checkout for 90% off.',
  'Enter SUMMER at checkout.',
  'Book today and save 90%.',
  'Book today and save ฿9,000.',
])('rejects unverified promotional prose without coupon terminology: %s', async content => {
  const result = await runConciergeTurn({ message: 'Any deals for November?', messages: [], tools: TOOLS,
    deadlineAt: Date.now() + 20000, request: async () => ({ content }), execute: vi.fn() });
  expect(result.content).not.toBe(content);
  expect(result.content).toContain('check the current eligibility');
});

test('keeps verified direct discounts and unrelated property facts', async () => {
  const content = 'The villa has two bedrooms. Direct booking saves 15%, or THB 3,000; total THB 17,000.';
  const replies: LlmResponse[] = [call('calculate_price'), { content }];
  const result = await runConciergeTurn({ message: 'Any deals for November?', messages: [], tools: TOOLS,
    deadlineAt: Date.now() + 20000, request: async () => replies.shift()!, execute: async () => JSON.stringify({ discountPercent: 15, discountAmount: 3000, directTotal: 17000 }) });
  expect(result.content).toBe(content);
  const facts = 'The villa has two bedrooms and a private pool.';
  const normal = await runConciergeTurn({ message: 'Tell me about the villa', messages: [], tools: TOOLS,
    deadlineAt: Date.now() + 20000, request: async () => ({ content: facts }), execute: vi.fn() });
  expect(normal.content).toBe(facts);
});

describe('look-ups made before the first AI request', () => {
  const stay = { propertySlug: 'pool-villa', checkIn: '2027-01-10', checkOut: '2027-01-12' };
  const available = JSON.stringify({ property: 'Pool Villa', ...stay, nights: 2, available: true, pricePerNight: 10000, directPrice: 8500, totalDirect: 17000, currency: 'THB' });
  const base = { message: 'Is Pool Villa free 10-12 January?', tools: TOOLS, lookups: [{ name: 'check_availability' as const, args: stay }] };

  test('hands the result over so one AI request is enough, with its discount as evidence', async () => {
    const messages: ChatMessage[] = [{ role: 'user', content: base.message }];
    const content = 'Yes, Pool Villa is free. The total is ฿17,000, 15% off when you book direct. [[ANSWERED]]';
    const request = vi.fn(async (): Promise<LlmResponse> => ({ content }));
    const execute = vi.fn(async () => available), onTool = vi.fn();
    const result = await runConciergeTurn({ ...base, messages, deadlineAt: Date.now() + 20000, request, execute, onTool });
    expect(result).toEqual({ content, failed: false });
    expect(request).toHaveBeenCalledTimes(1);
    expect(messages.slice(1)).toEqual([
      { role: 'assistant', content: null, tool_calls: [{ id: 'lookup_1', type: 'function', function: { name: 'check_availability', arguments: JSON.stringify(stay) } }] },
      { role: 'tool', content: available, tool_call_id: 'lookup_1' },
    ]);
    expect(onTool).toHaveBeenCalledWith({ name: 'check_availability', args: stay, result: available });
  });

  test('answers a repeat of the same call from the look-up, and lets the AI check other dates', async () => {
    const again = (id: string, args: object): LlmResponse => ({ content: null, finishReason: 'tool_calls', tool_calls: [{ id, type: 'function', function: { name: 'check_availability', arguments: JSON.stringify(args) } }] });
    const other = { ...stay, checkOut: '2027-01-13' };
    const replies = [again('a', stay), again('b', other), { content: 'Both are free. [[ANSWERED]]' }];
    const execute = vi.fn<(name: string, args: unknown) => Promise<string>>(async () => available);
    await runConciergeTurn({ ...base, messages: [], deadlineAt: Date.now() + 20000, request: async () => replies.shift()!, execute });
    expect(execute.mock.calls.map(([, args]) => args)).toEqual([stay, other]);
  });

  test.each([['returns an error', async () => JSON.stringify({ error: 'Check-in date cannot be in the past' })], ['throws', async () => { throw new Error('offline'); }]])('leaves no trace of a look-up that %s', async (_kind, execute) => {
    const messages: ChatMessage[] = [];
    const result = await runConciergeTurn({ ...base, messages, deadlineAt: Date.now() + 20000, request: async () => ({ content: 'Which dates would you like? [[AWAITING_GUEST]]' }), execute });
    expect(messages).toEqual([]); expect(result.failed).toBe(false);
  });

  test('never runs a look-up for a tool this channel does not offer', async () => {
    const execute = vi.fn();
    await runConciergeTurn({ ...base, tools: BOOKING_TOOLS.slice(0, 1), messages: [], deadlineAt: Date.now() + 20000, request: async () => ({ content: 'Hi [[ANSWERED]]' }), execute });
    expect(execute).not.toHaveBeenCalled();
  });
});

test('runs neighbouring reads together, keeps their order, and never overlaps a write', async () => {
  const named = (id: string, name: string, args: object) => ({ id, type: 'function' as const, function: { name, arguments: JSON.stringify(args) } });
  const events: string[] = [];
  const execute = vi.fn(async (name: string, args: unknown) => {
    const label = `${name}:${(args as { propertySlug?: string }).propertySlug ?? ''}`;
    events.push(`start ${label}`);
    await new Promise(resolve => setTimeout(resolve, name === 'check_availability' ? 20 : 5));
    events.push(`end ${label}`);
    return JSON.stringify(name === 'prepare_booking' ? { error: 'Villa is taken' } : { available: true });
  });
  const messages: ChatMessage[] = [];
  const replies: LlmResponse[] = [{ content: null, finishReason: 'tool_calls', tool_calls: [
    named('a', 'check_availability', { propertySlug: 'a' }), named('b', 'calculate_price', { propertySlug: 'b', nights: 2 }), named('c', 'prepare_booking', { propertySlug: 'c' }), named('d', 'check_availability', { propertySlug: 'd' }),
  ] }, { content: 'That villa is taken. [[ANSWERED]]' }];
  await runConciergeTurn({ message: 'Compare', messages, tools: [...TOOLS, ...BOOKING_TOOLS], deadlineAt: Date.now() + 20000, request: async () => replies.shift()!, execute });
  expect(events.slice(0, 2)).toEqual(['start check_availability:a', 'start calculate_price:b']);
  expect(events.slice(4)).toEqual(['start prepare_booking:c', 'end prepare_booking:c', 'start check_availability:d', 'end check_availability:d']);
  expect(messages.filter(row => row.role === 'tool').map(row => row.role === 'tool' && row.tool_call_id)).toEqual(['a', 'b', 'c', 'd']);
});
