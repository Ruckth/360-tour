import { validate } from 'convex-helpers/validators';
import { ConvexError } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx, StaffActor } from '../../auth/model';
import { sha256 } from '../../shared/displayTokens';
import { refuse } from '../../shared/refuse';
import {
  CHANGE_TTL_MS, UNDO_CHAIN_MAX, canonicalJson, effectiveStatus, ownerWroteValue, shownStatus, typedForm, typedMatches, undoEligibility,
  type CardRow, type CardValue, type UndoChain,
} from '../../shared/staffTasks';
import { undoChainLookup } from './chain';
import { limitPrepare } from './limits';
import { resolveUnrun, settle, UNDO_REFUSAL_MESSAGES } from './lifecycle';
import { canRunTask, TASKS, taskByKind, type AnyStaffTask, type TaskPreview } from './registry';
import { readOnlyCtx } from './task';
import type { ChangeCard, ChangeInput, ChangeResolution, TaskArgs, TaskExpect } from './validators';

/**
 * The Ask AI change engine: plain functions the endpoints (changes.ts), the AI turn and tests call.
 * Every write goes through a card: prepare stores a pending change built from the task's dry run, and only
 * Confirm by the same person runs it, in one transaction that re-checks everything first. Pass `tasks`
 * to run a different task list (tests inject a fixture); production uses TASKS.
 */

type Change = Doc<'staffTaskChanges'>;
type Tasks = readonly AnyStaffTask[];
export type EngineOptions = { tasks?: Tasks };
type Source = Change['source'];

const MAX_CANCEL_REASON = 500;
const MAX_TYPED = 200;
/** Pending cards in one scope; the one-pending rule keeps this at one or two. */
const REPLACE_SCAN = 20;

/** SHA-256 of what Confirm will run: the task, its input, what the preview expected and, for an undo card, the change it reverses. */
export function changeDigest(kind: string, input: ChangeInput, expect: TaskExpect, undoOf?: Id<'staffTaskChanges'>) {
  return sha256(canonicalJson({ kind, input, expect, undoOf }));
}

function requireTask(kind: string, tasks: Tasks) {
  const task = taskByKind(kind, tasks);
  if (!task) refuse('unknown_task', 'This task is not available.');
  return task;
}

function requireTaskAccess(task: AnyStaffTask, actor: StaffActor) {
  if (!canRunTask(task, actor)) refuse('not_authorized', 'You do not have access to this task.');
}

/** The chat prepares only tasks offered to it, and never one that reaches outside the resort (openWorldHint). */
function requireSourceAllowed(task: AnyStaffTask, source: Source) {
  if (source === 'assistant' && (!task.offeredToAi || task.annotations.openWorldHint)) {
    refuse('not_offered_to_ai', 'This task is not available in the chat. Use the Tasks menu instead.');
  }
}

const validArgs = (task: AnyStaffTask, args: unknown): args is TaskArgs => validate(task.args, args);

/** Who is asking about a change, in the terms the shared undo rule takes. */
const undoViewer = (change: Pick<Change, 'requesterTokenIdentifier'>, actor: Pick<StaffActor, 'tokenIdentifier' | 'role'>) =>
  ({ mine: change.requesterTokenIdentifier === actor.tokenIdentifier, isOwner: actor.role === 'owner' });

async function requireOwnThread(ctx: QueryCtx, actor: StaffActor, threadId: Id<'staffAssistantThreads'>) {
  const thread = await ctx.db.get(threadId);
  if (!thread || thread.tokenIdentifier !== actor.tokenIdentifier) refuse('not_found', 'Conversation not found.');
  return thread;
}

/** A refusal from refuse() (ConvexError with a code); anything else is a bug and is rethrown. */
function refusalCode(error: unknown) {
  if (!(error instanceof ConvexError)) return null;
  const data: unknown = error.data;
  return data !== null && typeof data === 'object' && 'code' in data && typeof data.code === 'string' ? data.code : null;
}

/**
 * One pending card per scope (a thread, or the person's cards from outside any thread): a new card marks
 * older pending ones `replaced` (or `edited` when the new card is their edit), or `expired` if they already were.
 */
