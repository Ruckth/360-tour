import { v } from 'convex/values';
import type { Doc, Id } from '../../../_generated/dataModel';
import type { MutationCtx, StaffActor } from '../../../auth/model';
import { deleteSpendEntry, saveSpendEntry } from '../../../marketing/model';
import { MAX_SPEND_AMOUNT, validateSpend } from '../../../shared/marketingReport';
import { bahtToSatang } from '../../../shared/money';
import { refuse } from '../../../shared/refuse';
import { spendChipRange } from '../../../shared/spendRanges';
import type { CardRow } from '../../../shared/staffTasks';
import { resortTodayIso } from '../../../shared/time';
import { refuseChangedSince } from '../lifecycle';
import { defineStaffTask, readOnlyCtx, type RunMeta, type TaskReadCtx } from '../task';
import type { StaffTaskUndo, TaskExpect } from '../validators';
import { choice, date, money, storedId, text } from '../cardValues';
import { askAiOrigin, campaignRows, findCampaignsTool, marketingActorFor, openCampaign } from './marketingParts';

/**
 * Ask AI task: record what an ad campaign cost, for a date range: the spend dialog's own write (saveSpend) with its
 * date chips (yesterday, last 7 days, last week, this month; shared/spendRanges) or two dates. Needs the spend right.
 * Undo deletes that entry (deleteSpend); a redo records it again, as a new entry.
 */

const KIND = 'record_ad_spend';

const args = v.object({
  campaign_id: v.id('marketingCampaigns'),
  amount_baht: v.number(),
  range: v.union(v.literal('yesterday'), v.literal('last7'), v.literal('lastWeek'), v.literal('thisMonth'), v.literal('custom')),
  from: v.optional(v.string()),
  to: v.optional(v.string()),
  note: v.optional(v.string()),
});
type Args = typeof args.type;

type Entry = { campaign: Doc<'marketingCampaigns'>; amount: number; from: string; to: string; note?: string };

/** The entry the card would record, checked by the dialog's own rule (validateSpend). */
async function review(ctx: TaskReadCtx, actor: StaffActor, request: Args): Promise<Entry> {
  await marketingActorFor(ctx, actor, 'spend');
  const campaign = await openCampaign(ctx, request.campaign_id);
  // validateSpend has the last word; this only keeps the satang conversion in range.
  if (!Number.isFinite(request.amount_baht) || request.amount_baht <= 0) refuse('invalid_spend', 'Enter a positive amount with at most two decimals.');
  if (request.amount_baht > MAX_SPEND_AMOUNT / 100) refuse('invalid_spend', 'That amount is too large.');
  const amount = bahtToSatang(request.amount_baht);
  let range: { from: string; to: string };
  if (request.range === 'custom') {
    if (!request.from || !request.to) refuse('invalid_args', 'Choose the first and the last day the spend covers.');
    range = { from: request.from, to: request.to };
  } else {
    range = spendChipRange(request.range, resortTodayIso(Date.now()));
  }
  const note = request.note?.trim() || undefined;
  const problem = validateSpend({ amount, ...range, ...(note ? { note } : {}) });
  if (problem) refuse('invalid_spend', problem);
  return { campaign, amount, ...range, ...(note ? { note } : {}) };
}

const entryRows = (entry: Pick<Entry, 'amount' | 'from' | 'to' | 'note'>, campaign: Doc<'marketingCampaigns'> | null): CardRow[] => [
  ...campaignRows(campaign),
  { label: 'adSpend', value: money(entry.amount) },
  { label: 'spendFrom', value: date(entry.from) },
  { label: 'spendTo', value: date(entry.to) },
  ...(entry.note ? [{ label: 'spendNote', value: text(entry.note) }] : []),
];

/** What a done card keeps of an entry: its campaign and amount. */
const doneRows = (rows: CardRow[]) => rows.filter(row => row.label === 'campaign' || row.label === 'adSpend');

const expectOf = (entry: Entry): TaskExpect => ({ campaignId: entry.campaign._id, amount: entry.amount, from: entry.from, to: entry.to });

/** The payload that deletes a recorded entry, and the one that records a deleted entry again. */
const deleteUndo = (row: Doc<'marketingSpend'>): StaffTaskUndo =>
  ({ type: 'fields', targets: [{ table: 'marketingSpend', id: row._id, revisionAfter: row.updatedAt, before: {} }], createdIds: [row._id] });
const recordAgainUndo = (row: Doc<'marketingSpend'>): StaffTaskUndo => ({
  type: 'fields',
  targets: [{ table: 'marketingSpend', id: row._id, revisionAfter: row.updatedAt, before: { campaignId: row.campaignId, amount: row.amount, from: row.from, to: row.to, note: row.note ?? null } }],
});

async function record(ctx: MutationCtx, actor: StaffActor, entry: Omit<Entry, 'campaign'> & { campaignId: Id<'marketingCampaigns'> }, changeId: RunMeta['changeId']) {
  const admin = await marketingActorFor(ctx, actor, 'spend');
  const id = await saveSpendEntry(ctx, admin, entry, askAiOrigin(changeId));
  const row = await ctx.db.get(id);
  if (!row) refuse('not_found', 'Spend entry not found.');
  return row;
}

