import type { StaffActor } from '../../auth/model';
import { flags } from '../../lib/env';
import { guideById, GUIDES } from '../../shared/guides';
import type { Guide } from '../../shared/guides/types';
import { MAX_CHOICE_CHARS, MAX_CHOICES, NO_GUIDE, type HowToShown } from '../../shared/staffAssistant';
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
 *     with quick-reply options, which ends the turn);
 *   - show_how_to, while the guides are switched on: a how-to guide, or the page a job is done on. It ends the turn too.
 * There is no confirm, run or approve tool: Confirm exists only as the card's button in the owner's browser.
 */

export const RECENT_TOOL = 'list_recent_changes';
export const UNDO_TOOL = 'undo_change';
export const ASK_TOOL = 'ask_owner';
export const HOW_TO_TOOL = 'show_how_to';

/** What each tool name reaches. `write` and `undo` only ever prepare a card; nothing else writes at all. */
export type AssistantTool =
  | { type: 'read'; kind: string; name: string }
  | { type: 'write'; kind: string }
  | { type: 'recent' }
  | { type: 'undo' }
  | { type: 'ask' }
  | { type: 'howTo'; guides: readonly Guide[]; pages: ReadonlyMap<string, string> };
/** The tools that reach the server; the others end the turn in the loop itself. */
export type RunnableTool = Exclude<AssistantTool, { type: 'ask' | 'howTo' }>;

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

// ---------- show_how_to ----------

/**
 * The menu's pages, by the word the AI picks one with. The server cannot read the menu (src/components/admin/admin-routes.ts):
 * tests/unit/staff-assistant-how-to.test.ts holds this list to it. Ask AI itself is left out: they are there.
 */
export const MENU_PAGES: Readonly<Record<string, string>> = {
  today: '/admin/today', chats: '/admin/chats', hotel: '/admin/hotel', 'stay-addons': '/admin/hotel/stay-addons',
  calendar: '/admin/staff/calendar', roster: '/admin/staff/roster', therapists: '/admin/staff/staff', services: '/admin/staff/services',
  'spa-addons': '/admin/staff/addons', pay: '/admin/staff/pay',
  checkout: '/admin/checkout', 'guest-transfers': '/admin/transfers', customers: '/admin/customers',
  balances: '/admin/stock/balances', counts: '/admin/stock/counts', activity: '/admin/stock/activity', valuation: '/admin/stock/valuation',
  products: '/admin/stock/products', purchasing: '/admin/stock/purchasing', 'stock-lots': '/admin/stock/expansion',
  facts: '/admin/questions', villas: '/admin/properties', leads: '/admin/leads',
  marketing: '/admin/marketing/dashboard', profit: '/admin/marketing/profitability', campaigns: '/admin/marketing/campaigns',
  links: '/admin/marketing/links', coupons: '/admin/marketing/coupons', affiliates: '/admin/marketing/affiliates',
  business: '/admin/settings', 'booking-rules': '/admin/settings?tab=bookingRules', 'checkout-rules': '/admin/settings?tab=checkoutRules',
  'guest-payments': '/admin/settings?tab=guestPayments', website: '/admin/settings?tab=website', ai: '/admin/settings?tab=ai',
  notifications: '/admin/settings?tab=notifications', channels: '/admin/settings?tab=channels', team: '/admin/settings?tab=team', branches: '/admin/settings?tab=branches',
};

export type PageAccess = Pick<StaffActor, 'capabilities' | 'companyScope'>;

/**
 * Whether this person opens a page of the menu: adminPageAllowed (src/components/admin/admin-access.ts) as far as the server
 * needs it, compared with the menu in tests/unit/staff-assistant-how-to.test.ts. A cashier's stock role, a Marketing grant, a
 * customer list and work at the resort's own branch are not on the actor, so those pages stay closed here; the browser
 * asks its own rule again (useMayOpen).
 */
export function opensPage({ capabilities: can, companyScope }: PageAccess, href: string): boolean {
  const [path, tab] = href.split('?tab='), section = path.split('/')[2];
  if (path === '/admin/staff/pay') return can.manageTeam && flags.staffPay();
  if (section === 'marketing' || (tab && ['team', 'branches', 'guestPayments', 'website'].includes(tab))) return can.manageTeam;
  if (section === 'checkout' || section === 'transfers') return can.checkout;
  if (section === 'customers') return can.customers && companyScope;
  if (section === 'chats') return can.chats && companyScope;
  if (section === 'leads') return can.chats;
  return section === 'hotel' ? can.bookings && companyScope : can.operations;
}

