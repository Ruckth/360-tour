import { cleanChoices, type HowToShown } from '../shared/staffAssistant';
import { runLoop, type LoopOptions } from './loop';
import { readHowTo, type AssistantToolset, type RunnableTool } from './staffTasks/tools';

/**
 * Ask AI's rules for the shared AI loop (./loop), with no database or network of their own: the turn (staffAssistantTurn.ts)
 * and the eval (maintenance/staffAssistantEval.ts) pass the model request and the tool executor.
 * Budgets: at most 4 model calls, 6 tool calls and 25 seconds. One card per owner message: after a write or undo
 * call prepares a card, every later one in the turn (same response or a later one) gets one_at_a_time (plan v1.1),
 * so a second card can never silently replace the first while the reply speaks of both.
 * A card and a how-to guide never come together: show_how_to is refused once a card is prepared, and ends the turn.
 * A card is prepared alone, after every call before it. A call whose arguments are not a JSON object is refused
 * (invalid_args) and the turn goes on; calls after ask_owner or show_how_to in the same response do not run.
 */

/** Per owner message: model calls, tool calls, wall time, and one call's time. */
export const ASSISTANT_LIMITS = { modelCalls: 4, toolCalls: 6, turnMs: 25_000, callMs: 15_000 } as const;

export const ONE_AT_A_TIME = 'One card per message: this call did not run. Tell the owner about the card you prepared, and offer this change for after it.';

/** What a tool call returns to the model (JSON text), and the card it prepared, if any. */
export type ToolOutcome = { content: string; changeId?: string };
/**
 * One tool call as the turn logs it (names and `ms` only) and the eval scores it. `args` is {} when they were not a JSON
 * object; `ms` is 0 for a call that did not run.
 */
export type ToolTrace = { name: string; args: Record<string, unknown>; result: string; ms: number };

export type LoopResult = {
  /** The reply to store, or null when the model wrote none. */
  text: string | null;
  /** Quick replies, when the turn ended with ask_owner. */
  choices?: string[];
  /** What to show under the reply, when the turn ended with show_how_to, and what was asked for when there is no guide. */
  howTo?: HowToShown;
  topic?: string;
  /** The last card a write tool prepared in this turn. */
  changeId?: string;
  trace: ToolTrace[];
};

type AssistantOptions = Omit<LoopOptions, 'tools'> & {
  tools: AssistantToolset;
  /** Runs a read, write, recent or undo tool. Refusals come back as content; a throw becomes a refused result. */
  execute: (tool: RunnableTool, args: Record<string, unknown>) => Promise<ToolOutcome>;
};

export function refusedResult(error: string, message: string): string {
  return JSON.stringify({ ok: false, error, message });
}

export async function runAssistantLoop({ tools, execute, ...options }: AssistantOptions): Promise<LoopResult> {
  const trace: ToolTrace[] = [];
  /** The card this message prepared. Only one that was really prepared uses up its one change. */
  let changeId: string | undefined;
  /** What ends the turn: a question to the owner, or a guide. */
  let ended: Pick<LoopResult, 'text' | 'choices' | 'howTo' | 'topic'> | undefined;
  const reply = (text: string | null): LoopResult => ({ text: text?.trim() || null, changeId, trace });
  const preparesCard = (name: string) => ['write', 'undo'].includes(tools.byName.get(name)?.type ?? '');

  return await runLoop<LoopResult>({ ...options, tools: tools.defs }, {
    limits: ASSISTANT_LIMITS,
    closing: 'Tool budget ended; no more tools will run. Reply to the owner now from the tool results above, and never say a change ran unless a result says "Done".',
    answered: response => (response.tool_calls?.length ? 'run' : { end: reply(response.content) }),
    // Tools it still asks for are ignored, never run.
    last: response => ({ end: reply(response.content) }),
    alone: preparesCard,
    refuse({ name, args }, { overBudget, late }) {
      if (overBudget) return refusedResult('tool_budget', 'The tool budget for this message is spent; this call did not run.');
      if (ended) {
        return ended.howTo ? refusedResult('after_how_to', 'You showed the owner how to do it; that ends your turn. This call did not run.')
          : refusedResult('after_question', 'You asked the owner a question; wait for their answer. This call did not run.');
      }
      const tool = tools.byName.get(name);
      if (!tool) return refusedResult('unknown_tool', `There is no tool named ${JSON.stringify(name)}. Use only the tools you were given.`);
      if (!args) return refusedResult('invalid_args', 'The arguments were not a JSON object; this call did not run. Call it again with valid JSON.');
      if (tool.type === 'ask') {
        const question = typeof args.question === 'string' ? args.question.trim() : '';
        if (!question) return refusedResult('invalid_args', 'Write the question to ask; nothing was shown to the owner.');
        const choices = cleanChoices(args.options);
        ended = { text: question, ...(choices.length ? { choices } : {}) };
        return JSON.stringify({ ok: true, note: 'Question shown to the owner. Wait for their answer.' });
      }
      if (tool.type === 'howTo') {
        if (changeId) return refusedResult('one_at_a_time', 'You prepared a card in this message, so no guide was shown. Tell the owner about the card.');
        const read = readHowTo(tool, args);
        if ('refused' in read) return refusedResult('invalid_args', read.refused);
        ended = { text: read.answer, howTo: read.howTo, ...(read.topic ? { topic: read.topic } : {}) };
        return JSON.stringify({ ok: true, note: 'Shown to the owner with your answer.' });
      }
      if (changeId && preparesCard(name)) return refusedResult('one_at_a_time', ONE_AT_A_TIME);
      return late ? refusedResult('deadline', 'Out of time for this message; this call did not run.') : null;
    },
    async execute({ name, args }) {
      const outcome = await execute(tools.byName.get(name) as RunnableTool, args);
      changeId = outcome.changeId ?? changeId;
      return outcome.content;
    },
    failed: () => refusedResult('tool_failed', 'This tool failed; nothing changed.'),
    result: ({ name, args }, result, ms) => { trace.push({ name, args: args ?? {}, result, ms }); },
    next: ({ asked, toolCalls }) => (ended ? { end: { ...ended, changeId, trace } }
      : asked + 1 >= ASSISTANT_LIMITS.modelCalls || toolCalls >= ASSISTANT_LIMITS.toolCalls ? 'close' : 'ask'),
  });
}