export async function replacePending(ctx: MutationCtx, requesterTokenIdentifier: string, threadId: Id<'staffAssistantThreads'> | undefined,
  newChangeId: Id<'staffTaskChanges'>, editedFrom?: Id<'staffTaskChanges'>) {
  const pending = await ctx.db.query('staffTaskChanges')
    .withIndex('by_requesterTokenIdentifier_and_threadId_and_status', q => q.eq('requesterTokenIdentifier', requesterTokenIdentifier).eq('threadId', threadId).eq('status', 'pending'))
    .take(REPLACE_SCAN);
  const now = Date.now();
  for (const row of pending) {
    if (row._id === newChangeId) continue;
    if (effectiveStatus(row, now) === 'expired') await resolveUnrun(ctx, row, 'expired', { refusal: 'expired' });
    else await resolveUnrun(ctx, row, 'replaced', { replacedBy: newChangeId, outcome: row._id === editedFrom ? 'edited' : 'replaced' });
  }
}

async function insertCard(ctx: MutationCtx, actor: StaffActor, task: AnyStaffTask, card: {
  threadId?: Id<'staffAssistantThreads'>; source: Source; input: ChangeInput; preview: TaskPreview;
  undoOf?: Id<'staffTaskChanges'>; editedFrom?: Id<'staffTaskChanges'>; redoTyped?: string | null;
}) {
  const { threadId, source, input, preview, undoOf, editedFrom, redoTyped } = card;
  const createdAt = Date.now();
  const expiresAt = createdAt + CHANGE_TTL_MS;
  const shown: ChangeCard = {
    rows: preview.rows,
    // An undo card can itself be undone (redo).
    undo: !task.reverse || preview.irreversible ? { type: 'irreversible' }
      : preview.undoUntil === undefined ? { type: 'undoable' } : { type: 'until', at: preview.undoUntil },
    // A forward high-impact card types its own arg; a redo puts that change back, so it asks for the same value again.
    ...(task.impact === 'high' && (input.direction === 'forward' || typeof redoTyped === 'string')
      ? { typedLabel: task.typedField, ...(typeof redoTyped === 'string' ? { typedValue: redoTyped } : {}) } : {}),
  };
  const changeId = await ctx.db.insert('staffTaskChanges', {
    ...(threadId ? { threadId } : {}),
    kind: task.kind, op: task.op, source, input, expect: preview.expect,
    argsDigest: await changeDigest(task.kind, input, preview.expect, undoOf),
    card: shown,
    requesterTokenIdentifier: actor.tokenIdentifier, requesterEmail: actor.email,
    status: 'pending', createdAt, expiresAt,
    outcome: { kind: 'shown', at: createdAt },
    ...(undoOf ? { undoOf } : {}), ...(editedFrom ? { editedFrom } : {}),
  });
  await replacePending(ctx, actor.tokenIdentifier, threadId, changeId, editedFrom);
  return { changeId, expiresAt, card: shown };
}

/** How many of the thread's newest messages are searched for a value the owner must have written. */
const OWNER_WORDS_SCAN = 100;

/**
 * A typedFromOwner or fromOwner value the chat put on a card must appear, as a whole value, in one of the owner's own
 * messages in this thread: the AI may copy an approval reference or an email, never make one up. A tapped quick reply
 * (fromChoice) holds the AI's words, not the owner's, so it does not count. Refused with `typed_not_given` so it asks instead.
 */
async function requireOwnerWrote(ctx: QueryCtx, threadId: Id<'staffAssistantThreads'> | undefined, field: string, value: string, wrote = ownerWroteValue) {
  const messages = threadId
    ? await ctx.db.query('staffAssistantMessages').withIndex('by_threadId_and_createdAt', q => q.eq('threadId', threadId)).order('desc').take(OWNER_WORDS_SCAN)
    : [];
  if (!messages.some(message => message.role === 'staff' && !message.fromChoice && wrote(message.text, value))) {
    refuse('typed_not_given', `The owner has not written this ${field} in the conversation. Ask them for it in a reply and prepare no card; never make one up.`);
  }
}