function howToTool(access: PageAccess, all: readonly Guide[]): { def: ToolDef; tool: Extract<AssistantTool, { type: 'howTo' }> } {
  const guides = all.filter(guide => opensPage(access, guide.page.href));
  const pages = new Map(Object.entries(MENU_PAGES).filter(([, href]) => opensPage(access, href)));
  const properties = {
    guide: { type: 'string', enum: [...guides.map(guide => guide.id), NO_GUIDE], description: [
      ...guides.map(guide => `${guide.id}: ${guide.use}`), `${NO_GUIDE}: no guide for it. Say so, help if you can, give page and topic.`,
    ].join('\n') },
    answer: { type: 'string', description: 'One short sentence that answers, in their language.' },
    step: { type: 'integer', description: 'Step to open, from 1.' },
    path: { type: 'string', enum: ['whatIf'], description: 'If it goes differently.' },
    share: { type: 'boolean', description: 'They want to send it.' },
    ...(pages.size ? { page: { type: 'string', enum: [...pages.keys()], description: 'Where it is done.' } } : {}),
    topic: { type: 'string', description: 'The job in 2 to 6 English words, no names.' },
  };
  return {
    def: { type: 'function', function: {
      name: HOW_TO_TOOL, description: 'Shows how to do a job in the app; the app adds steps, menu path and link. Ends your turn.',
      parameters: { type: 'object', properties, required: ['guide', 'answer'], additionalProperties: false },
    } },
    tool: { type: 'howTo', guides, pages },
  };
}

/** A show_how_to call as the chat shows and saves it, or why nothing was shown. What is wrong beside the guide is left out. */
export function readHowTo({ guides, pages }: Extract<AssistantTool, { type: 'howTo' }>, args: Record<string, unknown>): { answer: string; howTo: HowToShown; topic?: string } | { refused: string } {
  const answer = typeof args.answer === 'string' ? args.answer.trim() : '';
  if (!answer) return { refused: 'Write the answer; nothing was shown.' };
  if (args.guide === NO_GUIDE) {
    const page = typeof args.page === 'string' ? pages.get(args.page) : undefined;
    return { answer, howTo: { guide: NO_GUIDE, ...(page ? { page } : {}) }, ...(typeof args.topic === 'string' ? { topic: args.topic } : {}) };
  }
  const guide = guides.find(({ id }) => id === args.guide);
  if (!guide) return { refused: `There is no such guide; nothing was shown. Use one from the list, or "${NO_GUIDE}".` };
  const whatIf = args.path === 'whatIf' && guide.whatIf, steps = whatIf ? whatIf.steps : guide.steps;
  const step = typeof args.step === 'number' && steps[args.step - 1] ? args.step : undefined;
  return { answer, howTo: { guide: guide.id, ...(step ? { step } : {}), ...(whatIf ? { path: 'whatIf' as const } : {}), ...(args.share === true ? { share: true as const } : {}) } };
}

/** What of a saved guide or page this person still sees now: nothing once it is gone, closed to them or switched off. */
export function stillShown(access: PageAccess, howTo: HowToShown): HowToShown | null {
  if (!flags.howToGuides()) return null;
  if (howTo.guide !== NO_GUIDE) {
    const guide = guideById(howTo.guide);
    return guide && opensPage(access, guide.page.href) ? howTo : null;
  }
  return howTo.page && Object.values(MENU_PAGES).includes(howTo.page) && opensPage(access, howTo.page) ? howTo : { guide: NO_GUIDE };
}

/** The tools for these tasks. Names are unique: a clash is a registry bug and throws here (and in the guard test). */
export function buildToolset(tasks: readonly ToolTask[], howTo?: ReturnType<typeof howToTool>): AssistantToolset {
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
  if (howTo) add(howTo.def, howTo.tool);
  return { defs, byName, tasks };
}

/** show_how_to for this person, or none while the guides are switched off. */
export function howToFor(access: PageAccess, guides: readonly Guide[] = Object.values<Guide>(GUIDES)) {
  return flags.howToGuides() ? howToTool(access, guides) : undefined;
}

/** This person's tools, from the live registry and the live guides. */
export function assistantToolsFor(actor: Pick<StaffActor, 'role'> & PageAccess, tasks: readonly AnyStaffTask[] = TASKS): AssistantToolset {
  return buildToolset(aiTasksFor(actor, tasks).map(toolTask), howToFor(actor));
}
