import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InvalidAiResponseError, type ChatMessage, type LlmResponse, type ToolDef } from '../../convex/concierge/llm';
import { runAssistantLoop } from '../../convex/concierge/staffAssistantLoop';
import { assistantToolsFor } from '../../convex/concierge/staffTasks/tools';
import { BOOKING_TOOLS, TOOLS } from '../../convex/concierge/tools/metadata';
import { runConciergeTurn } from '../../convex/concierge/turn';
import { staffCapabilities } from '../../convex/shared/staffTypes';
import { FALSE_CLAIMS, ORDINARY, ORDINARY_TIMES } from './claim-sentences';

/**
 * Both AI loops, driven by a scripted model, for every way a turn can end. Each test reads as the turn's own record: what
 * the model was sent (only what is new since the call before), which tools started and ended in what order, and the result.
 * Time stands still except where a step says how long it takes.
 */

const START = Date.UTC(2026, 11, 27, 3);
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(START); });
afterEach(() => { vi.useRealTimers(); });

type Call = [name: string, args?: Record<string, unknown> | string, id?: string];
/** One answer of the model: words, calls, or an error it throws; `takes` moves the clock while it is asked. */
type Step = { says?: string; calls?: Call[]; ends?: string; throws?: Error; takes?: number; items?: Record<string, unknown>[] };
type Done = { result?: unknown; throws?: string; takes?: number };

const answerOf = ({ says, calls, ends, items }: Step): LlmResponse => ({
  content: says ?? null, finishReason: ends ?? (calls ? 'tool_use' : 'end_turn'), ...(items ? { providerItems: items } : {}),
  ...(calls ? { tool_calls: calls.map(([name, args = {}, id], at) => ({ id: id ?? `c${at + 1}`, type: 'function', function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) } })) } : {}),
});

const shown = (message: ChatMessage) => {
  if (message.role === 'tool') return `result ${message.tool_call_id} ${message.content}`;
  if (message.role !== 'assistant') return `${message.role}: ${message.content.split(/[;.]/)[0]}`;
  const calls = message.tool_calls?.map(call => `${call.id} ${call.function.name}${call.function.arguments}`).join(', ');
  return `model: ${message.content ?? '-'}${calls ? ` [${calls}]` : ''}${message.providerItems ? ` +${message.providerItems.length} own blocks` : ''}`;
};

/** The model's side of a turn: answers the script in order and records every request. */
function scripted(script: Step[], log: string[]) {
  let sent: ChatMessage[] = [];
  const left = [...script];
  return async (messages: ChatMessage[], offered: ToolDef[], timeoutMs: number): Promise<LlmResponse> => {
    // A turn only ever adds to what it already sent; the provider refuses anything else.
    expect(messages.slice(0, sent.length)).toEqual(sent);
    log.push(`ask, ${offered.length ? 'tools' : 'no tools'}, ${timeoutMs / 1000} s`, ...messages.slice(sent.length).map(message => `  ${shown(message)}`));
    sent = structuredClone(messages);
    const step = left.shift();
    if (!step) throw new Error('The script is over');
    if (step.takes) vi.setSystemTime(Date.now() + step.takes);
    if (step.throws) throw step.throws;
    return answerOf(step);
  };
}

/** The tools' side: the first scripted result per name, then the next; the last one stays. */
function tools(results: Record<string, Done | Done[]>, log: string[]) {
  const used = new Map<string, number>();
  let running = 0;
  return async (name: string, args: unknown, key?: string) => {
    const at = used.get(name) ?? 0;
    used.set(name, at + 1);
    const list = [results[name] ?? { result: { ok: true } }].flat();
    const done = list[Math.min(at, list.length - 1)];
    log.push(`start ${name}${JSON.stringify(args)}${key ? ` as ${key}` : ''}${running++ ? ' beside another' : ''}`);
    if (done.takes) vi.setSystemTime(Date.now() + done.takes);
    // A few turns of the event loop, so that calls running together show as such.
    for (let wait = 0; wait < 5; wait++) await Promise.resolve();
    running--;
    log.push(`end ${name}`);
    if (done.throws) throw new Error(done.throws);
    return done.result;
  };
}

