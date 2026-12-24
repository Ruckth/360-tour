import type { StaffActor } from '../../auth/model';
import { MAX_CHOICE_CHARS, MAX_CHOICES } from '../../shared/staffAssistant';
import type { StaffTaskOp } from '../../shared/staffTasks';
import type { ToolDef } from '../llm';
import { TASKS, tasksFor, type AnyStaffTask } from './registry';
import { writeToolName, type ToolParameters } from './task';

export { writeToolName };

/**
 * The Ask AI chat's tools, generated from the task registry for one person. The AI gets:
 *   - each task's read tools (lookups that run in a query, so they cannot write);
 *   - ONE card-preparing write tool per task, named `<op>_<kind>` (run_resume_waiting_email, …). It only
 *     prepares a pending card through prepareForThread; nothing runs until the owner presses Confirm;
 *   - list_recent_changes, undo_change (prepares an undo card through prepareUndo) and ask_owner (a question
 *     with quick-reply options, which ends the turn).
 * There is no confirm, run or approve tool: Confirm exists only as the card's button in the owner's browser.
 */

export const RECENT_TOOL = 'list_recent_changes';
export const UNDO_TOOL = 'undo_change';
export const ASK_TOOL = 'ask_owner';

/** What each tool name reaches. `write` and `undo` only ever prepare a card; nothing else writes at all. */
export type AssistantTool =
  | { type: 'read'; kind: string; name: string }
  | { type: 'write'; kind: string }
  | { type: 'recent' }
  | { type: 'undo' }
  | { type: 'ask' };

/** What a tool definition needs from a task. Real tasks give it through toolTask(); the eval adds fixture tasks. */
export type ToolTask = {
  kind: string; op: StaffTaskOp; description: string; notFor?: string; toolParameters: ToolParameters;
  impact: 'normal' | 'high'; typedField?: string; reversible: boolean;
  readTools: readonly { name: string; description: string; toolParameters: ToolParameters }[];
};

export type AssistantToolset = { defs: ToolDef[]; byName: ReadonlyMap<string, AssistantTool>; tasks: readonly ToolTask[] };

/** The tasks the AI may prepare for this person: their own capability, offered to the AI, and no outside-world effect. */
export function aiTasksFor(actor: Pick<StaffActor, 'capabilities' | 'role'>, tasks: readonly AnyStaffTask[] = TASKS): AnyStaffTask[] {
  return tasksFor(actor, tasks).filter(task => task.offeredToAi && !task.annotations.openWorldHint);
}

export function toolTask(task: AnyStaffTask): ToolTask {
  return {
    kind: task.kind, op: task.op, description: task.description, ...(task.notFor ? { notFor: task.notFor } : {}), toolParameters: task.toolParameters,
    impact: task.impact, ...(task.impact === 'high' ? { typedField: task.typedField } : {}),
    reversible: task.reverse !== undefined,
    // A read tool without a handler cannot run, so the AI never sees it.
    readTools: task.readTools.filter(tool => tool.read !== undefined)
      .map(({ name, description, toolParameters }) => ({ name, description, toolParameters })),
  };
}

function writeDescription(task: ToolTask) {
  const undo = task.reversible ? 'Check the card for undo availability and limits.' : 'It has no undo.';
  const typed = task.impact === 'high' ? ` High impact: the owner must type the ${task.typedField ?? 'key value'} to confirm.` : '';
  const notFor = task.notFor ? ` Not for: ${task.notFor}` : '';
  return `${task.description}${notFor} Prepares a confirmation card for the owner: nothing runs until they press Confirm on it. ${undo}${typed}`;
}

const FIXED_TOOLS: ToolDef[] = [
  {
    type: 'function',
    function: {
      name: RECENT_TOOL,
      description: "Lists up to 10 changes that ran in the last 30 days (from Ask AI or the Tasks menu), newest first, then any older change that can still be undone (one waiting to start). By default only the owner's own (by: \"you\"); with everyone true, other owners' too. Cards that never ran (waiting, cancelled, expired, replaced) are left out. Each row: change_id, task, op, undoes (for an undo or redo), status, when (resort time), by, in_this_conversation, undo (\"available\" or why not), newest_undo_or_redo (on a change that was undone: the newest undo or redo after it) and result. Status put_back means the change was undone, then a redo put its effect back: to take it off again, undo the change named in newest_undo_or_redo. Call it before undo_change when the owner asks to undo a change without naming it and the change is not in this conversation.",
      parameters: {
        type: 'object',
        properties: { everyone: { type: 'boolean', description: "Include other owners' changes. Leave it out for the owner's own." } },
        required: [], additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: UNDO_TOOL,
      description: 'Prepares an undo card for a change that ran. Nothing is undone until the owner presses Confirm on that card. Use a change_id from this conversation or from list_recent_changes.',
      parameters: {
        type: 'object',
        properties: { change_id: { type: 'string', description: 'The change to undo.' } },
        required: ['change_id'], additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: ASK_TOOL,
      description: `Asks the owner one short question when more than one record matches or a detail is missing. Give 2 to ${MAX_CHOICES} short options (at most ${MAX_CHOICE_CHARS} characters each); they appear as buttons. Never put an approval reference, or any value the owner must type to confirm, in an option: ask them to write it. Ends your turn.`,
      parameters: {
        type: 'object',
        properties: {
          question: { type: 'string', description: "The question, in the owner's language." },
          options: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: MAX_CHOICES, description: 'The answers to offer, each naming one record or value.' },
        },
        required: ['question', 'options'], additionalProperties: false,
      },
    },
  },
];

/** The tools for these tasks. Names are unique: a clash is a registry bug and throws here (and in the guard test). */
export function buildToolset(tasks: readonly ToolTask[]): AssistantToolset {
  const defs: ToolDef[] = [];
  const byName = new Map<string, AssistantTool>();
  const add = (def: ToolDef, binding: AssistantTool) => {
    if (byName.has(def.function.name)) throw new Error(`Duplicate Ask AI tool name: ${def.function.name}`); // invariant-only: a registry bug, caught by the guard test
    byName.set(def.function.name, binding);
    defs.push(def);
  };
  for (const task of tasks) {
    for (const tool of task.readTools) {
      const def: ToolDef = { type: 'function', function: { name: tool.name, description: `${tool.description} Read only.`, parameters: tool.toolParameters } };
      // Tasks may share one read tool (the marketing tasks' find_campaigns): the same definition is listed once.
      const listed = byName.get(tool.name)?.type === 'read' ? defs.find(other => other.function.name === tool.name) : undefined;
      if (listed && JSON.stringify(listed) === JSON.stringify(def)) continue;
      add(def, { type: 'read', kind: task.kind, name: tool.name });
    }
    add({ type: 'function', function: { name: writeToolName(task), description: writeDescription(task), parameters: task.toolParameters } }, { type: 'write', kind: task.kind });
  }
  const fixed: Record<string, AssistantTool> = { [RECENT_TOOL]: { type: 'recent' }, [UNDO_TOOL]: { type: 'undo' }, [ASK_TOOL]: { type: 'ask' } };
  for (const def of FIXED_TOOLS) add(def, fixed[def.function.name]);
  return { defs, byName, tasks };
}

/** This person's tools, from the live registry. */
export function assistantToolsFor(actor: Pick<StaffActor, 'capabilities' | 'role'>, tasks: readonly AnyStaffTask[] = TASKS): AssistantToolset {
  return buildToolset(aiTasksFor(actor, tasks).map(toolTask));
}