/**
 * The value a redo card asks to be typed again: the typed arg of the forward change at the root of the chain. Null for
 * an undo card (one that takes a change off) and for tasks without a typed field. A redo reverses an undo, so the
 * change it reverses sits an odd number of links below the forward change. A chain longer than UNDO_CHAIN_MAX is
 * refused with its own code: the change can still be made again by hand.
 */
async function redoTypedValue(ctx: QueryCtx, task: AnyStaffTask, original: Change): Promise<string | null> {
  if (task.impact !== 'high' || !original.undoOf) return null;
  let row: Change | null = original;
  let links = 0;
  // At the last even depth allow an Undo, then require a fresh forward card. Reading
  // one link farther would allow a redo whose own Undo could never reach the root.
  while (row?.undoOf && links < UNDO_CHAIN_MAX) {
    row = await ctx.db.get(row.undoOf);
    links++;
  }
  if (row?.undoOf) refuse('undo_chain_too_long', 'This change was undone and put back too many times. Make it again by hand instead.');
  if (!row || row.input.direction !== 'forward') refuse('irreversible', UNDO_REFUSAL_MESSAGES.irreversible);
  if (links % 2 === 0) return null;
  const value = row.input.args[task.typedField];
  return typeof value === 'string' ? value : null;
}

/**
 * The value Confirm must see typed for this card, worked out again from stored rows (never the card's own copy): a
 * forward card's own arg, or for a redo the forward change it puts back. Null when none is asked (an undo card, a task
 * that is not high impact).
 */
async function typedExpectation(ctx: QueryCtx, task: AnyStaffTask, change: Pick<Change, 'input' | 'undoOf'>): Promise<string | null> {
  if (task.impact !== 'high') return null;
  if (change.input.direction === 'forward') {
    const value = change.input.args[task.typedField];
    // Checked to be a non-empty string when the card was prepared; a stored row that is not one can never be confirmed.
    return typeof value === 'string' ? value : '';
  }
  const original = change.undoOf ? await ctx.db.get(change.undoOf) : null;
  return original && await redoTypedValue(ctx, task, original);
}

/** A high-impact card's typed value, checked: a non-empty string of at most MAX_TYPED characters (typed form). */
function requireTypedArg(task: AnyStaffTask, args: TaskArgs): string | null {
  if (task.impact !== 'high') return null;
  const typedValue = args[task.typedField];
  if (typeof typedValue !== 'string' || typedForm(typedValue) === '') refuse('invalid_args', 'Fill in the value you will type to confirm.');
  // Confirm takes at most MAX_TYPED characters, so a longer value could never be confirmed.
  if (typedForm(typedValue).length > MAX_TYPED) refuse('invalid_args', 'Keep the value you will type to confirm to 200 characters or fewer.');
  return typedValue;
}

export type PrepareRequest = {
  kind: string; args: unknown; source: Source;
  threadId?: Id<'staffAssistantThreads'>;
  /** Edit before Confirm: the pending card this one replaces (same person, same task, same thread). */
  editOf?: Id<'staffTaskChanges'>;
};

/** Checks access and args, spends one prepare, runs the task's dry run and stores the pending card. Nothing else is written. */
export async function prepareChange(ctx: MutationCtx, actor: StaffActor, request: PrepareRequest, { tasks = TASKS }: EngineOptions = {}) {
  const task = requireTask(request.kind, tasks);
  requireTaskAccess(task, actor);
  requireSourceAllowed(task, request.source);
  if (!validArgs(task, request.args)) refuse('invalid_args', 'These details are not valid for this task.');
  const args = request.args;
  const typedValue = requireTypedArg(task, args);
  let threadId = request.threadId;
  if (request.editOf) {
    const edited = await ctx.db.get(request.editOf);
    if (!edited || edited.requesterTokenIdentifier !== actor.tokenIdentifier || edited.kind !== task.kind || edited.input.direction !== 'forward') {
      refuse('not_found', 'The card to edit was not found.');
    }
    // Only a card that has not run, been cancelled or been replaced can be edited.
    if (edited.status !== 'pending') refuse('not_pending', 'This card can no longer be edited. Ask for a new one instead.');
    threadId = edited.threadId;
  }
  if (threadId) await requireOwnThread(ctx, actor, threadId);
  if (typedValue !== null && task.impact === 'high' && task.typedFromOwner && request.source === 'assistant') {
    await requireOwnerWrote(ctx, threadId, task.typedField, typedValue);
  }
  if (task.fromOwner && request.source === 'assistant') {
    await requireOwnerWrote(ctx, threadId, task.fromOwner.field, String(args[task.fromOwner.field] ?? ''), task.fromOwner.wrote);
  }
  await limitPrepare(ctx, actor, request.source);
  const preview = await task.preview(readOnlyCtx(ctx), actor, args);
  return await insertCard(ctx, actor, task, { threadId, source: request.source, input: { direction: 'forward', args }, preview, editedFrom: request.editOf });
}