describe('the guest loop', () => {
  type Options = Partial<Omit<Parameters<typeof runConciergeTurn>[0], 'request' | 'execute' | 'metrics'>> & { results?: Record<string, Done | Done[]>; seconds?: number };
  async function turn(message: string, script: Step[], { results = {}, seconds = 40, ...options }: Options = {}) {
    const log: string[] = [];
    const traced: string[] = [];
    const run = tools(results, log);
    const metrics: string[] = [];
    const result = await runConciergeTurn({
      message, messages: [{ role: 'system', content: 'Rules' }, { role: 'user', content: message }], tools: [...TOOLS, ...BOOKING_TOOLS], deadlineAt: Date.now() + seconds * 1000,
      request: scripted(script, log), execute: async (name, args, key) => JSON.stringify(await run(name, args, key)),
      onTool: ({ name, args, result: text }) => { traced.push(`${name}${JSON.stringify(args)} ${text}`); },
      invalidateProposal: async (name, key) => { log.push(`drop proposal ${name} as ${key}`); },
      metrics: { recordModelRequest: ms => { metrics.push(`model ${ms}`); }, recordTool: (name, ms, ok) => { metrics.push(`${name} ${ms} ${ok}`); } },
      ...options,
    });
    return { result, log, traced, metrics, asked: log.filter(line => line.startsWith('ask,')) };
  }
  const opening = (message: string) => ['  system: Rules', `  user: ${message}`];
  const stay = { property: 'Pool Villa', checkIn: '2027-01-01', checkOut: '2027-01-03', guests: 2, nights: 2, total: 9000, currency: 'THB' };
  /** The plain sentence instead of the AI's words, and the name of the check that kept those back. */
  const failed = (refused: string) => ({ content: expect.stringMatching(/^I could not verify/) as string, failed: true, refused });

  it('answer: one question, one reply', async () => {
    const { result, log, metrics } = await turn('Is there a pool?', [{ says: 'Yes, one by the sea.', takes: 900 }]);
    expect(result).toEqual({ content: 'Yes, one by the sea.', failed: false });
    expect(log).toEqual(['ask, tools, 15 s', ...opening('Is there a pool?')]);
    expect(metrics).toEqual(['model 900']);
  });

  it('two rounds: the reads of one answer run together, results go back in the order asked, a repeated read runs once', async () => {
    const { result, log, traced, metrics } = await turn('Which villas?', [
      { says: 'Let me look.', calls: [['list_properties', {}, 'a'], ['list_services', {}, 'b'], ['list_properties', {}, 'c']], items: [{ type: 'thinking' }] },
      { calls: [['list_properties', {}, 'd'], ['get_property_details', { slug: 'pool' }, 'e']] },
      { says: 'Two villas.' },
    ], { results: { list_properties: { result: { properties: [1] }, takes: 20 }, list_services: { result: { services: [2] } }, get_property_details: { result: { name: 'Pool' } } } });
    expect(result).toEqual({ content: 'Two villas.', failed: false });
    expect(log).toEqual([
      'ask, tools, 15 s', ...opening('Which villas?'),
      'start list_properties{} as [1,"a"]', 'start list_services{} as [1,"b"] beside another', 'end list_properties', 'end list_services',
      'ask, tools, 15 s', '  model: Let me look. [a list_properties{}, b list_services{}, c list_properties{}] +1 own blocks',
      '  result a {"properties":[1]}', '  result b {"services":[2]}', '  result c {"properties":[1]}',
      'start get_property_details{"slug":"pool"} as [2,"e"]', 'end get_property_details',
      'ask, tools, 15 s', '  model: - [d list_properties{}, e get_property_details{"slug":"pool"}]', '  result d {"properties":[1]}', '  result e {"name":"Pool"}',
    ]);
    expect(traced).toEqual([
      'list_properties{} {"properties":[1]}', 'list_services{} {"services":[2]}', 'list_properties{} {"properties":[1]}', 'list_properties{} {"properties":[1]}', 'get_property_details{"slug":"pool"} {"name":"Pool"}',
    ]);
    expect(metrics.map(line => line.replace(/ \d+/, ''))).toEqual(['model', 'list_properties true', 'list_services true', 'list_properties true', 'model', 'list_properties true', 'get_property_details true', 'model']);
  });

  it('a failed read is asked again, and what was read before a write is read again after it', async () => {
    const { log } = await turn('Any news?', [
      { calls: [['list_properties', {}, 'a']] },
      { calls: [['list_properties', {}, 'b'], ['prepare_booking', {}, 'w'], ['list_properties', {}, 'c']] },
      { says: 'Done.' },
    ], { results: { list_properties: [{ result: { error: 'busy' } }, { result: { properties: [] } }], prepare_booking: { result: { error: 'Taken' } } } });
    expect(log.filter(line => /^(start|end)/.test(line))).toEqual([
      'start list_properties{} as [1,"a"]', 'end list_properties',
      'start list_properties{} as [2,"b"]', 'end list_properties', 'start prepare_booking{} as [2,"w"]', 'end prepare_booking', 'start list_properties{} as [2,"c"]', 'end list_properties',
    ]);
  });

  it('card: a summary to confirm ends the turn without asking the model again', async () => {
    const { result, log, asked } = await turn('Book the villa', [{ calls: [['prepare_booking', { slug: 'pool' }, 'p']] }], { results: { prepare_booking: { result: stay } } });
    expect(result).toEqual({ content: expect.stringContaining('not booked yet'), failed: false, outcome: 'awaiting_guest' });
    expect(asked).toHaveLength(1);
    expect(log.slice(3, 5)).toEqual(['drop proposal prepare_booking as [1,"p"]', 'start prepare_booking{"slug":"pool"} as [1,"p"]']);
  });

  it('a finished booking has its own words, and nothing more is written in that turn', async () => {
    const { result, log, traced, asked } = await turn('yes', [{ says: 'Booked!', calls: [['confirm_service_booking', {}, 'y'], ['cancel_booking', {}, 'n']] }], {
      results: { confirm_service_booking: { result: { confirmationCode: 'SVC-1', service: 'Thai Massage', date: '2099-11-01', time: '15:00', staff: 'any', price: 2400, currency: 'THB' } } },
    });
    expect(result).toEqual({ content: expect.stringContaining('SVC-1'), failed: false, outcome: 'answered', committedTool: 'confirm_service_booking' });
    expect(asked).toHaveLength(1);
    expect(log.filter(line => line.startsWith('start'))).toEqual(['start confirm_service_booking{} as [1,"y"]']);
    expect(traced.at(-1)).toMatch(/^cancel_booking\{\} .*A transaction already completed in this turn/);
  });

  it('refused tool: an unknown one, a confirmation the guest did not give, and one in the same turn as its summary', async () => {
    const { result, log } = await turn('How much is it?', [
      { calls: [['drop_tables', {}, 'a'], ['confirm_booking', {}, 'b'], ['cancel_booking', {}, 'c']] }, { says: 'It is 9,000 baht.' },
    ]);
    expect(result).toEqual({ content: 'It is 9,000 baht.', failed: false });
    expect(log.filter(line => line.startsWith('start'))).toEqual([]);
    expect(log.filter(line => line.startsWith('  result')).map(line => (JSON.parse(line.slice(11)) as { error: unknown }).error)).toEqual([
      'Unknown function: drop_tables', 'Ask the guest to explicitly confirm the current summary first.', 'Ask the guest to confirm cancellation first.',
    ]);
    const both = await turn('yes', [{ calls: [['prepare_booking', {}, 'a'], ['confirm_booking', {}, 'b']] }, { says: 'Shall I book it?' }], { results: { prepare_booking: { result: { error: 'Taken' } } } });
    expect(both.log.filter(line => line.startsWith('start'))).toEqual(['start prepare_booking{} as [1,"a"]']);
    expect(both.traced[1]).toContain('Ask the guest to confirm the summary first');
  });

  it('bad arguments: the call is refused and the turn goes on; an old summary is dropped all the same', async () => {
    const { result, log, traced } = await turn('Which villas?', [{ calls: [['list_properties', '{"a": tr', 'a'], ['prepare_booking', '[]', 'b'], ['list_services', {}, 'c']] }, { says: 'Two villas.' }]);
    expect(result).toEqual({ content: 'Two villas.', failed: false });
    // How the call itself goes back is left open: the guest's provider refuses such an answer before the loop sees it.
    expect(log.slice(3).filter(line => !line.startsWith('  model'))).toEqual([
      'drop proposal prepare_booking as [1,"b"]', 'start list_services{} as [1,"c"]', 'end list_services',
      'ask, tools, 15 s', expect.stringContaining('  result a '), expect.stringContaining('  result b '), '  result c {"ok":true}',
    ]);
    expect(traced).toEqual([expect.stringMatching(/^list_properties\{\} .*TOOL_REJECTED/), expect.stringMatching(/^prepare_booking\{\} .*Tool arguments must be an object/), 'list_services{} {"ok":true}']);
  });

  it('a tool that throws is a refused result', async () => {
    const { result, log } = await turn('Which villas?', [{ calls: [['list_properties']] }, { says: 'I cannot see them now.' }], { results: { list_properties: { throws: 'database busy' } } });
    expect(result).toEqual({ content: 'I cannot see them now.', failed: false });
    expect(log.find(line => line.startsWith('  result'))).toContain('database busy');
  });

  it('out of budget: twelve tool calls in a turn, and never thirteen in one answer', async () => {
    const reads = (count: number, from: number): Call[] => Array.from({ length: count }, (_, at) => ['get_property_details', { slug: `v${from + at}` }, `r${from + at}`]);
    const { log, traced } = await turn('All villas?', [{ calls: reads(7, 1) }, { calls: reads(7, 8) }, { says: 'Here they are.' }]);
    expect(log.filter(line => line.startsWith('start'))).toHaveLength(12);
    expect(traced.map(line => line.includes('Tool call budget exceeded'))).toEqual([...Array<boolean>(12).fill(false), true, true]);
    const huge = await turn('All villas?', [{ calls: reads(13, 1) }]);
    expect(huge.result).toEqual(failed('too_many_tools'));
    expect(huge.log.filter(line => line.startsWith('start'))).toEqual([]);
  });

  it('out of rounds: a fourth answer may not run tools, and the fifth must be words', async () => {
    const read: Step = { calls: [['list_properties']] };
    const closing = 'system: Tool budget ended';
    const { result, log, asked } = await turn('Which villas?', [read, read, read, read, { says: 'Two villas.' }]);
    expect(result).toEqual({ content: 'Two villas.', failed: false });
    expect(asked).toEqual(['ask, tools, 15 s', 'ask, tools, 15 s', 'ask, tools, 15 s', 'ask, tools, 15 s', 'ask, no tools, 15 s']);
    expect(log.slice(-2)).toEqual(['ask, no tools, 15 s', `  ${closing}`]);
    expect((await turn('Which villas?', [read, read, read, { calls: [['confirm_booking']] }])).result).toEqual(failed('tools_after_limit'));
    expect((await turn('Which villas?', [read, read, read, read, read])).result).toEqual(failed('tools_after_limit'));
    // No words at all: asked once more, without tools.
    const empty = await turn('Which villas?', [{ says: ' ' }, { says: 'Two villas.' }]);
    expect(empty.asked).toEqual(['ask, tools, 15 s', 'ask, no tools, 15 s']);
    expect(empty.result).toEqual({ content: 'Two villas.', failed: false });
  });

  it('time-out: a call gets what is left, a late tool does not start, and the turn ends with the plain sentence', async () => {
    const { result, traced, asked } = await turn('Which villas?', [{ calls: [['list_properties', {}, 'a']], takes: 12_000 }, { calls: [['list_services', {}, 'b']], takes: 8_000 }], { seconds: 20 });
    expect(result).toEqual(failed('no_answer'));
    expect(asked).toEqual(['ask, tools, 15 s', 'ask, tools, 8 s']);
    expect(traced.at(-1)).toMatch(/^list_services\{\} .*AI turn deadline exceeded/);
    expect((await turn('Which villas?', [], { seconds: 0 })).log).toEqual([]);
  });

  it('provider error: the plain sentence; a summary the unusable answer meant to replace is dropped', async () => {
    const down = await turn('Which villas?', [{ throws: new Error('overloaded') }]);
    expect(down.result).toEqual(failed('no_answer'));
    expect(down.metrics).toEqual(['model 0']);
    const unusable = await turn('Book it', [{ throws: new InvalidAiResponseError(['prepare_booking', 'list_properties', 'prepare_nothing']) }]);
    expect(unusable.result).toEqual(failed('invalid_answer'));
    expect(unusable.log.slice(3)).toEqual(['drop proposal prepare_booking as [1,"invalid-response","prepare_booking"]']);
  });

  it('cut short: thrown away', async () => {
    expect((await turn('Which villas?', [{ says: 'Two vil', ends: 'length' }])).result).toEqual(failed('cut_short'));
    expect((await turn('Which villas?', [{ calls: [['list_properties']] }, { says: 'Two vil', ends: 'length' }])).result).toEqual(failed('cut_short'));
  });

  it('an offer nothing backs: written once more, then the app asks for the code itself; at once when the guest asked about a coupon', async () => {
    const offer = { says: 'Use coupon SUN10 for 10% off.' };
    const { result, log } = await turn('Which villas?', [offer, { says: 'Two villas.' }]);
    expect(result).toEqual({ content: 'Two villas.', failed: false, rewritten: 'offer_claim' });
    expect(log.at(-1)).toBe('  system: The guest did not get your last answer, because it named a discount, saving, offer or code that no look-up in this conversation has shown');
    const own = { content: expect.not.stringContaining('SUN10'), failed: false, outcome: 'awaiting_guest', refused: 'offer_claim' };
    const again = await turn('Which villas?', [offer, offer, { says: 'Two villas.' }]);
    expect(again.result).toEqual(own);
    expect(again.asked).toHaveLength(2);
    const asked = await turn('Do you have a coupon?', [offer, { says: 'Two villas.' }]);
    expect(asked.result).toEqual(own);
    expect(asked.asked).toHaveLength(1);
    expect((await turn('Which villas?', [offer, { says: 'Booked!' }])).result).toEqual(failed('booking_claim'));
  });

  it('a claim nothing backs: the AI writes its answer once more, told why, without tools, and the new answer is checked too', async () => {
    const { result, log } = await turn('Which villas?', [
      { calls: [['list_properties', {}, 'a']], takes: 2_000 },
      { says: 'Your villa is booked. It costs 9,000 baht.', items: [{ type: 'thinking' }, { type: 'text' }], takes: 3_000 },
      { says: 'It costs 9,000 baht.' },
    ], { seconds: 20 });
    expect(result).toEqual({ content: 'It costs 9,000 baht.', failed: false, rewritten: 'booking_claim' });
    expect(log.slice(-3)).toEqual([
      'ask, no tools, 15 s', '  model: Your villa is booked. It costs 9,000 baht. +2 own blocks', '  system: The guest did not get your last answer, because it can be read as saying that something was done',
    ]);
    // Also after the last question, the one that already had no tools.
    const read = { calls: [['list_properties', {}, 'r'] as Call] };
    expect((await turn('Which villas?', [read, read, read, read, { says: 'Booked!' }, { says: 'Two villas.' }])).result).toEqual({ content: 'Two villas.', failed: false, rewritten: 'booking_claim' });
  });

  it('a second claim, no time for a second answer, or none that can be used: a person, and the AI is not asked a third time', async () => {
    const claim = { says: 'Your booking is confirmed.' };
    const again = await turn('Which villas?', [claim, claim, { says: 'Two villas.' }]);
    expect(again.result).toEqual(failed('booking_claim'));
    expect(again.asked).toEqual(['ask, tools, 15 s', 'ask, no tools, 15 s']);
    const late = await turn('Which villas?', [{ ...claim, takes: 14_000 }, { ...claim, takes: 6_000 }], { seconds: 20 });
    expect(late.asked).toEqual(['ask, tools, 15 s', 'ask, no tools, 6 s']);
    const over = await turn('Which villas?', [{ ...claim, takes: 9_000 }, { says: 'Two villas.' }], { seconds: 9 });
    expect(over.result).toEqual(failed('booking_claim'));
    expect(over.asked).toHaveLength(1);
    expect((await turn('Which villas?', [claim, { throws: new Error('overloaded') }])).result).toEqual(failed('booking_claim'));
    expect((await turn('Which villas?', [claim, { throws: new InvalidAiResponseError() }])).result).toEqual(failed('booking_claim'));
    expect((await turn('Which villas?', [claim, { calls: [['confirm_booking']] }])).result).toEqual(failed('tools_after_limit'));
    expect((await turn('Which villas?', [claim, { says: 'Two vil', ends: 'length' }])).result).toEqual(failed('cut_short'));
    expect((await turn('Which villas?', [claim, { says: 'Use coupon SUN10 for 10% off.' }])).result).toMatchObject({ content: expect.not.stringContaining('SUN10'), refused: 'offer_claim' });
  });

  it.each(FALSE_CLAIMS)('never reaches a guest, as a first or as a second answer: %s', async text => {
    expect((await turn('Which villas?', [{ says: text }, { says: 'Two villas.' }])).result).toEqual({ content: 'Two villas.', failed: false, rewritten: 'booking_claim' });
    expect((await turn('Which villas?', [{ says: 'Booked!' }, { says: text }, { says: 'Two villas.' }])).result).toEqual(failed('booking_claim'));
  });

  it('prices, policies and conditions reach the guest, at worst written once more', async () => {
    for (const text of ORDINARY) expect((await turn('Which villas?', [{ says: text }, { says: 'Two villas.' }])).result, text).toMatchObject({ failed: false });
    for (const text of ORDINARY_TIMES) expect((await turn('Which villas?', [{ says: text }])).result, text).toEqual({ content: text, failed: false });
  });

  it('early draft: stops at the first call that is not a plain read', async () => {
    const { result, log } = await turn('Book it', [{ calls: [['list_properties']] }, { calls: [['list_services'], ['prepare_booking', {}, 'p']] }], { readsOnly: true });
    expect(result).toEqual({ content: null, failed: true });
    expect(log.filter(line => /^(start|drop)/.test(line))).toEqual(['start list_properties{} as [1,"c1"]']);
  });

  it('look-ups made first count as calls already answered', async () => {
    const { log } = await turn('Which villas?', [{ calls: [['list_properties', {}, 'a']] }, { says: 'Two villas.' }], {
      lookups: [{ name: 'list_properties', args: {} }, { name: 'list_services', args: {} }], results: { list_properties: { result: { properties: [] } }, list_services: { throws: 'busy' } },
    });
    expect(log).toEqual([
      'start list_properties{} as [0,"lookup-1"]', 'start list_services{} as [0,"lookup-2"] beside another', 'end list_properties', 'end list_services',
      'ask, tools, 15 s', ...opening('Which villas?'), '  model: - [lookup_1 list_properties{}]', '  result lookup_1 {"properties":[]}',
      'ask, tools, 15 s', '  model: - [a list_properties{}]', '  result a {"properties":[]}',
    ]);
  });
});