// ---------- Reverse: delete the entry, or (redo) record it again ----------

type Step = { kind: 'delete' | 'recordAgain'; row: Doc<'marketingSpend'>; campaign: Doc<'marketingCampaigns'> | null };

async function reviewUndo(ctx: TaskReadCtx, actor: StaffActor, undo: StaffTaskUndo): Promise<Step> {
  await marketingActorFor(ctx, actor, 'spend');
  if (undo.type !== 'fields') refuse('invalid_args', 'This undo does not match its change.');
  const [target] = undo.targets;
  if (undo.targets.length !== 1 || target.table !== 'marketingSpend') refuse('invalid_args', 'This undo does not match its change.');
  const row = await ctx.db.get(storedId(ctx, 'marketingSpend', target.id));
  if (!row || row.updatedAt !== target.revisionAfter) refuseChangedSince();
  const kind = undo.createdIds?.includes(target.id) ? 'delete' : 'recordAgain';
  // Delete an entry still as recorded; record again one still deleted (its campaign must still be there).
  if ((kind === 'delete') !== (row.deletedAt === undefined)) refuseChangedSince();
  // Recording again needs the campaign still open, as a new entry would.
  const campaign = kind === 'recordAgain' ? await openCampaign(ctx, row.campaignId) : await ctx.db.get(row.campaignId);
  return { kind, row, campaign };
}

const stepRows = ({ kind, row, campaign }: Step): CardRow[] => [
  ...entryRows(row, campaign),
  { label: 'spendEntry', before: choice(kind === 'delete' ? 'recorded' : 'deleted'), value: choice(kind === 'delete' ? 'deleted' : 'recorded') },
];

export const recordAdSpend = defineStaffTask({
  kind: KIND,
  op: 'create',
  // Ask AI is for owners; the Marketing spend right is checked on top, as in the spend dialog.
  capability: 'manageTeam',
  ownerOnly: true,
  impact: 'normal',
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  offeredToAi: true,
  description: 'Record what an ad campaign cost for a period, so its results show cost per booking: the campaign (find it with find_campaigns), the amount in baht, and the dates: yesterday, last7 (the 7 days before today), lastWeek (Monday to Sunday), thisMonth, or custom with from and to.',
  notFor: 'Only records money already spent on ads; it never sets a campaign budget or pays anyone.',
  args,
  toolParameters: {
    type: 'object',
    properties: {
      campaign_id: { type: 'string', description: 'The campaign (a campaign_id from find_campaigns).' },
      amount_baht: { type: 'number', description: 'What it cost, in baht (up to two decimals).' },
      range: { type: 'string', enum: ['yesterday', 'last7', 'lastWeek', 'thisMonth', 'custom'], description: 'The days it covers. custom needs from and to.' },
      from: { type: 'string', description: 'With custom: the first day (YYYY-MM-DD).' },
      to: { type: 'string', description: 'With custom: the last day (YYYY-MM-DD).' },
      note: { type: 'string', description: 'A short note, e.g. "Meta ads". Leave it out if the owner gave none.' },
    },
    required: ['campaign_id', 'amount_baht', 'range'],
    additionalProperties: false,
  },
  readTools: [findCampaignsTool],
  async preview(ctx, actor, request) {
    const entry = await review(ctx, actor, request);
    return { rows: entryRows(entry, entry.campaign), expect: expectOf(entry) };
  },
  async recheck(ctx, actor, request) {
    return expectOf(await review(ctx, actor, request));
  },
  async run(ctx, actor, request, _expect, { changeId }) {
    const { campaign, ...entry } = await review(readOnlyCtx(ctx), actor, request);
    const row = await record(ctx, actor, { ...entry, campaignId: campaign._id }, changeId);
    return { result: { rows: doneRows(entryRows(row, campaign)) }, undo: deleteUndo(row) };
  },
  reverse: {
    async preview(ctx, actor, undo) {
      const step = await reviewUndo(ctx, actor, undo);
      return { rows: stepRows(step), expect: { updatedAt: step.row.updatedAt, kind: step.kind } };
    },
    async run(ctx, actor, undo, _expect, { changeId }) {
      const step = await reviewUndo(readOnlyCtx(ctx), actor, undo);
      const { row, campaign } = step;
      if (step.kind === 'delete') {
        const admin = await marketingActorFor(ctx, actor, 'spend');
        await deleteSpendEntry(ctx, admin, row._id, askAiOrigin(changeId));
        const deleted = await ctx.db.get(row._id);
        if (!deleted) refuse('not_found', 'Spend entry not found.');
        return { result: { rows: doneRows(stepRows(step)).concat({ label: 'spendEntry', value: choice('deleted') }) }, undo: recordAgainUndo(deleted) };
      }
      const again = await record(ctx, actor, { campaignId: row.campaignId, amount: row.amount, from: row.from, to: row.to, ...(row.note ? { note: row.note } : {}) }, changeId);
      return { result: { rows: doneRows(entryRows(again, campaign)).concat({ label: 'spendEntry', value: choice('recorded') }) }, undo: deleteUndo(again) };
    },
  },
});