/**
 * What the card's dry run would expect now, against live data (the task's recheck when it has one).
 * Refusals become a reason key; it runs on a read-only context, so it never writes.
 */
async function freshExpect(ctx: MutationCtx, actor: StaffActor, task: AnyStaffTask, change: Change): Promise<{ expect: TaskExpect } | { refusal: string }> {
  const reader = readOnlyCtx(ctx);
  try {
    if (change.input.direction === 'forward') {
      const { args } = change.input;
      return { expect: task.recheck ? await task.recheck(reader, actor, args) : (await task.preview(reader, actor, args)).expect };
    }
    if (!task.reverse || !change.undoOf) return { refusal: 'irreversible' };
    const original = await ctx.db.get(change.undoOf);
    if (!original) return { refusal: 'not_found' };
    // The undo rule again: another undo card may have run first, or the 30 days may have passed since prepare.
    const eligible = undoEligibility(original, undoViewer(original, actor), Date.now());
    if (!eligible.ok) return { refusal: eligible.reason };
    return { expect: (await task.reverse.preview(reader, actor, change.input.undo)).expect };
  } catch (error) {
    const code = refusalCode(error);
    if (code === null) throw error;
    return { refusal: code };
  }
}

/**
 * Runs a pending card, once, in this transaction: task access → asker → pending and not expired → args digest
 * → typed value (high impact) → fresh dry run matches what the card expected → claim (running) → run.
 * Refusals that end the card store stale / expired / failed with a reason key and return it; a refusal the
 * person can fix (wrong typed value) or isn't entitled to make (not the asker) throws and changes nothing.
 * A throw from run() rolls back the whole Confirm, claim included: the card stays pending, nothing half-applied.
 */
export async function confirmChange(ctx: MutationCtx, actor: StaffActor, { changeId, typed }: { changeId: Id<'staffTaskChanges'>; typed?: string },
  { tasks = TASKS }: EngineOptions = {}): Promise<ChangeResolution> {
  const change = await ctx.db.get(changeId);
  if (!change) refuse('not_found', 'This change was not found.');
  const task = requireTask(change.kind, tasks);
  requireTaskAccess(task, actor);
  if (change.requesterTokenIdentifier !== actor.tokenIdentifier) refuse('not_asker', 'Only the person who asked for this change can confirm it.');
  if (change.status !== 'pending') return { status: change.status, replayed: true };
  if (effectiveStatus(change, Date.now()) === 'expired') return await resolveUnrun(ctx, change, 'expired', { refusal: 'expired' });
  if (await changeDigest(change.kind, change.input, change.expect, change.undoOf) !== change.argsDigest) return await resolveUnrun(ctx, change, 'failed', { refusal: 'digest_mismatch' });
  if (change.input.direction === 'forward' && !validArgs(task, change.input.args)) return await resolveUnrun(ctx, change, 'failed', { refusal: 'invalid_args' });
  const expected = await typedExpectation(ctx, task, change);
  if (expected !== null && ((typed?.length ?? 0) > MAX_TYPED || !typedMatches(expected, typed))) {
    refuse('typed_mismatch', 'Type the value exactly as shown on the card to confirm.');
  }
  const check = await freshExpect(ctx, actor, task, change);
  if ('refusal' in check) return await resolveUnrun(ctx, change, 'stale', { refusal: check.refusal });
  if (canonicalJson(check.expect) !== canonicalJson(change.expect)) return await resolveUnrun(ctx, change, 'stale', { refusal: 'changed_since' });

  // Claim before side effects: a long task continues from this claim, and the card can never run twice.
  const claimedAt = Date.now();
  await ctx.db.patch(change._id, { status: 'running', claimedAt, outcome: { kind: 'running', at: claimedAt } });
  const meta = { changeId: change._id };
  if (change.input.direction === 'forward') {
    const run = await task.run(ctx, actor, change.input.args, change.expect, meta);
    if (run.continuing) {
      await ctx.db.patch(change._id, { progress: { step: 1, updatedAt: claimedAt, rows: run.result.rows, state: run.continuing.state } });
      return { status: 'running', result: run.result };
    }
    await settle(ctx, change, run.result, run.undo);
    return { status: 'confirmed', result: run.result };
  }
  if (!task.reverse) refuse('irreversible', UNDO_REFUSAL_MESSAGES.irreversible);
  const run = await task.reverse.run(ctx, actor, change.input.undo, change.expect, meta);
  await settle(ctx, change, run.result, run.undo);
  return { status: 'confirmed', result: run.result };
}