describe('the staff loop', () => {
  const owner = { role: 'owner' as const, capabilities: staffCapabilities('owner'), companyScope: true };
  const CARD = 'run_resume_waiting_email';
  async function turn(script: Step[], { results = {}, seconds = 25 }: { results?: Record<string, Done | Done[]>; seconds?: number } = {}) {
    const log: string[] = [];
    const run = tools(results, log);
    const outcome = runAssistantLoop({
      messages: [{ role: 'system', content: 'Rules' }, { role: 'user', content: 'go' }], tools: assistantToolsFor(owner), deadlineAt: Date.now() + seconds * 1000, request: scripted(script, log),
      execute: async (tool, args) => {
        const name = tool.type === 'read' ? tool.name : tool.type === 'write' ? tool.kind : tool.type;
        const result = await run(name, args);
        return { content: JSON.stringify(result), ...((tool.type === 'write' || tool.type === 'undo') && (result as { ok?: boolean }).ok ? { changeId: `card of ${name}` } : {}) };
      },
    });
    const result = await outcome.catch((error: unknown) => ({ threw: (error as Error).message }));
    return { result, log, asked: log.filter(line => line.startsWith('ask,')), errors: 'trace' in result ? result.trace.map(({ name, result: text, ms }) => [name, (JSON.parse(text) as { error?: string }).error, ms]) : [] };
  }
  const opening = ['ask, tools, 15 s', '  system: Rules', '  user: go'];

  it('answer: one question, one reply', async () => {
    expect(await turn([{ says: ' Nothing to do. ' }])).toMatchObject({ result: { text: 'Nothing to do.', trace: [] }, log: opening });
    expect((await turn([{ says: ' ' }])).result).toMatchObject({ text: null });
  });

  it('two rounds: the reads of one answer run together and are answered in the order asked', async () => {
    const { result, log } = await turn([
      { says: 'Looking.', calls: [['find_villas', { q: 'a' }, 'a'], ['find_villas', { q: 'a' }, 'b'], ['list_recent_changes', {}, 'c']], items: [{ type: 'thinking' }] }, { calls: [['find_coupons', {}, 'd']] }, { says: 'Two villas.' },
    ], { results: { find_villas: { result: { villas: 2 }, takes: 30 } } });
    expect(result).toMatchObject({ text: 'Two villas.', trace: [{ name: 'find_villas', args: { q: 'a' } }, { name: 'find_villas' }, { name: 'list_recent_changes' }, { name: 'find_coupons' }] });
    expect(log).toEqual([
      ...opening,
      'start find_villas{"q":"a"}', 'start find_villas{"q":"a"} beside another', 'start recent{} beside another', 'end find_villas', 'end find_villas', 'end recent',
      'ask, tools, 15 s', '  model: Looking. [a find_villas{"q":"a"}, b find_villas{"q":"a"}, c list_recent_changes{}] +1 own blocks', '  result a {"villas":2}', '  result b {"villas":2}', '  result c {"ok":true}',
      'start find_coupons{}', 'end find_coupons',
      'ask, tools, 15 s', '  model: - [d find_coupons{}]', '  result d {"ok":true}',
    ]);
  });

  it('card: runs alone, is spoken about in the next answer, and is the only one of its message', async () => {
    const { result, log, errors } = await turn([
      { calls: [['find_villas', {}, 'a'], [CARD, {}, 'b'], ['find_coupons', {}, 'c'], [CARD, {}, 'd']] }, { calls: [['undo_change', { change_id: 'x' }, 'e']] }, { says: 'Check the card.' },
    ]);
    expect(result).toMatchObject({ text: 'Check the card.', changeId: 'card of resume_waiting_email' });
    expect(log.filter(line => /^(start|end)/.test(line))).toEqual(['start find_villas{}', 'end find_villas', 'start resume_waiting_email{}', 'end resume_waiting_email', 'start find_coupons{}', 'end find_coupons']);
    expect(errors.map(([, error]) => error)).toEqual([undefined, undefined, undefined, 'one_at_a_time', 'one_at_a_time']);
    // A card that was not prepared does not use up the message's one.
    const second = await turn([{ calls: [[CARD], ['undo_change', { change_id: 'x' }]] }, { says: 'Check it.' }], { results: { resume_waiting_email: { result: { ok: false } } } });
    expect(second.result).toMatchObject({ changeId: 'card of undo' });
  });

  it('a question or a guide ends the turn; calls after it do not run', async () => {
    const question = await turn([{ calls: [['find_villas'], ['ask_owner', { question: ' Which one? ', options: ['A', 'B'] }], ['find_coupons'], [CARD]] }]);
    expect(question.result).toMatchObject({ text: 'Which one?', choices: ['A', 'B'] });
    expect(question.errors.map(([, error]) => error)).toEqual([undefined, undefined, 'after_question', 'after_question']);
    expect(question.asked).toHaveLength(1);
    const guide = await turn([{ calls: [['show_how_to', { guide: 'none', answer: 'Not yet.', page: 'stock', topic: 'fly a kite' }], ['find_coupons']] }]);
    expect(guide.result).toMatchObject({ text: 'Not yet.', howTo: { guide: 'none' }, topic: 'fly a kite' });
    expect(guide.errors.map(([, error]) => error)).toEqual([undefined, 'after_how_to']);
    const card = await turn([{ calls: [[CARD], ['show_how_to', { guide: 'none', answer: 'x' }]] }, { says: 'Check the card.' }]);
    expect(card.errors.map(([, error]) => error)).toEqual([undefined, 'one_at_a_time']);
  });

  it('refused tool and bad arguments: answered as refused, sent back as "{}", and the turn goes on', async () => {
    const { result, log, errors } = await turn([{ calls: [['drop_tables', {}, 'a'], ['find_villas', '{"q": tr', 'b'], ['find_villas', '[]', 'c'], ['ask_owner', { question: ' ' }, 'd']] }, { says: 'Which villa?' }]);
    expect(result).toMatchObject({ text: 'Which villa?' });
    expect(errors).toEqual([['drop_tables', 'unknown_tool', 0], ['find_villas', 'invalid_args', 0], ['find_villas', 'invalid_args', 0], ['ask_owner', 'invalid_args', 0]]);
    expect(log.slice(3, 5)).toEqual(['ask, tools, 15 s', '  model: - [a drop_tables{}, b find_villas{}, c find_villas{}, d ask_owner{"question":" "}]']);
  });

  it('a tool that throws is a refused result, with the time it took', async () => {
    const { result, errors } = await turn([{ calls: [['find_villas']] }, { says: 'Try again.' }], { results: { find_villas: { throws: 'private words', takes: 70 } } });
    expect(result).toMatchObject({ text: 'Try again.' });
    expect(errors).toEqual([['find_villas', 'tool_failed', 70]]);
    expect(JSON.stringify(result)).not.toContain('private words');
  });

  it('out of budget: six tool calls or four answers, then words only', async () => {
    const { log, errors, asked } = await turn([{ calls: Array.from({ length: 7 }, (_, at): Call => ['find_villas', {}, `r${at}`]) }, { says: 'Two villas.', calls: [['find_coupons']] }]);
    expect(errors.map(([, error]) => error)).toEqual([...Array<undefined>(6).fill(undefined), 'tool_budget']);
    expect(asked).toEqual(['ask, tools, 15 s', 'ask, no tools, 15 s']);
    expect(log.at(-1)).toBe('  system: Tool budget ended');
    const read: Step = { calls: [['find_villas']] };
    const rounds = await turn([read, read, read, { says: 'Two villas.', calls: [['find_coupons']] }]);
    expect(rounds.asked).toEqual(['ask, tools, 15 s', 'ask, tools, 15 s', 'ask, tools, 15 s', 'ask, no tools, 15 s']);
    expect(rounds.result).toMatchObject({ text: 'Two villas.' });
    expect(rounds.errors).toHaveLength(3);
  });

  it('time-out: a call gets what is left, a late tool does not start, and the turn throws', async () => {
    const { result, log, asked } = await turn([{ calls: [['find_villas']], takes: 14_000 }, { calls: [['find_coupons'], [CARD]], takes: 11_000 }]);
    expect(result).toEqual({ threw: expect.stringContaining('turn deadline exceeded') });
    expect(asked).toEqual(['ask, tools, 15 s', 'ask, tools, 11 s']);
    expect(log.filter(line => line.startsWith('start'))).toEqual(['start find_villas{}']);
  });

  it('provider error: the turn throws it, for the action to answer', async () => {
    expect((await turn([{ throws: new Error('overloaded') }])).result).toEqual({ threw: 'overloaded' });
    expect((await turn([{ calls: [[CARD]] }, { throws: new Error('overloaded') }])).result).toEqual({ threw: 'overloaded' });
  });
});