/** Only the asker cancels. The optional reason is kept for the card and the next AI turn. */
export async function cancelChange(ctx: MutationCtx, actor: StaffActor, { changeId, reason }: { changeId: Id<'staffTaskChanges'>; reason?: string }): Promise<ChangeResolution> {
  const change = await ctx.db.get(changeId);
  if (!change) refuse('not_found', 'This change was not found.');
  if (change.requesterTokenIdentifier !== actor.tokenIdentifier) refuse('not_asker', 'Only the person who asked for this change can cancel it.');
  if (change.status !== 'pending') return { status: change.status, replayed: true };
  if (effectiveStatus(change, Date.now()) === 'expired') return await resolveUnrun(ctx, change, 'expired', { refusal: 'expired' });
  const cancelReason = reason?.trim();
  if (cancelReason && cancelReason.length > MAX_CANCEL_REASON) refuse('invalid_reason', 'Keep the reason to 500 characters or fewer.');
  return await resolveUnrun(ctx, change, 'cancelled', cancelReason ? { cancelReason } : {});
}

/**
 * Prepares the undo card for a confirmed change: a new pending change (undoOf → original) that needs its own
 * Confirm. By the maker or any owner, within 30 days, once, and only while the task's reverse finds the
 * records unchanged. Undoing an undo prepares the redo.
 */
export async function prepareUndo(ctx: MutationCtx, actor: StaffActor,
  { changeId, threadId, source = 'menu' }: { changeId: Id<'staffTaskChanges'>; threadId?: Id<'staffAssistantThreads'>; source?: Source },
  { tasks = TASKS }: EngineOptions = {}) {
  const original = await ctx.db.get(changeId);
  if (!original) refuse('not_found', 'This change was not found.');
  const task = requireTask(original.kind, tasks);
  requireTaskAccess(task, actor);
  requireSourceAllowed(task, source);
  const eligible = undoEligibility(original, undoViewer(original, actor), Date.now());
  if (!eligible.ok) refuse(eligible.reason, eligible.reason === 'already_undone' ? await alreadyUndoneMessage(ctx, original) : UNDO_REFUSAL_MESSAGES[eligible.reason]);
  if (!task.reverse || !original.undo) refuse('irreversible', UNDO_REFUSAL_MESSAGES.irreversible);
  let scope = threadId;
  if (scope) await requireOwnThread(ctx, actor, scope);
  else if (original.threadId && (await ctx.db.get(original.threadId))?.tokenIdentifier === actor.tokenIdentifier) scope = original.threadId;
  await limitPrepare(ctx, actor, source);
  const preview = await task.reverse.preview(readOnlyCtx(ctx), actor, original.undo);
  const input: ChangeInput = { direction: 'reverse', undo: original.undo };
  // The same value Confirm will ask for: for a redo, the forward change's typed arg.
  const redoTyped = await typedExpectation(ctx, task, { input, undoOf: original._id });
  return await insertCard(ctx, actor, task, { threadId: scope, source, input, preview, undoOf: original._id, redoTyped });
}

/**
 * The already_undone sentence, by the change's undo chain. The code stays already_undone (the change itself was undone),
 * but once a later redo put its effect back, the AI must not tell the owner it is undone: name the newest change instead.
 */
async function alreadyUndoneMessage(ctx: QueryCtx, change: Change): Promise<string> {
  const { latest, inPlace } = await undoChainLookup(ctx)(change);
  if (!latest || !inPlace) return UNDO_REFUSAL_MESSAGES.already_undone;
  return `This change was undone, then put back by a later ${latest.role}, so its effect is in place again. To take it off, undo the newest change (change_id ${latest.changeId}) instead.`;
}

// ---------- Outcome notes: what the next AI turn reads about each card ----------

function valueText(value: CardValue): string {
  switch (value.type) {
    case 'text': return JSON.stringify(value.text);
    case 'sku': return value.sku ?? 'none';
    case 'method': return value.method;
    case 'date': return value.date;
    case 'money': return `${value.satang} satang`;
    case 'count': return `${value.count}${value.atLeast ? '+' : ''}`;
    case 'state': return value.on ? 'on' : 'off';
    case 'percent': return `${value.basisPoints / 100}%`;
    case 'choice': return value.choice;
  }
}

function rowsText(rows: readonly CardRow[]) {
  return rows.map(row => `${row.label} ${row.before ? `${valueText(row.before)} → ` : ''}${valueText(row.value)}`).join(', ');
}

type NoteFields = Pick<Change, 'status' | 'expiresAt' | 'claimedAt' | 'progress' | 'undoneBy' | 'outcome' | 'result' | 'cancelReason' | 'refusal'>
  /** Its undo chain, when it was undone: a later redo may have put its effect back. */
  & { undoChain?: Pick<UndoChain, 'latest' | 'inPlace'> };

/** Model-facing text for a card's current state (plan v1.1 outcome notes). Pure: pass the clock. */
export function outcomeNote(change: NoteFields, now: number): string {
  switch (shownStatus(change, change.undoChain ?? null, now)) {
    case 'pending': return "Card shown to the owner; nothing has run yet. Don't say it is done.";
    case 'running': {
      const sofar = change.progress?.rows.length ? ` (so far: ${rowsText(change.progress.rows)})` : '';
      return `The owner confirmed this change and it is still running${sofar}. Don't say it is done yet.`;
    }
    case 'confirmed': return `Done: ${rowsText(change.result?.rows ?? []) || 'the change ran'}.`;
    case 'undone': return `This change ran (${rowsText(change.result?.rows ?? []) || 'done'}), then the owner undid it. Don't redo it unless they ask.`;
    case 'put_back': return `This change ran (${rowsText(change.result?.rows ?? []) || 'done'}), was undone, then put back by ${change.undoChain?.latest?.role === 'undo' ? 'an undo' : 'a redo'}: its effect is in place again. To take it off, undo the newest change${change.undoChain?.latest ? ` (change_id ${change.undoChain.latest.changeId})` : ''}.`;
    case 'cancelled': return `The owner cancelled this change. Do not prepare it again unless they ask.${change.cancelReason ? ` Reason: ${change.cancelReason}` : ''}`;
    case 'expired': return 'The card expired before the owner confirmed it; nothing ran. Prepare it again only if they still want it.';
    case 'stale': return `Nothing ran: what the card showed changed before the owner confirmed (${change.refusal ?? 'changed_since'}). Look it up again before preparing a new card.`;
    case 'failed': return change.claimedAt !== undefined
      ? `The change stopped before it finished (${change.refusal ?? 'stalled'}); part of it may have run. Tell the owner, and don't retry on your own.`
      : `Nothing ran: the card could not be confirmed (${change.refusal ?? 'failed'}). Prepare a new card only if the owner asks.`;
    case 'replaced': return change.outcome.kind === 'edited'
      ? "The owner edited this change before it ran. The new card is the one to follow; don't re-issue your original call."
      : 'A newer card replaced this one before it ran; nothing ran. Follow the newer card.';
  }
}
