// @vitest-environment edge-runtime
import { expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { addCountStaff, allPages, countBase, refusal, seedCountItem, fakeCountTimers } from '../testing/stockCount.test-support';
import { emptyStockRoles } from './private/stockAccess';
import { writeStockMovement } from './private/stockLedger';
import { reserveStock } from './private/stockReservations';
import { stockAvailability } from './private/stockAvailability';
import { legacyUnattributedLotCode } from './private/stockExpansionLedger';

const count = api.commerce.stockCount;
const stock = api.commerce.stock;
const DAY = 86_400_000;

fakeCountTimers();

/**
 * Ploy leads the branch (and may count). Kai is a second lead only when `twoLeads`. An invited lead (no login yet)
 * and a lead removed from the branch hold lead grants but are never active leads.
 */
async function fixture({ twoLeads = false } = {}) {
  const base = await countBase();
  const { t, lead, receiver, branchId, otherBranchId, lines } = base;
  const lead2 = base.as('kai@example.com', 'lead2');
  const ids = await t.run(async ctx => {
    const leadRoles = { lead: true, receiver: true };
    const staff = (email: string, tokenIdentifier: string | undefined, role: 'manager' | 'cashier', roles: Parameters<typeof addCountStaff>[1]['roles'] | null, branchIds = [branchId, otherBranchId]) =>
      addCountStaff(ctx, { email, tokenIdentifier, role, branchIds, roles: roles ?? {}, grantAt: roles ? [branchId] : [] });
    const leadId = await staff('ploy@example.com', 'lead', 'manager', leadRoles);
    const lead2Id = await staff('kai@example.com', 'lead2', 'manager', twoLeads ? leadRoles : null);
    const receiverId = await staff('nok@example.com', 'receiver', 'cashier', { receiver: true });
    const secondId = await staff('aom@example.com', 'second', 'cashier', { receiver: true });
    await staff('new@example.com', undefined, 'manager', leadRoles);
    await staff('gone@example.com', 'gone', 'manager', leadRoles, [otherBranchId]);
    const categoryId = await ctx.db.insert('productCategories', { name: 'Spa shop', sort: 0 });
    const robe = await seedCountItem(ctx, branchId, categoryId, { name: 'Robe', sku: 'ROB-1', onHand: 10 });
    const serum = await seedCountItem(ctx, branchId, categoryId, { name: 'Serum', sku: 'SER-1', tracked: [{ code: 'L-0390', quantity: 4 }, { code: 'L-0431', quantity: 6 }] });
    const candle = await seedCountItem(ctx, branchId, categoryId, { name: 'Candle', sku: 'CAN-1' });
    const oil = await seedCountItem(ctx, branchId, categoryId, { name: 'Oil', sku: 'OIL-1', needsRecount: true });
    const binId = await ctx.db.insert('stockBins', { branchId, name: 'Shop shelf C', normalizedName: 'shop shelf c' });
    await ctx.db.insert('stockBinPositions', { branchId, variantId: robe, binId, quantity: 4 });
    const lotOf = async (code: string) => (await ctx.db.query('stockLots').withIndex('by_variantId_and_code', q => q.eq('variantId', serum).eq('code', code)).unique())!._id;
    return { leadId, lead2Id, receiverId, secondId, categoryId, robe, serum, candle, oil, binId, lot0390: await lotOf('L-0390'), lot0431: await lotOf('L-0431') };
  });
  const where = { branchId };
  const line = async (sessionId: Id<'stockCountSessions'>, label: string, lotCode?: string) => {
    const row = (await lines(sessionId)).find(r => r.label.startsWith(label) && (lotCode === undefined || r.lotCode === lotCode));
    if (!row) throw new Error(`No line ${label} ${lotCode ?? ''}`);
    return row;
  };
  let keys = 0;
  /** Saves counts by label (and lot code): `{ 'Robe': 8, 'Serum L-0390': 4 }`. */
  const countAs = async (sessionId: Id<'stockCountSessions'>, counts: Record<string, number>, as = receiver) => {
    const rows = await lines(sessionId);
    const entries = Object.entries(counts).map(([key, quantity]) => {
      const [label, lotCode] = key.split(' ');
      const row = rows.find(r => r.label.startsWith(label) && (lotCode === undefined || r.lotCode === lotCode));
      if (!row) throw new Error(`No line ${key}`);
      return { lineId: row._id, quantity, mode: 'replace' as const, clientKey: `k${++keys}`, expectedRevision: row.revision };
    });
    return as.mutation(count.saveCounts, { ...where, sessionId, entries });
  };
  const send = (sessionId: Id<'stockCountSessions'>, as = receiver, asPartial?: boolean) => as.mutation(count.sendCountForReview, { ...where, sessionId, asPartial });
  const review = (sessionId: Id<'stockCountSessions'>, as = lead) => as.query(count.countReview, { ...where, sessionId });
  type ReviewRow = { _id: Id<'stockCountLines'>; label: string; lotCode?: string; diff?: number; revision: number } & Record<string, unknown>;
  const reviewLines = (sessionId: Id<'stockCountSessions'>, as = lead) =>
    allPages(paginationOpts => as.query(count.countReviewLines, { ...where, sessionId, paginationOpts }) as Promise<{ page: ReviewRow[]; isDone: boolean; continueCursor: string }>);
  /** Gives every changed line a reason that fits both directions. */
  const reasonAll = async (sessionId: Id<'stockCountSessions'>, as = lead) => {
    const rows = await reviewLines(sessionId, as);
    for (let i = 0; i < rows.length; i += 50) {
      await as.mutation(count.setCountReasons, {
        ...where, sessionId, entries: rows.slice(i, i + 50).map(row => ({ lineId: row._id, reasonCode: 'entry_error', expectedRevision: row.revision })),
      });
    }
  };
  const approve = async (sessionId: Id<'stockCountSessions'>, as = lead, extra: { confirmSelfApproval?: boolean; asPartial?: boolean; operationKey?: string } = {}) => {
    const { revision } = await review(sessionId, as);
    return as.mutation(count.approveCount, { ...where, sessionId, operationKey: extra.operationKey ?? `approve-${++keys}`, expectedRevision: revision, ...extra });
  };
  const session = (sessionId: Id<'stockCountSessions'>) => t.run(async ctx => (await ctx.db.get(sessionId))!);
  const lotBalance = (lotId: Id<'stockLots'>) => t.run(ctx => ctx.db.query('stockLotBalances')
    .withIndex('by_branchId_and_lotId', q => q.eq('branchId', branchId).eq('lotId', lotId)).unique());
  const countMovements = () => t.run(ctx => ctx.db.query('stockMovements')
    .withIndex('by_branch_and_kind_and_date', q => q.eq('branchId', branchId).eq('kind', 'count')).collect());
  const policy = () => t.run(ctx => ctx.db.query('stockBranchPolicies').withIndex('by_branch', q => q.eq('branchId', branchId)).unique());
  const move = (variantId: Id<'productVariants'>, delta: number, kind: 'sale' | 'purchase_receipt' | 'write_off', extra: Partial<Parameters<typeof writeStockMovement>[1]> = {}) =>
    t.run(ctx => writeStockMovement(ctx, { branchId: branchId, variantId, delta, kind, sourceKey: `m${++keys}`, actor: 'till', allowNegative: true, ...extra }));
  return {
    ...base, lead2, ...ids, line, countAs, send, review, reviewLines, reasonAll, approve, session, lotBalance, countMovements, policy, move,
  };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

/** A save whose one line takes no count now: the call succeeds and the line comes back refused. */
const lineRefused = (code: string, message?: string) =>
  ({ results: [expect.objectContaining({ kind: 'refused', code, ...(message ? { message } : {}) }) as unknown] });
/** Waits for the clock to move, so a sale and a count never share a millisecond. */
const tick = () => { const start = Date.now(); while (Date.now() <= start) { /* spin */ } };

/** Counts an Items round of the given items, sends it, gives every change a reason. */
async function sentRound(f: Fixture, variantIds: Id<'productVariants'>[], counts: Record<string, number>, as = f.receiver) {
  const sessionId = await f.start({ scope: { kind: 'items', variantIds } });
  await f.countAs(sessionId, counts, as);
  await f.send(sessionId, as);
  await f.reasonAll(sessionId);
  return sessionId;
}

it('needs a reason on every changed line, by direction, and a note for Other', async () => {
  const f = await fixture();
  const sessionId = await f.start({ scope: { kind: 'items', variantIds: [f.robe, f.serum, f.candle] } });
  await f.countAs(sessionId, { Robe: 7, 'Serum L-0390': 6, 'Serum L-0431': 6, Candle: 0 });
  await f.send(sessionId);
  const rows = await f.reviewLines(sessionId);
  expect(rows.map(row => [row.label, row.lotCode ?? null, row.diff]).sort()).toEqual([['Robe · Standard', null, -3], ['Serum · Standard', 'L-0390', 2]]);
  const robe = rows.find(row => row.label.startsWith('Robe'))!;
  const serum = rows.find(row => row.label.startsWith('Serum'))!;
  await expect(f.approve(sessionId)).rejects.toMatchObject({ data: { code: 'COUNT_REASONS_REQUIRED', message: 'Choose a reason for 2 lines before approving.', lines: 2 } });
  const reasons = (entries: { lineId: Id<'stockCountLines'>; reasonCode: string; note?: string; expectedRevision: number }[]) =>
    f.lead.mutation(count.setCountReasons, { branchId: f.branchId, sessionId, entries });
  // Found is only for more than the system; Damaged only for less.
  await expect(reasons([{ lineId: robe._id, reasonCode: 'found', expectedRevision: robe.revision }])).rejects.toMatchObject(refusal('COUNT_REASON_INVALID'));
  await expect(reasons([{ lineId: serum._id, reasonCode: 'damaged', expectedRevision: serum.revision }])).rejects.toMatchObject(refusal('COUNT_REASON_INVALID'));
  await expect(reasons([{ lineId: robe._id, reasonCode: 'other', expectedRevision: robe.revision }])).rejects.toMatchObject(refusal('COUNT_NOTE_REQUIRED'));
  await expect(f.receiver.mutation(count.setCountReasons, { branchId: f.branchId, sessionId, entries: [{ lineId: robe._id, reasonCode: 'damaged', expectedRevision: robe.revision }] }))
    .rejects.toMatchObject(refusal('STOCK_FORBIDDEN'));
  await reasons([{ lineId: robe._id, reasonCode: 'unrecorded_use', expectedRevision: robe.revision }]);
  await expect(f.approve(sessionId)).rejects.toMatchObject({ data: { code: 'COUNT_REASONS_REQUIRED', message: 'Choose a reason for 1 line before approving.' } });
  // A stale line revision is refused.
  await expect(reasons([{ lineId: robe._id, reasonCode: 'damaged', expectedRevision: robe.revision }])).rejects.toMatchObject(refusal('STALE_COUNT'));
  await reasons([{ lineId: serum._id, reasonCode: 'other', note: 'Box behind the shelf', expectedRevision: serum.revision }]);
  await expect(f.review(sessionId)).resolves.toMatchObject({ totals: { changed: 2, missingReasons: 0 } });
  await f.approve(sessionId);
  await f.drain();
  const movements = await f.countMovements();
  expect(movements.map(row => [row.delta, row.reasonCode, row.reason ?? null]).sort()).toEqual([[-3, 'unrecorded_use', null], [2, 'other', 'Box behind the shelf']]);
});

it('takes a call of reasons whole or not at all, up to 50, so a lead can halve one a changed line refused', async () => {
  const f = await fixture();
  const sessionId = await f.start({ scope: { kind: 'items', variantIds: [f.robe, f.candle] } });
  await f.countAs(sessionId, { Robe: 7, Candle: 1 });
  await f.send(sessionId);
  const [first, second] = await f.reviewLines(sessionId);
  const entry = (row: typeof first, reasonCode = 'entry_error') => ({ lineId: row._id, reasonCode, expectedRevision: row.revision });
  const reasons = (entries: ReturnType<typeof entry>[]) => f.lead.mutation(count.setCountReasons, { branchId: f.branchId, sessionId, entries });
  const stored = async () => (await f.reviewLines(sessionId)).map(row => row.reasonCode ?? null).sort();
  // The owner answered the second line meanwhile: nothing of the call goes in, and their answer stays.
  await f.owner.mutation(count.setCountReasons, { branchId: f.branchId, sessionId, entries: [{ ...entry(second, 'other'), note: 'Checked with Nok' }] });
  await expect(reasons([entry(first), entry(second)])).rejects.toMatchObject(refusal('STALE_COUNT'));
  expect(await stored()).toEqual(['other', null].sort());
  await reasons([entry(first)]);
  expect(await stored()).toEqual(['entry_error', 'other']);
  await expect(f.review(sessionId)).resolves.toMatchObject({ totals: { changed: 2, missingReasons: 0 } });
  await expect(reasons(Array.from({ length: 51 }, () => entry(first)))).rejects.toMatchObject(refusal('INVALID_COUNT_ENTRIES'));
});

it('flags the over-rule line by the rule copied when the round started', async () => {
  const f = await fixture();
  const sessionId = await f.start({ scope: { kind: 'items', variantIds: [f.robe, f.serum] }, blind: false });
  const { policyRevision } = await f.owner.query(stock.access, { branchId: f.branchId });
  await f.owner.mutation(count.setCountRule, { branchId: f.branchId, units: 10, expectedRevision: policyRevision });
  await f.countAs(sessionId, { Robe: 5, 'Serum L-0390': 6 });
  await f.send(sessionId);
  const rows = await f.reviewLines(sessionId);
  expect(rows.map(row => [row.label, row.overRule]).sort()).toEqual([['Robe · Standard', true], ['Serum · Standard', false]]);
  await expect(f.review(sessionId)).resolves.toMatchObject({
    recountUnits: 4, totals: { counted: 2, changed: 2, overRule: 1, match: 0, short: { lines: 1, units: 5 }, over: { lines: 1, units: 2 } },
  });
});

it('sends lines back for a recount: keeps the first count, stays blind, only the assignee recounts, then returns to review', async () => {
  const f = await fixture();
  const sessionId = await f.start({ scope: { kind: 'items', variantIds: [f.robe, f.serum] } });
  await f.countAs(sessionId, { Robe: 3, 'Serum L-0390': 4, 'Serum L-0431': 7 });
  await f.send(sessionId);
  await f.reasonAll(sessionId);
  const before = await f.review(sessionId);
  expect(before.totals).toMatchObject({ counted: 3, changed: 2, overRule: 1, missingReasons: 0 });
  const robe = (await f.reviewLines(sessionId)).find(row => row.label.startsWith('Robe'))!;
  // Only counted lines in a round under review can go back; a stale revision is refused.
  await expect(f.lead.mutation(count.sendBackForRecount, { branchId: f.branchId, sessionId, lineIds: [robe._id], assignee: f.secondId, expectedRevision: before.revision - 1 }))
    .rejects.toMatchObject(refusal('STALE_COUNT'));
  await expect(f.receiver.mutation(count.sendBackForRecount, { branchId: f.branchId, sessionId, lineIds: [robe._id], expectedRevision: before.revision }))
    .rejects.toMatchObject(refusal('STOCK_FORBIDDEN'));
  await f.lead.mutation(count.sendBackForRecount, { branchId: f.branchId, sessionId, lineIds: [robe._id], assignee: f.secondId, expectedRevision: before.revision });
  const stored = (await f.t.run(ctx => ctx.db.get(robe._id)))!;
  expect(stored).toMatchObject({ status: 'recount', recountRound: 1, recountAssignee: f.secondId, firstCount: { qty: 3, systemAtCount: 10, by: 'nok@example.com' } });
  expect(stored.countedQty).toBeUndefined();
  expect(stored.reasonCode).toBeUndefined();
  await expect(f.lead.query(count.countSession, { branchId: f.branchId, sessionId })).resolves.toMatchObject({ state: 'recount', totals: { counted: 2 } });
  // The counter sees only the line sent back, still without system numbers or the first count.
  const recount = await f.second.query(count.countLines, { branchId: f.branchId, sessionId, status: 'recount', paginationOpts: { numItems: 25, cursor: null } });
  expect(recount.page).toHaveLength(1);
  expect(recount.page[0]).toMatchObject({ _id: robe._id, recountAssignee: f.secondId });
  for (const key of ['systemAtCount', 'diff', 'snapshotOnHand', 'firstCount', 'changed', 'overRule']) expect(recount.page[0]).not.toHaveProperty(key);
  // Someone else can't take the assignee's line, and a line not sent back takes no count: each comes back refused.
  await expect(f.countAs(sessionId, { Robe: 9 }, f.receiver)).resolves.toMatchObject(lineRefused('COUNT_RECOUNT_NOT_YOURS', 'This line was sent back to another counter.'));
  await expect(f.countAs(sessionId, { 'Serum L-0390': 2 }, f.second)).resolves.toMatchObject(lineRefused('COUNT_LINE_LOCKED'));
  await expect(f.send(sessionId, f.second)).rejects.toMatchObject(refusal('COUNT_RECOUNT_PENDING'));
  // A save typed before the send-back meets a line nobody has counted since: no count, no name.
  await expect(f.second.mutation(count.saveCounts, {
    branchId: f.branchId, sessionId, entries: [{ lineId: robe._id, quantity: 9, mode: 'replace', clientKey: 'old', expectedRevision: robe.revision }],
  })).resolves.toMatchObject({ results: [{ kind: 'conflict', theirs: { countedQty: null, byLabel: null, at: null } }] });
  await f.countAs(sessionId, { Robe: 10 }, f.second);
  await f.send(sessionId, f.second);
  const after = await f.review(sessionId);
  expect(after).toMatchObject({ state: 'review', totals: { counted: 3, changed: 1, overRule: 0, missingReasons: 0, match: 2 } });
  const recounted = (await f.lead.query(count.countReviewLines, { branchId: f.branchId, sessionId, paginationOpts: { numItems: 25, cursor: null } })).page;
  expect(recounted.map(row => row.label)).toEqual(['Serum · Standard']);
  await expect(f.t.run(ctx => ctx.db.get(robe._id))).resolves.toMatchObject({ status: 'counted', countedQty: 10, changed: false, countedByLabel: 'aom@example.com', firstCount: { qty: 3 } });
});

it('lets a counter recount and keeps totals right when a changed line goes back and comes back changed', async () => {
  const f = await fixture();
  const sessionId = await sentRound(f, [f.robe], { Robe: 2 });
  const { revision } = await f.review(sessionId);
  const robe = (await f.reviewLines(sessionId))[0];
  await f.lead.mutation(count.sendBackForRecount, { branchId: f.branchId, sessionId, lineIds: [robe._id], expectedRevision: revision });
  // No assignee: any counter on the round may recount it.
  await f.countAs(sessionId, { Robe: 4 }, f.second);
  await f.send(sessionId, f.second);
  await expect(f.review(sessionId)).resolves.toMatchObject({ totals: { counted: 1, changed: 1, overRule: 1, missingReasons: 1, short: { lines: 1, units: 6 } } });
});

it('makes another lead approve when two leads look after the branch and the approver counted', async () => {
  const f = await fixture({ twoLeads: true });
  // Serum's two lots are one item.
  const sessionId = await sentRound(f, [f.robe, f.candle, f.serum], { Robe: 9, Candle: 0, 'Serum L-0390': 4, 'Serum L-0431': 5 }, f.lead);
  await expect(f.review(sessionId)).resolves.toMatchObject({ approval: { status: 'anotherLead', activeLeads: 2, counted: { lines: 3 } } });
  await expect(f.approve(sessionId)).rejects.toMatchObject({
    data: { code: 'COUNT_APPROVER_COUNTED', message: 'You counted 3 items in this count, so another lead must approve it.' },
  });
  await expect(f.approve(sessionId, f.lead, { confirmSelfApproval: true })).rejects.toMatchObject(refusal('COUNT_APPROVER_COUNTED'));
  await expect(f.review(sessionId, f.lead2)).resolves.toMatchObject({ approval: { status: 'ready', counted: { lines: 0 } } });
  await expect(f.approve(sessionId, f.lead2)).resolves.toMatchObject({ sessionId, selfApproved: false });
  await f.drain();
  expect(await f.session(sessionId)).toMatchObject({ state: 'posted', open: false, approvedByLabel: 'kai@example.com', selfApproved: false });
  await expect(f.review(sessionId)).resolves.toMatchObject({ state: 'posted', approval: { status: 'closed' } });
});

it('lets the only active lead approve their own count with a confirm, marked self-approved; invited and removed leads don’t count', async () => {
  const f = await fixture();
  const sessionId = await sentRound(f, [f.robe], { Robe: 9 }, f.lead);
  await expect(f.review(sessionId)).resolves.toMatchObject({ approval: { status: 'confirmSelfApproval', activeLeads: 1 } });
  await expect(f.approve(sessionId)).rejects.toMatchObject(refusal('COUNT_SELF_APPROVAL'));
  await expect(f.approve(sessionId, f.lead, { confirmSelfApproval: true })).resolves.toMatchObject({ sessionId, selfApproved: true });
  await f.drain();
  expect(await f.session(sessionId)).toMatchObject({ state: 'posted', selfApproved: true });
  const history = await f.t.run(ctx => ctx.db.query('recordChanges')
    .withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', 'stockCount').eq('entityId', sessionId)).collect());
  expect(history.map(row => row.kind)).toEqual(['count_started', 'count_sent', 'count_approved']);
  expect(history[2]).toMatchObject({ actor: 'ploy@example.com', after: { selfApproved: true, partial: false } });
});

it('answers the Counts card as the review does: who may approve, and the same refusals', async () => {
  const f = await fixture({ twoLeads: true });
  /** `countApproval` against `countReview` for one person: the same verdict, or the same refusal. */
  const same = async (sessionId: Id<'stockCountSessions'>, as: typeof f.lead) => {
    const args = { branchId: f.branchId, sessionId };
    const full = await as.query(count.countReview, args).then(r => ({ canApprove: r.permissions.canApprove }), (e: { data: unknown }) => e.data);
    const short = await as.query(count.countApproval, args).then(r => r, (e: { data: unknown }) => e.data);
    expect(short).toEqual(full);
    return short;
  };
  const mine = await sentRound(f, [f.robe], { Robe: 9 }, f.lead);
  expect(await same(mine, f.lead)).toEqual({ canApprove: false });
  expect(await same(mine, f.lead2)).toEqual({ canApprove: true });
  expect(await same(mine, f.owner)).toEqual({ canApprove: true });
  expect(await same(mine, f.receiver)).toMatchObject({ code: 'STOCK_FORBIDDEN' });
  await f.approve(mine, f.lead2);
  await f.drain();
  expect(await same(mine, f.lead)).toEqual({ canApprove: false });

  // Still being counted: not for review, for anyone.
  const counting = await f.start({ scope: { kind: 'items', variantIds: [f.candle] } });
  expect(await same(counting, f.lead)).toHaveProperty('code');

  // The only active lead approves their own count, with a confirm.
  const alone = await fixture();
  const own = await sentRound(alone, [alone.robe], { Robe: 9 }, alone.lead);
  expect(await alone.lead.query(count.countApproval, { branchId: alone.branchId, sessionId: own })).toEqual({ canApprove: true });
});

it('lets the owner approve any round, marked self-approved only when they counted', async () => {
  const f = await fixture({ twoLeads: true });
  const counted = await sentRound(f, [f.robe], { Robe: 9 }, f.owner);
  await expect(f.review(counted, f.owner)).resolves.toMatchObject({ approval: { status: 'ready', counted: { lines: 1 } } });
  await expect(f.approve(counted, f.owner)).resolves.toMatchObject({ selfApproved: true });
  await f.drain();
  const other = await sentRound(f, [f.robe], { Robe: 9 });
  await expect(f.approve(other, f.owner)).resolves.toMatchObject({ selfApproved: false });
  // A receiver can't review or approve.
  await expect(f.review(other, f.receiver)).rejects.toMatchObject(refusal('STOCK_FORBIDDEN'));
});

it('approves once: a repeated key returns the same result, a second approve and a stale one are refused', async () => {
  const f = await fixture();
  const sessionId = await sentRound(f, [f.robe], { Robe: 8 });
  const { revision } = await f.review(sessionId);
  await expect(f.lead.mutation(count.approveCount, { branchId: f.branchId, sessionId, operationKey: 'approve-1', expectedRevision: revision - 1, confirmSelfApproval: true }))
    .rejects.toMatchObject({ data: { code: 'STALE_COUNT', message: 'This count changed since you opened it. Reload to see the latest.' } });
  const args = { branchId: f.branchId, sessionId, operationKey: 'approve-1', expectedRevision: revision };
  const first = await f.lead.mutation(count.approveCount, args);
  await expect(f.lead.mutation(count.approveCount, args)).resolves.toEqual(first);
  await expect(f.lead.mutation(count.approveCount, { ...args, operationKey: 'approve-2' })).rejects.toMatchObject(refusal('COUNT_NOT_IN_REVIEW'));
  await f.drain();
  await expect(f.lead.mutation(count.approveCount, args)).resolves.toEqual(first);
  expect(await f.countMovements()).toHaveLength(1);
  expect((await f.level(f.robe))!.onHand).toBe(8);
});

it('posts a round of more than 120 changed lines in pages of 50, and a replayed page or a retry posts nothing twice', async () => {
  const f = await fixture();
  const bulk = await f.t.run(async ctx => {
    const ids: Id<'productVariants'>[] = [];
    for (let i = 0; i < 125; i++) ids.push(await seedCountItem(ctx, f.branchId, f.categoryId, { name: `Bulk${i}`, onHand: 5 }));
    return ids;
  });
  const sessionId = await f.start({ scope: { kind: 'items', variantIds: bulk } });
  const rows = await f.lines(sessionId);
  for (let i = 0; i < rows.length; i += 50) {
    await f.receiver.mutation(count.saveCounts, {
      branchId: f.branchId, sessionId, entries: rows.slice(i, i + 50).map(row => ({ lineId: row._id, quantity: 4, mode: 'replace' as const, clientKey: `b${row._id}`, expectedRevision: row.revision })),
    });
  }
  await f.send(sessionId);
  await f.reasonAll(sessionId);
  await f.approve(sessionId);
  // The scheduled first page is left pending; the pages are run by hand to see each one.
  const page = (cursor: string) => f.t.mutation(internal.commerce.stockCount.postCountPage, { sessionId, cursor });
  await page('');
  const first = await f.session(sessionId);
  expect(first).toMatchObject({ state: 'posting', postedLines: 50, skippedLines: 0 });
  expect(await f.countMovements()).toHaveLength(50);
  // Replaying the first page does nothing: its cursor is no longer the round's.
  await page('');
  expect(await f.countMovements()).toHaveLength(50);
  await page(first.postCursor!);
  expect(await f.session(sessionId)).toMatchObject({ state: 'posting', postedLines: 100 });
  // A retry waits while a page is waiting to run; the stale scheduled runs find nothing to do.
  await expect(f.receiver.mutation(count.retryCountPosting, { branchId: f.branchId, sessionId })).rejects.toMatchObject(refusal('STOCK_FORBIDDEN'));
  await expect(f.lead.mutation(count.retryCountPosting, { branchId: f.branchId, sessionId })).rejects.toMatchObject(refusal('COUNT_STILL_POSTING'));
  await f.drain();
  expect(await f.session(sessionId)).toMatchObject({ state: 'posted', open: false, postedLines: 125, skippedLines: 0 });
  await page('');
  await page(first.postCursor!);
  await expect(f.lead.mutation(count.retryCountPosting, { branchId: f.branchId, sessionId })).rejects.toMatchObject(refusal('COUNT_NOT_POSTING'));
  const movements = await f.countMovements();
  expect(movements).toHaveLength(125);
  expect(new Set(movements.map(row => row.sourceKey)).size).toBe(125);
  expect(movements.every(row => row.delta === -1 && row.sourceId === sessionId && row.actorLabel === 'ploy@example.com' && row.sourceKey.startsWith(`count:${sessionId}:`))).toBe(true);
  const lineDocs = await f.t.run(ctx => ctx.db.query('stockCountLines').withIndex('by_sessionId_and_status', q => q.eq('sessionId', sessionId)).collect());
  expect(lineDocs.every(row => row.movementId && row.frozenDelta === -1 && row.postedDelta === -1)).toBe(true);
});

it('keeps a sale made after the count and treats a sale made before it as already counted', async () => {
  const f = await fixture();
  const sessionId = await f.start({ scope: { kind: 'items', variantIds: [f.robe] } });
  await f.move(f.robe, -2, 'sale');
  tick();
  // Counted 5 when the system had 8 (the sale before the count is inside it): −3.
  await f.countAs(sessionId, { Robe: 5 });
  tick();
  await f.move(f.robe, -1, 'sale');
  await f.send(sessionId);
  await f.reasonAll(sessionId);
  const rows = await f.reviewLines(sessionId);
  expect(rows[0]).toMatchObject({ systemAtCount: 8, countedQty: 5, diff: -3, onHandNow: 7, afterPosting: 4, negativeAfterPosting: false });
  const sales = await f.lead.query(count.countSalesWindow, { branchId: f.branchId, sessionId, paginationOpts: { numItems: 25, cursor: null } });
  expect(sales.page.map(row => [row.delta, row.counted])).toEqual([[-1, 'beforeSale'], [-2, 'afterSale']]);
  await f.approve(sessionId);
  await f.drain();
  expect((await f.level(f.robe))!.onHand).toBe(4);
});

it('lists only the round’s items in the sales window, to leads, once the round is sent', async () => {
  const f = await fixture();
  const sessionId = await f.start({ scope: { kind: 'items', variantIds: [f.robe] } });
  await f.move(f.serum, -1, 'sale');
  await f.move(f.robe, -1, 'sale');
  await f.move(f.robe, 3, 'purchase_receipt');
  tick();
  const query = (as = f.lead) => as.query(count.countSalesWindow, { branchId: f.branchId, sessionId, paginationOpts: { numItems: 25, cursor: null } });
  await expect(query()).rejects.toMatchObject(refusal('COUNT_REVIEW_NOT_READY'));
  await f.countAs(sessionId, { Robe: 12 });
  await f.send(sessionId);
  await expect(query(f.receiver)).rejects.toMatchObject(refusal('STOCK_FORBIDDEN'));
  let rows: { variantId: Id<'productVariants'>; kind: string; counted: string }[] = [];
  let cursor: string | null = null;
  for (;;) {
    const result: { page: typeof rows; isDone: boolean; continueCursor: string } = await f.lead.query(count.countSalesWindow, { branchId: f.branchId, sessionId, paginationOpts: { numItems: 25, cursor } });
    rows = [...rows, ...result.page];
    if (result.isDone) break;
    cursor = result.continueCursor;
  }
  expect(rows).toEqual([expect.objectContaining({ variantId: f.robe, kind: 'sale', counted: 'afterSale' })]);
});

it('posts an untracked line that ends below 0 and leaves the item in Needs recount', async () => {
  const f = await fixture();
  const sessionId = await sentRound(f, [f.robe], { Robe: 1 });
  await f.move(f.robe, -3, 'sale');
  const rows = await f.reviewLines(sessionId);
  expect(rows[0]).toMatchObject({ diff: -9, onHandNow: 7, afterPosting: -2, negativeAfterPosting: true });
  await f.approve(sessionId);
  await f.drain();
  expect(await f.level(f.robe)).toMatchObject({ onHand: -2, needsRecount: true });
  const [movement] = await f.countMovements();
  expect(movement).toMatchObject({ delta: -9, after: -2 });
});

it('clamps a lot line that would take the lot below 0 and marks the item for a recount', async () => {
  const f = await fixture();
  const sessionId = await sentRound(f, [f.serum], { 'Serum L-0390': 1, 'Serum L-0431': 6 });
  // Three of the lot's four units leave after the count: posting −3 would take it to −2.
  await f.move(f.serum, -3, 'write_off', { lotAllocations: [{ lotId: f.lot0390, quantity: 3 }] });
  await f.approve(sessionId);
  await f.drain();
  await expect(f.lotBalance(f.lot0390)).resolves.toMatchObject({ onHand: 0, inStock: false });
  expect(await f.level(f.serum)).toMatchObject({ onHand: 6, needsRecount: true });
  const stored = await f.t.run(ctx => ctx.db.query('stockCountLines').withIndex('by_sessionId_and_changed_and_reasonCode', q => q.eq('sessionId', sessionId).eq('changed', true)).unique());
  expect(stored).toMatchObject({ frozenDelta: -3, postedDelta: -1, postSkip: 'lot_below_zero' });
  // A clamped lot is to be counted again, so it gets no count time.
  expect((await f.lotBalance(f.lot0390))!.countedAt).toBeUndefined();
  expect(await f.session(sessionId)).toMatchObject({ postedLines: 1, skippedLines: 0 });
});

it('posts lots netting to zero as two movements', async () => {
  const f = await fixture();
  const sessionId = await sentRound(f, [f.serum], { 'Serum L-0390': 6, 'Serum L-0431': 4 });
  await f.approve(sessionId);
  await f.drain();
  expect((await f.countMovements()).map(row => row.delta).sort()).toEqual([-2, 2]);
  expect([(await f.lotBalance(f.lot0390))!.onHand, (await f.lotBalance(f.lot0431))!.onHand]).toEqual([6, 4]);
  // Nothing needs a recount, so no count time is kept.
  for (const lotId of [f.lot0390, f.lot0431]) expect((await f.lotBalance(lotId))!.countedAt).toBeUndefined();
  expect((await f.level(f.serum))!.onHand).toBe(10);
});

it('turns a found lot into a real lot at posting, and posts a found lot tied to a lot that arrived against that lot', async () => {
  const f = await fixture();
  const sessionId = await f.start({ scope: { kind: 'items', variantIds: [f.serum] } });
  const expiresAt = Date.now() + 60 * DAY;
  await f.receiver.mutation(count.addFoundLot, { branchId: f.branchId, sessionId, variantId: f.serum, code: 'L-0500', expiresAt });
  await f.receiver.mutation(count.addFoundLot, { branchId: f.branchId, sessionId, variantId: f.serum, code: 'L-0600', expiresAt });
  await f.countAs(sessionId, { 'Serum L-0390': 4, 'Serum L-0431': 6, 'Serum L-0500': 3, 'Serum L-0600': 2 });
  // L-0600 is delivered after it was counted: the found line is tied to the real lot.
  await f.move(f.serum, 5, 'purchase_receipt', { lotReceipt: { code: 'L-0600', expiresAt } });
  await f.send(sessionId);
  await f.reasonAll(sessionId);
  await f.approve(sessionId);
  await f.drain();
  const lots = await f.t.run(async ctx => Promise.all(['L-0500', 'L-0600'].map(async code => {
    const lot = (await ctx.db.query('stockLots').withIndex('by_variantId_and_code', q => q.eq('variantId', f.serum).eq('code', code)).unique())!;
    return { code: lot.code, expiresAt: lot.expiresAt, onHand: (await ctx.db.query('stockLotBalances').withIndex('by_branchId_and_lotId', q => q.eq('branchId', f.branchId).eq('lotId', lot._id)).unique())!.onHand };
  })));
  expect(lots).toEqual([{ code: 'L-0500', expiresAt, onHand: 3 }, { code: 'L-0600', expiresAt, onHand: 7 }]);
  expect((await f.level(f.serum))!.onHand).toBe(20);
  const available = await f.t.run(async ctx => stockAvailability(ctx, { branchId: f.branchId, variantId: f.serum }, 20));
  expect(available.lots.reduce((sum, lot) => sum + lot.onHand, 0)).toBe(20);
});

it('releases the newest holds when a count leaves fewer units than are held, and the item still reconciles', async () => {
  const f = await fixture();
  const hold = (variantId: Id<'productVariants'>, quantity: number, tag: string) => f.t.run(ctx => reserveStock(ctx, {
    branchId: f.branchId, variantId, sourceKey: `hold-${tag}`, actor: 'till', quantity, expiresAt: Date.now() + 30 * 60_000,
  }));
  // Robe: 6 Unassigned (4 sit in the bin). Holds of 2 (older) and 3 (newer).
  const older = await hold(f.robe, 2, 'older');
  const newer = await hold(f.robe, 3, 'newer');
  const serumHold = await hold(f.serum, 3, 'serum');
  const sessionId = await sentRound(f, [f.robe, f.serum], { Robe: 6, 'Serum L-0390': 1, 'Serum L-0431': 6 });
  await f.approve(sessionId);
  await f.drain();
  const holds = await f.t.run(async ctx => Promise.all([older, newer, serumHold].map(async id => (await ctx.db.get(id))!)));
  expect(holds.map(row => [row.state, row.closedReason ?? null])).toEqual([['active', null], ['active', null], ['released', 'verified_count']]);
  // Robe: −4 came out of the bin first, so both holds stay; Serum: the lot hold could not survive.
  const robe = await f.level(f.robe);
  expect(robe!.onHand).toBe(6);
  const positions = await f.t.run(ctx => ctx.db.query('stockBinPositions').withIndex('by_branchId_and_variantId_and_binId_and_lotId', q => q.eq('branchId', f.branchId).eq('variantId', f.robe)).collect());
  const inBins = positions.reduce((sum, row) => sum + row.quantity, 0);
  expect(inBins).toBeLessThanOrEqual(robe!.onHand);
  expect(robe!.onHand - inBins).toBeGreaterThanOrEqual(5);
  await expect(f.t.run(ctx => stockAvailability(ctx, { branchId: f.branchId, variantId: f.serum }, 7))).resolves.toMatchObject({ held: 0 });
  await expect(f.t.run(ctx => stockAvailability(ctx, { branchId: f.branchId, variantId: f.robe }, 6))).resolves.toMatchObject({ held: 5 });
});

it('releases holds when a count of untracked stock leaves fewer units than are held', async () => {
  const f = await fixture();
  await f.t.run(async ctx => {
    for (const row of await ctx.db.query('stockBinPositions').collect()) await ctx.db.delete(row._id);
  });
  const hold = (quantity: number, tag: string) => f.t.run(ctx => reserveStock(ctx, {
    branchId: f.branchId, variantId: f.robe, sourceKey: `hold-${tag}`, actor: 'till', quantity, expiresAt: Date.now() + 30 * 60_000,
  }));
  const older = await hold(3, 'older');
  const newer = await hold(4, 'newer');
  const sessionId = await sentRound(f, [f.robe], { Robe: 5 });
  await f.approve(sessionId);
  await f.drain();
  const [a, b] = await f.t.run(async ctx => Promise.all([ctx.db.get(older), ctx.db.get(newer)]));
  expect([a!.state, b!.state, b!.closedReason]).toEqual(['active', 'released', 'verified_count']);
  expect((await f.level(f.robe))!.onHand).toBe(5);
});

it('moves a bin shortfall to Unassigned before posting, and a Bin round moves found units into the bin', async () => {
  const f = await fixture();
  const positions = () => f.t.run(ctx => ctx.db.query('stockBinPositions').withIndex('by_branchId_and_variantId_and_binId_and_lotId', q => q.eq('branchId', f.branchId).eq('variantId', f.robe)).collect());
  // Whole item: 10 on hand, 4 in the bin. Counted 3: 6 come out of Unassigned and 1 out of the bin.
  const item = await sentRound(f, [f.robe], { Robe: 3 });
  await f.approve(item);
  await f.drain();
  expect((await f.level(f.robe))!.onHand).toBe(3);
  expect((await positions()).map(row => row.quantity)).toEqual([3]);
  const relocations = await f.t.run(ctx => ctx.db.query('stockBinRelocations').withIndex('by_branchId_and_requestKey', q => q.eq('branchId', f.branchId)).collect());
  expect(relocations).toEqual([expect.objectContaining({ from: f.binId, to: null, quantity: 1, actor: 'ploy@example.com' })]);
  // Bin round: the bin holds 3, counted 5: +2 on hand and into the bin.
  const bin = await f.start({ scope: { kind: 'bin', binId: f.binId } });
  await f.countAs(bin, { Robe: 5 });
  await f.send(bin);
  await f.reasonAll(bin);
  await f.approve(bin);
  await f.drain();
  expect((await f.level(f.robe))!.onHand).toBe(5);
  expect((await positions()).map(row => row.quantity)).toEqual([5]);
  // Bin round, short: the bin holds 5, counted 2: −3 out of the bin, Unassigned stays 0.
  const short = await f.start({ scope: { kind: 'bin', binId: f.binId } });
  await f.countAs(short, { Robe: 2 });
  await f.send(short);
  await f.reasonAll(short);
  await f.approve(short);
  await f.drain();
  const level = (await f.level(f.robe))!;
  const inBins = (await positions()).reduce((sum, row) => sum + row.quantity, 0);
  expect([level.onHand, inBins]).toEqual([2, 2]);
  // A bin count never clears Needs recount.
  expect(level.needsRecount).toBeFalsy();
});

/** Raises Needs recount on the serum, as a shortage would, at this moment. */
async function flagSerum(f: Fixture) {
  const level = (await f.level(f.serum))!;
  await f.t.run(ctx => ctx.db.patch(level._id, { needsRecount: true, recountSince: Date.now() }));
  tick();
}

/** Posts a partial round that counted one serum lot as the system has it. */
async function postMatched(f: Fixture, code: 'L-0390' | 'L-0431', afterCount?: () => Promise<void>) {
  const sessionId = await f.start({ scope: { kind: 'items', variantIds: [f.serum] } });
  await f.countAs(sessionId, { [`Serum ${code}`]: code === 'L-0390' ? 4 : 6 });
  await afterCount?.();
  await f.send(sessionId);
  await f.approve(sessionId);
  await f.drain();
  expect(await f.countMovements()).toEqual([]);
}

async function countSerumLot(f: Fixture, lotId: Id<'stockLots'>) {
  tick();
  const position = (await f.lotBalance(lotId))!;
  await f.lead.mutation(api.commerce.stockExpansion.countLot, {
    branchId: f.branchId, variantId: f.serum, lotId, expectedRevision: position.revision ?? 0, expectedOnHand: position.onHand,
    quantity: position.onHand, requestId: `lot-${lotId}`, reason: 'Shelf count',
  });
}

// The first lot's line is not the item's last and the second one's is: posting takes a different path for each.
it.each([['L-0390', 'lot0390', 'lot0431'], ['L-0431', 'lot0431', 'lot0390']] as const)(
  'records a lot that matched in a round (%s), so counting the other one clears Needs recount', async (code, matched, other) => {
    const f = await fixture();
    await flagSerum(f);
    await postMatched(f, code);
    expect((await f.lotBalance(f[matched]))!.countedAt).toBeGreaterThan((await f.level(f.serum))!.recountSince!);
    // The lot the round did not count has no time, and the flag stays until it is counted.
    expect((await f.lotBalance(f[other]))!.countedAt).toBeUndefined();
    expect((await f.level(f.serum))!.needsRecount).toBe(true);
    await countSerumLot(f, f[other]);
    expect((await f.level(f.serum))!.needsRecount).toBe(false);
  });

it.each([['L-0390', 'lot0390', 'lot0431'], ['L-0431', 'lot0431', 'lot0390']] as const)(
  'dates a matching count (%s) from when it was counted, so one from before the flag never clears it', async (code, matched, other) => {
    const f = await fixture();
    await postMatched(f, code, async () => { tick(); await flagSerum(f); });
    expect((await f.lotBalance(f[matched]))!.countedAt).toBeLessThan((await f.level(f.serum))!.recountSince!);
    await countSerumLot(f, f[other]);
    expect((await f.level(f.serum))!.needsRecount).toBe(true);
  });

it.each([['matching', 1], ['different', 0]] as const)('records no lot count for a bin line (%s): the lot’s other units were not counted', async (_, quantity) => {
  const f = await fixture();
  await f.t.run(ctx => ctx.db.insert('stockBinPositions', { branchId: f.branchId, variantId: f.serum, binId: f.binId, lotId: f.lot0390, quantity: 1 }));
  await flagSerum(f);
  const sessionId = await f.start({ scope: { kind: 'bin', binId: f.binId } });
  await f.countAs(sessionId, { 'Serum L-0390': quantity });
  await f.send(sessionId);
  await f.reasonAll(sessionId);
  await f.approve(sessionId);
  await f.drain();
  expect((await f.lotBalance(f.lot0390))!.countedAt).toBeUndefined();
  await countSerumLot(f, f.lot0431);
  expect((await f.level(f.serum))!.needsRecount).toBe(true);
});

it.each([['an addition keeps the first counter’s time', 'add', 1, true], ['a count that replaces it takes the new time', 'replace', 4, false]] as const)(
  'dates a lot line counted by two people: %s', async (_, mode, quantity, stillFlagged) => {
    const f = await fixture();
    const sessionId = await f.start({ scope: { kind: 'items', variantIds: [f.serum] } });
    await f.countAs(sessionId, { 'Serum L-0390': 3 });
    tick();
    await flagSerum(f);
    const line = await f.line(sessionId, 'Serum', 'L-0390');
    await f.as('aom@example.com', 'second').mutation(count.saveCounts, {
      branchId: f.branchId, sessionId, entries: [{ lineId: line._id, quantity, mode, clientKey: 'second', expectedRevision: line.revision }],
    });
    await f.send(sessionId);
    await f.reasonAll(sessionId);
    await f.approve(sessionId);
    await f.drain();
    await countSerumLot(f, f.lot0431);
    expect((await f.level(f.serum))!.needsRecount).toBe(stillFlagged);
  });

it('clears Needs recount at posting when a round counted every line, even before the flag was raised', async () => {
  const f = await fixture();
  const sessionId = await f.start({ scope: { kind: 'items', variantIds: [f.serum] } });
  await f.countAs(sessionId, { 'Serum L-0390': 4, 'Serum L-0431': 6 });
  tick();
  await flagSerum(f);
  await f.send(sessionId);
  await f.approve(sessionId);
  await f.drain();
  expect((await f.level(f.serum))!.needsRecount).toBe(false);
});

it('records a newly found lot’s count time once posting creates the lot', async () => {
  const f = await fixture();
  await flagSerum(f);
  const sessionId = await f.start({ scope: { kind: 'items', variantIds: [f.serum] } });
  await f.receiver.mutation(count.addFoundLot, { branchId: f.branchId, sessionId, variantId: f.serum, code: 'L-0500', expiresAt: Date.now() + 60 * DAY });
  await f.countAs(sessionId, { 'Serum L-0500': 3 });
  await f.send(sessionId);
  await f.reasonAll(sessionId);
  await f.approve(sessionId);
  await f.drain();
  const found = await f.t.run(ctx => ctx.db.query('stockLots').withIndex('by_variantId_and_code', q => q.eq('variantId', f.serum).eq('code', 'L-0500')).unique());
  expect((await f.lotBalance(found!._id))!.countedAt).toBeGreaterThan((await f.level(f.serum))!.recountSince!);
});

it('clears Needs recount only on items the round fully counted and that end at 0 or more', async () => {
  const f = await fixture();
  await f.t.run(async ctx => {
    for (const variantId of [f.robe, f.serum]) {
      const row = await ctx.db.query('stockLevels').withIndex('by_variantId_and_branchId', q => q.eq('variantId', variantId).eq('branchId', f.branchId)).unique();
      await ctx.db.patch(row!._id, { needsRecount: true });
    }
  });
  // Oil (0, needs recount) matches; Robe changes; Serum has one lot left uncounted in a partial round.
  const sessionId = await f.start({ scope: { kind: 'items', variantIds: [f.oil, f.robe, f.serum] } });
  await f.countAs(sessionId, { Oil: 0, Robe: 9, 'Serum L-0390': 4 });
  await f.send(sessionId);
  await f.reasonAll(sessionId);
  await f.approve(sessionId);
  await f.drain();
  expect([(await f.level(f.oil))!.needsRecount, (await f.level(f.robe))!.needsRecount, (await f.level(f.serum))!.needsRecount]).toEqual([false, false, true]);
  const movements = await f.countMovements();
  expect(movements.map(row => [row.variantId === f.oil ? 'oil' : row.variantId === f.robe ? 'robe' : 'serum', row.delta]).sort()).toEqual([['oil', 0], ['robe', -1]]);
});

it('unlocks Block when a whole-branch count posts, and keeps it locked after a partial one', async () => {
  const f = await fixture();
  const setBlock = async () => f.owner.mutation(stock.setStockMode, {
    branchId: f.branchId, sellMode: 'block', expectedRevision: (await f.policy())?.revision ?? 0,
  });
  await expect(setBlock()).rejects.toMatchObject(refusal('stock_mode_locked'));
  // A whole-branch round sent as partial posts but unlocks nothing.
  const partial = await f.start();
  await f.countAs(partial, { Robe: 10 });
  await f.send(partial, f.receiver, true);
  await f.approve(partial);
  await f.drain();
  expect(await f.session(partial)).toMatchObject({ state: 'posted', partial: true });
  expect((await f.policy())?.blockUnlockedAt).toBeUndefined();
  expect((await f.policy())?.lastFullCountAt).toBeUndefined();
  await expect(setBlock()).rejects.toMatchObject(refusal('stock_mode_locked'));
  // A cancelled round unlocks nothing either.
  const cancelled = await f.start();
  await f.lead.mutation(count.cancelCount, { branchId: f.branchId, sessionId: cancelled, reason: 'Wrong day' });
  expect((await f.policy())?.blockUnlockedAt).toBeUndefined();
  // A full round does.
  const full = await f.start();
  await f.countAs(full, { Robe: 10, 'Serum L-0390': 4, 'Serum L-0431': 6, Candle: 0, Oil: 0 });
  await f.send(full);
  await f.approve(full);
  await f.drain();
  const unlocked = (await f.policy())!;
  expect(unlocked.blockUnlockedAt).toBeGreaterThan(0);
  expect(unlocked.lastFullCountAt).toBe(unlocked.blockUnlockedAt);
  await expect(setBlock()).resolves.toBe(unlocked.revision + 1);
  // A later full count moves lastFullCountAt and keeps the unlock date; the history row is written once.
  const again = await f.start();
  await f.countAs(again, { Robe: 10, 'Serum L-0390': 4, 'Serum L-0431': 6, Candle: 0, Oil: 0 });
  await f.send(again);
  await f.approve(again);
  await f.drain();
  const later = (await f.policy())!;
  expect(later.blockUnlockedAt).toBe(unlocked.blockUnlockedAt);
  expect(later.lastFullCountAt).toBeGreaterThanOrEqual(unlocked.lastFullCountAt!);
  expect(later.sellMode).toBe('block');
  const history = await f.t.run(ctx => ctx.db.query('recordChanges')
    .withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', 'stockBranchPolicy').eq('entityId', f.branchId)).collect());
  expect(history.filter(row => row.kind === 'block_unlocked')).toHaveLength(1);
  await expect(f.owner.query(stock.access, { branchId: f.branchId })).resolves.toMatchObject({ lastFullCountAt: later.lastFullCountAt });
});

it('refuses a full approve while stock that arrived after the start is uncounted, and posts it once counted', async () => {
  const f = await fixture();
  const sessionId = await f.start();
  await f.countAs(sessionId, { Robe: 10, 'Serum L-0390': 4, 'Serum L-0431': 6, Candle: 0, Oil: 0 });
  await f.send(sessionId);
  // A delivery of a new item lands while the round waits for approval.
  const tea = await f.t.run(async ctx => {
    const variantId = await seedCountItem(ctx, f.branchId, f.categoryId, { name: 'Tea', sku: 'TEA-1', status: 'archived' });
    await writeStockMovement(ctx, { branchId: f.branchId, variantId, delta: 6, kind: 'purchase_receipt', sourceKey: 'tea', actor: 'buyer' });
    return variantId;
  });
  await expect(f.review(sessionId)).resolves.toMatchObject({ totals: { newStock: 1 } });
  await expect(f.approve(sessionId)).rejects.toMatchObject({
    data: { code: 'COUNT_NEW_STOCK', message: '1 item got stock after the count started. Count it, or approve it as a partial count.', items: 1 },
  });
  // Counted while the round is under review, it can post in full.
  await f.countAs(sessionId, { Tea: 6 });
  await expect(f.review(sessionId)).resolves.toMatchObject({ state: 'review', totals: { newStock: 0 } });
  await f.approve(sessionId);
  await f.drain();
  expect(await f.session(sessionId)).toMatchObject({ state: 'posted' });
  expect(await f.session(sessionId)).not.toMatchObject({ partial: true });
  expect((await f.policy())?.blockUnlockedAt).toBeGreaterThan(0);
  expect((await f.level(tea))!.onHand).toBe(6);
});

it('says more than 100 items got stock when approve finds more new stock than it reads, as send does', async () => {
  const f = await fixture();
  const sessionId = await f.start();
  await f.countAs(sessionId, { Robe: 10, 'Serum L-0390': 4, 'Serum L-0431': 6, Candle: 0, Oil: 0 });
  await f.send(sessionId);
  // Lines new stock added, written directly: only how many wait matters here.
  await f.t.run(async ctx => {
    for (let i = 0; i < 101; i++) {
      await ctx.db.insert('stockCountLines', {
        sessionId, branchId: f.branchId, variantId: f.robe, label: `New ${i}`, status: 'pending', snapshotOnHand: 1,
        changed: false, overRule: false, recountRound: 0, revision: 0, addedAfterStart: true, newStockPending: true,
      });
    }
  });
  await expect(f.approve(sessionId)).rejects.toMatchObject({ data: {
    code: 'COUNT_NEW_STOCK', items: 101, message: 'More than 100 items got stock after the count started. Count them, or approve it as a partial count.',
  } });
});

it('approves a round with uncounted new stock only as a partial count, which unlocks nothing', async () => {
  const f = await fixture();
  const sessionId = await f.start();
  await f.countAs(sessionId, { Robe: 10, 'Serum L-0390': 4, 'Serum L-0431': 6, Candle: 0, Oil: 0 });
  await f.send(sessionId);
  await f.move(f.candle, 2, 'purchase_receipt');
  // Candle already has a line; a new lot of Serum gets one.
  await f.move(f.serum, 3, 'purchase_receipt', { lotReceipt: { code: 'L-0800', expiresAt: Date.now() + 90 * DAY } });
  await expect(f.approve(sessionId)).rejects.toMatchObject(refusal('COUNT_NEW_STOCK'));
  await expect(f.approve(sessionId, f.lead, { asPartial: true })).resolves.toMatchObject({ sessionId, partial: true });
  await f.drain();
  expect(await f.session(sessionId)).toMatchObject({ state: 'posted', partial: true });
  expect((await f.policy())?.blockUnlockedAt).toBeUndefined();
  expect((await f.level(f.serum))!.onHand).toBe(13);
});

it('treats a round past the line cap as partial at approval', async () => {
  const f = await fixture();
  const sessionId = await f.start();
  await f.countAs(sessionId, { Robe: 10, 'Serum L-0390': 4, 'Serum L-0431': 6, Candle: 0, Oil: 0 });
  await f.send(sessionId);
  await f.t.run(async ctx => {
    const row = (await ctx.db.get(sessionId))!;
    await ctx.db.patch(sessionId, { totals: { ...row.totals, lines: 5_001 } });
  });
  await expect(f.approve(sessionId)).resolves.toMatchObject({ partial: true });
  await f.drain();
  expect((await f.policy())?.blockUnlockedAt).toBeUndefined();
});

it('closes the open-round marker: no new stock lines from approval on, and gone once posted', async () => {
  const f = await fixture();
  const sessionId = await f.start();
  await f.countAs(sessionId, { Robe: 10, 'Serum L-0390': 4, 'Serum L-0431': 6, Candle: 0, Oil: 9 });
  await f.send(sessionId);
  await f.reasonAll(sessionId);
  const marker = () => f.t.run(ctx => ctx.db.query('stockCountOpenRounds').withIndex('by_sessionId', q => q.eq('sessionId', sessionId)).unique());
  await expect(marker()).resolves.toMatchObject({ acceptsNewStock: true });
  await f.approve(sessionId);
  await expect(marker()).resolves.toMatchObject({ acceptsNewStock: false });
  // A delivery between approval and posting gets no line in the posting round.
  const before = (await f.lines(sessionId)).length;
  const tea = await f.t.run(async ctx => {
    const variantId = await seedCountItem(ctx, f.branchId, f.categoryId, { name: 'Tea', sku: 'TEA-1' });
    await writeStockMovement(ctx, { branchId: f.branchId, variantId, delta: 6, kind: 'purchase_receipt', sourceKey: 'tea', actor: 'buyer' });
    return variantId;
  });
  expect((await f.lines(sessionId)).length).toBe(before);
  await f.drain();
  await expect(marker()).resolves.toBeNull();
  expect(await f.session(sessionId)).toMatchObject({ state: 'posted', open: false });
  expect((await f.level(tea))!.onHand).toBe(6);
});

it('keeps lines new stock added editable in review, each save replacing the last, until the lead approves', async () => {
  const f = await fixture();
  const sessionId = await f.start();
  await f.countAs(sessionId, { Robe: 10, 'Serum L-0390': 4, 'Serum L-0431': 6, Candle: 0, Oil: 0 });
  await f.send(sessionId);
  const header = (as = f.receiver) => as.query(count.countSession, { branchId: f.branchId, sessionId });
  await expect(header()).resolves.toMatchObject({ state: 'review', permissions: { canCount: false } });
  await f.t.run(async ctx => {
    const variantId = await seedCountItem(ctx, f.branchId, f.categoryId, { name: 'Tea', sku: 'TEA-1' });
    await writeStockMovement(ctx, { branchId: f.branchId, variantId, delta: 6, kind: 'purchase_receipt', sourceKey: 'tea', actor: 'buyer' });
  });
  await expect(header()).resolves.toMatchObject({ state: 'review', permissions: { canCount: true } });
  // Autosave while typing 1, then 12; an "add" save still replaces.
  const save = async (quantity: number, mode: 'replace' | 'add' = 'replace') => {
    const row = await f.line(sessionId, 'Tea');
    return f.receiver.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries: [{ lineId: row._id, quantity, mode, clientKey: `tea-${quantity}-${mode}`, expectedRevision: row.revision }] });
  };
  await save(1);
  await save(12);
  await save(5, 'add');
  expect(await f.line(sessionId, 'Tea')).toMatchObject({ status: 'counted', countedQty: 5 });
  // Other lines stay closed in review.
  await expect(f.countAs(sessionId, { Robe: 9 })).resolves.toMatchObject(lineRefused('COUNT_NOT_COUNTING'));
  await expect(f.review(sessionId)).resolves.toMatchObject({ totals: { newStock: 0, changed: 1, missingReasons: 1 } });
  await f.reasonAll(sessionId);
  await f.approve(sessionId);
  await expect(save(6)).rejects.toMatchObject(refusal('COUNT_NOT_COUNTING'));
  await f.drain();
  expect((await f.session(sessionId)).state).toBe('posted');
});

it('keeps theirs on a line new stock added while the round is in review', async () => {
  const f = await fixture();
  const sessionId = await f.start();
  await f.countAs(sessionId, { Robe: 10, 'Serum L-0390': 4, 'Serum L-0431': 6, Candle: 0, Oil: 0 });
  await f.send(sessionId);
  await f.t.run(async ctx => {
    const variantId = await seedCountItem(ctx, f.branchId, f.categoryId, { name: 'Tea', sku: 'TEA-1' });
    await writeStockMovement(ctx, { branchId: f.branchId, variantId, delta: 6, kind: 'purchase_receipt', sourceKey: 'tea', actor: 'buyer' });
  });
  const tea = await f.line(sessionId, 'Tea');
  // Nok counts Tea; Aom typed on the old revision and gets a conflict, then keeps Nok's count.
  await f.countAs(sessionId, { Tea: 6 });
  const stale = await f.second.mutation(count.saveCounts, {
    branchId: f.branchId, sessionId, entries: [{ lineId: tea._id, quantity: 5, mode: 'replace', clientKey: 'aom-1', expectedRevision: tea.revision }],
  });
  expect(stale.results[0]).toMatchObject({ kind: 'conflict', revision: tea.revision + 1 });
  await expect(f.second.mutation(count.resolveCountConflict, {
    branchId: f.branchId, sessionId, lineId: tea._id, choice: 'keep', quantity: 5, expectedRevision: tea.revision + 1, clientKey: 'aom-2',
  })).resolves.toMatchObject({ kind: 'kept', countedQty: 6, revision: tea.revision + 1 });
  expect(await f.line(sessionId, 'Tea')).toMatchObject({ countedQty: 6 });
});

it('blocks approval on a found lot whose code another lot took with a different expiry, until it is counted as 0', async () => {
  const f = await fixture();
  const sessionId = await f.start({ scope: { kind: 'items', variantIds: [f.serum] } });
  await f.receiver.mutation(count.addFoundLot, { branchId: f.branchId, sessionId, variantId: f.serum, code: 'L-0900', expiresAt: Date.now() + 60 * DAY });
  await f.countAs(sessionId, { 'Serum L-0390': 4, 'Serum L-0431': 6, 'Serum L-0900': 2 });
  await f.send(sessionId);
  await f.reasonAll(sessionId);
  // Another branch receives L-0900 with a different expiry while the round waits.
  await f.t.run(ctx => writeStockMovement(ctx, {
    branchId: f.otherBranchId, variantId: f.serum, delta: 1, kind: 'purchase_receipt', sourceKey: 'other-branch', actor: 'buyer',
    lotReceipt: { code: 'L-0900', expiresAt: Date.now() + 30 * DAY },
  }));
  await expect(f.review(sessionId)).resolves.toMatchObject({ totals: { lotCodeTaken: 1 } });
  const found = (await f.reviewLines(sessionId)).find(row => row.lotCode === 'L-0900')!;
  expect(found).toMatchObject({ blocking: 'lot_code_taken' });
  await expect(f.approve(sessionId)).rejects.toMatchObject({
    data: expect.objectContaining({ code: 'COUNT_LOT_CODE_TAKEN', lines: 1, lotCode: 'L-0900' }) as unknown,
  });
  // The lead sends it back; counted as 0 it posts nothing, and the round can be approved.
  const { revision } = await f.review(sessionId);
  await f.lead.mutation(count.sendBackForRecount, { branchId: f.branchId, sessionId, lineIds: [found._id], expectedRevision: revision });
  await f.countAs(sessionId, { 'Serum L-0900': 0 });
  await f.send(sessionId);
  await expect(f.review(sessionId)).resolves.toMatchObject({ state: 'review', totals: { lotCodeTaken: 0, changed: 0 } });
  await f.approve(sessionId);
  await f.drain();
  expect(await f.session(sessionId)).toMatchObject({ state: 'posted', postedLines: 0, skippedLines: 0 });
  expect((await f.level(f.serum))!.onHand).toBe(10);
});

it('reviews a round: summary in units, approval state, posting progress; never before it is sent', async () => {
  const f = await fixture();
  const sessionId = await f.start({ scope: { kind: 'items', variantIds: [f.robe, f.serum, f.candle] } });
  await expect(f.review(sessionId)).rejects.toMatchObject(refusal('COUNT_REVIEW_NOT_READY'));
  await expect(f.lead.query(count.countReviewLines, { branchId: f.branchId, sessionId, paginationOpts: { numItems: 25, cursor: null } }))
    .rejects.toMatchObject(refusal('COUNT_REVIEW_NOT_READY'));
  await f.countAs(sessionId, { Robe: 4, 'Serum L-0390': 4, 'Serum L-0431': 9, Candle: 1 });
  await f.send(sessionId);
  const header = await f.review(sessionId);
  expect(header).toMatchObject({
    state: 'review', partial: false, recountUnits: 4,
    totals: { lines: 4, counted: 4, changed: 3, overRule: 1, missingReasons: 3, match: 1, short: { lines: 1, units: 6 }, over: { lines: 2, units: 4 }, newStock: 0 },
    approval: { status: 'ready', activeLeads: 1, counted: { lines: 0 } },
    posting: { posted: 0, skipped: 0 },
  });
  const rows = await f.reviewLines(sessionId);
  const robe = rows.find(row => row.label.startsWith('Robe'))!;
  expect(robe).toMatchObject({ countedQty: 4, systemAtCount: 10, diff: -6, overRule: true, countedByLabel: 'nok@example.com', onHandNow: 10, afterPosting: 4 });
  await f.reasonAll(sessionId);
  await f.approve(sessionId, f.owner);
  await f.drain();
  await expect(f.review(sessionId)).resolves.toMatchObject({ state: 'posted', posting: { posted: 3, skipped: 0, approvedByLabel: 'owner@example.com' } });
  expect((await f.reviewLines(sessionId)).every(row => row.posted)).toBe(true);
});

// ── Posting: stuck pages, skipped lines and clamps ────────────────────────

const holdOf = (f: Fixture, variantId: Id<'productVariants'>, quantity: number, tag: string) => f.t.run(ctx => reserveStock(ctx, {
  branchId: f.branchId, variantId, sourceKey: `hold-${tag}`, actor: 'till', quantity, expiresAt: Date.now() + 30 * 60_000,
}));
const changedLine = async (f: Fixture, sessionId: Id<'stockCountSessions'>) => (await f.t.run(ctx => ctx.db.query('stockCountLines')
  .withIndex('by_sessionId_and_changed_and_reasonCode', q => q.eq('sessionId', sessionId).eq('changed', true)).unique()))!;

it('gets a posting stuck on a line the ledger refuses going again: line by line, then that line is skipped and Block stays locked', async () => {
  const f = await fixture();
  const sessionId = await f.start();
  await f.countAs(sessionId, { Robe: 8, 'Serum L-0390': 4, 'Serum L-0431': 5, Candle: 0, Oil: 0 });
  await f.send(sessionId);
  await f.reasonAll(sessionId);
  await f.approve(sessionId);
  const retry = () => f.lead.mutation(count.retryCountPosting, { branchId: f.branchId, sessionId });
  // While a page is waiting to run, a retry would only run it twice.
  await expect(retry()).rejects.toMatchObject(refusal('COUNT_STILL_POSTING'));
  // Another branch already used the Robe line's movement key: the ledger refuses the line, and every page that holds it fails.
  const robe = await f.line(sessionId, 'Robe');
  await f.t.run(ctx => writeStockMovement(ctx, {
    branchId: f.otherBranchId, variantId: f.robe, delta: 1, kind: 'count', sourceKey: `count:${sessionId}:${robe._id}`, actor: 'other',
  }));
  await f.drain();
  expect(await f.session(sessionId)).toMatchObject({ state: 'posting', postedLines: 0 });
  await expect(f.review(sessionId)).resolves.toMatchObject({ posting: { stopped: true, skipsLineOnRetry: false }, permissions: { canRetryPosting: true } });
  // The first retry posts one line at a time, up to the line that fails.
  await retry();
  await f.drain();
  expect((await f.session(sessionId)).state).toBe('posting');
  await expect(f.review(sessionId)).resolves.toMatchObject({ posting: { stopped: true, skipsLineOnRetry: true } });
  // The next skips that line, leaves its item for a recount, and posts the rest.
  await retry();
  await f.drain();
  expect(await f.session(sessionId)).toMatchObject({ state: 'posted', open: false, postedLines: 2, skippedLines: 1 });
  expect(await f.t.run(ctx => ctx.db.get(robe._id))).toMatchObject({ frozenDelta: -2, postSkip: 'post_failed' });
  expect(await f.level(f.robe)).toMatchObject({ onHand: 10, needsRecount: true });
  expect((await f.lotBalance(f.lot0431))!.onHand).toBe(5);
  expect((await f.level(f.oil))!.needsRecount).toBe(false);
  // Posted with a skipped line: no full count, so Block stays locked.
  expect((await f.policy())?.lastFullCountAt).toBeUndefined();
  expect((await f.policy())?.blockUnlockedAt).toBeUndefined();
  await expect(f.review(sessionId)).resolves.toMatchObject({ posting: { skipped: 1, fullCount: false, stopped: false }, permissions: { canRetryPosting: false } });
  await expect(retry()).rejects.toMatchObject(refusal('COUNT_NOT_POSTING'));
});

it('goes back to full posting pages after a page’s worth of one-line runs once the failure is gone', async () => {
  const f = await fixture();
  const bulk = await f.t.run(async ctx => {
    const ids: Id<'productVariants'>[] = [];
    for (let i = 0; i < 60; i++) ids.push(await seedCountItem(ctx, f.branchId, f.categoryId, { name: `Bulk${i}`, onHand: 5 }));
    return ids;
  });
  const sessionId = await f.start({ scope: { kind: 'items', variantIds: bulk } });
  // The line posting reaches first is the only one that changed, so it is the one that fails.
  const first = await f.t.run(async ctx => (await ctx.db.query('stockCountLines').withIndex('by_sessionId_and_variantId_and_lotId', q => q.eq('sessionId', sessionId)).first())!);
  const rows = await f.lines(sessionId);
  for (let i = 0; i < rows.length; i += 50) {
    await f.receiver.mutation(count.saveCounts, {
      branchId: f.branchId, sessionId, entries: rows.slice(i, i + 50).map(row => ({
        lineId: row._id, quantity: row._id === first._id ? 4 : 5, mode: 'replace' as const, clientKey: `b${row._id}`, expectedRevision: row.revision,
      })),
    });
  }
  await f.send(sessionId);
  await f.reasonAll(sessionId);
  await f.approve(sessionId);
  const blocker = await f.t.run(ctx => writeStockMovement(ctx, {
    branchId: f.otherBranchId, variantId: first.variantId, delta: 1, kind: 'count', sourceKey: `count:${sessionId}:${first._id}`, actor: 'other',
  }));
  await f.drain();
  expect(await f.session(sessionId)).toMatchObject({ state: 'posting', postedLines: 0 });
  // The cause goes away before the lead retries: 50 one-line runs, then the last 10 lines in one page.
  await f.t.run(ctx => ctx.db.delete(blocker.movementId));
  await f.lead.mutation(count.retryCountPosting, { branchId: f.branchId, sessionId });
  let runs = 0;
  while ((await f.session(sessionId)).state === 'posting' && runs < 70) {
    vi.advanceTimersToNextTimer();
    await f.t.finishInProgressScheduledFunctions();
    runs++;
  }
  expect(runs).toBe(51);
  expect(await f.session(sessionId)).toMatchObject({ state: 'posted', postedLines: 1, skippedLines: 0 });
});

it('skips a found lot whose code another branch took before posting, lists it, keeps Block locked and leaves that item for a recount', async () => {
  const f = await fixture();
  const sessionId = await f.start();
  await f.receiver.mutation(count.addFoundLot, { branchId: f.branchId, sessionId, variantId: f.serum, code: 'L-0700', expiresAt: Date.now() + 60 * DAY });
  await f.countAs(sessionId, { Robe: 9, 'Serum L-0390': 4, 'Serum L-0431': 6, 'Serum L-0700': 2, Candle: 0, Oil: 0 });
  await f.send(sessionId);
  await f.reasonAll(sessionId);
  await f.approve(sessionId);
  // Before the first page, another branch receives L-0700 with a different expiry: the found lot is skipped.
  await f.t.run(ctx => writeStockMovement(ctx, {
    branchId: f.otherBranchId, variantId: f.serum, delta: 1, kind: 'purchase_receipt', sourceKey: 'other-branch', actor: 'buyer',
    lotReceipt: { code: 'L-0700', expiresAt: Date.now() + 30 * DAY },
  }));
  await f.drain();
  expect(await f.session(sessionId)).toMatchObject({ state: 'posted', skippedLines: 1 });
  expect((await f.reviewLines(sessionId)).find(row => row.lotCode === 'L-0700')).toMatchObject({ postSkip: 'lot_code_taken', posted: false });
  expect((await f.policy())?.blockUnlockedAt).toBeUndefined();
  expect((await f.policy())?.lastFullCountAt).toBeUndefined();
  expect(await f.level(f.serum)).toMatchObject({ onHand: 10, needsRecount: true });
  expect((await f.level(f.robe))!.onHand).toBe(9);
  await expect(f.review(sessionId)).resolves.toMatchObject({ posting: { skipped: 1, fullCount: false } });
});

it('skips a found lot that turns out to be a lot the round lists in its own row', async () => {
  const f = await fixture();
  const sessionId = await f.start({ scope: { kind: 'items', variantIds: [f.serum] } });
  const expiresAt = Date.now() + 60 * DAY;
  await f.receiver.mutation(count.addFoundLot, { branchId: f.branchId, sessionId, variantId: f.serum, code: 'L-0800', expiresAt });
  await f.countAs(sessionId, { 'Serum L-0390': 4, 'Serum L-0431': 6, 'Serum L-0800': 2 });
  await f.send(sessionId);
  await f.reasonAll(sessionId);
  // Another branch receives L-0800 with the same expiry, and the round lists that lot in a row of its own (counted as 0 here).
  await f.t.run(async ctx => {
    await writeStockMovement(ctx, {
      branchId: f.otherBranchId, variantId: f.serum, delta: 1, kind: 'purchase_receipt', sourceKey: 'other-branch', actor: 'buyer',
      lotReceipt: { code: 'L-0800', expiresAt },
    });
    const lot = (await ctx.db.query('stockLots').withIndex('by_variantId_and_code', q => q.eq('variantId', f.serum).eq('code', 'L-0800')).unique())!;
    await ctx.db.insert('stockCountLines', {
      sessionId, branchId: f.branchId, variantId: f.serum, lotId: lot._id, label: 'Serum · Standard', status: 'counted',
      snapshotOnHand: 0, countedQty: 0, countedAt: Date.now(), systemAtCount: 0, diff: 0,
      changed: false, overRule: false, recountRound: 0, revision: 1,
    });
  });
  await f.approve(sessionId);
  await f.drain();
  expect(await f.session(sessionId)).toMatchObject({ state: 'posted', postedLines: 0, skippedLines: 1 });
  expect(await changedLine(f, sessionId)).toMatchObject({ frozenDelta: 2, postSkip: 'lot_already_listed' });
  expect(await f.countMovements()).toEqual([expect.objectContaining({ delta: 0 })]);
  expect(await f.level(f.serum)).toMatchObject({ onHand: 10, needsRecount: true });
});

it('posts nothing for a lot that sold out after the count: no movement and no −0', async () => {
  const f = await fixture();
  const sessionId = await sentRound(f, [f.serum], { 'Serum L-0390': 2, 'Serum L-0431': 6 });
  await f.move(f.serum, -4, 'write_off', { lotAllocations: [{ lotId: f.lot0390, quantity: 4 }] });
  await f.approve(sessionId);
  await f.drain();
  expect(await f.countMovements()).toHaveLength(0);
  const stored = await changedLine(f, sessionId);
  expect(stored).toMatchObject({ frozenDelta: -2, postSkip: 'lot_below_zero' });
  expect(Object.is(stored.postedDelta, 0)).toBe(true);
  expect(await f.session(sessionId)).toMatchObject({ state: 'posted', postedLines: 0, skippedLines: 0 });
});

it('keeps Needs recount when the ledger would refuse even a zero movement for the item', async () => {
  const f = await fixture();
  // Robe: 10 on hand, 4 in a bin. Six are held, then the bin takes two more, so fewer are unassigned than held.
  await f.t.run(async ctx => {
    const level = await ctx.db.query('stockLevels').withIndex('by_variantId_and_branchId', q => q.eq('variantId', f.robe).eq('branchId', f.branchId)).unique();
    await ctx.db.patch(level!._id, { needsRecount: true });
  });
  await holdOf(f, f.robe, 6, 'robe');
  await f.t.run(async ctx => {
    const position = (await ctx.db.query('stockBinPositions').collect()).find(row => row.variantId === f.robe)!;
    await ctx.db.patch(position._id, { quantity: 6 });
  });
  const sessionId = await sentRound(f, [f.robe], { Robe: 10 });
  await f.approve(sessionId);
  await f.drain();
  expect(await f.session(sessionId)).toMatchObject({ state: 'posted', postedLines: 0, skippedLines: 0 });
  expect(await f.level(f.robe)).toMatchObject({ onHand: 10, needsRecount: true });
  expect(await f.countMovements()).toHaveLength(0);
});

// ── Review: recounts, reasons, found lots and the approver ────────────────

it('lets a lead or the owner recount a line sent back to a counter who left the branch', async () => {
  const f = await fixture();
  const sessionId = await f.lead.mutation(count.startCount, {
    branchId: f.branchId, operationKey: 'start-named', scope: { kind: 'items', variantIds: [f.robe, f.candle] }, counters: [f.secondId],
  });
  await f.drain();
  await f.countAs(sessionId, { Robe: 3, Candle: 0 }, f.second);
  await f.send(sessionId, f.second);
  await f.reasonAll(sessionId);
  const { revision } = await f.review(sessionId);
  const robe = (await f.reviewLines(sessionId))[0];
  await f.lead.mutation(count.sendBackForRecount, { branchId: f.branchId, sessionId, lineIds: [robe._id], assignee: f.secondId, expectedRevision: revision });
  // The assignee leaves the branch.
  await f.t.run(ctx => ctx.db.patch(f.secondId, { branchIds: [f.otherBranchId] }));
  // A receiver who isn't a counter on the round still can't take it; the lead (not a named counter) and the owner can.
  await expect(f.countAs(sessionId, { Robe: 9 }, f.receiver)).rejects.toMatchObject(refusal('COUNT_NOT_COUNTER'));
  await expect(f.lead.query(count.countSession, { branchId: f.branchId, sessionId })).resolves.toMatchObject({ permissions: { canCount: true } });
  await f.countAs(sessionId, { Robe: 9 }, f.lead);
  await f.countAs(sessionId, { Robe: 10 }, f.owner);
  await f.send(sessionId, f.lead);
  await expect(f.review(sessionId)).resolves.toMatchObject({ state: 'review', totals: { counted: 2, changed: 0 } });
  await expect(f.t.run(ctx => ctx.db.get(robe._id))).resolves.toMatchObject({ countedQty: 10, countedByLabel: 'owner@example.com', firstCount: { qty: 3 } });
});

it('answers a resent save with its stored result after the sender stopped being a counter', async () => {
  const f = await fixture();
  const sessionId = await f.lead.mutation(count.startCount, {
    branchId: f.branchId, operationKey: 'start-named', scope: { kind: 'items', variantIds: [f.robe, f.candle] }, counters: [f.secondId],
  });
  await f.drain();
  await f.countAs(sessionId, { Robe: 3, Candle: 0 }, f.second);
  await f.send(sessionId, f.second);
  await f.reasonAll(sessionId);
  const { revision } = await f.review(sessionId);
  const robe = (await f.reviewLines(sessionId))[0];
  await f.lead.mutation(count.sendBackForRecount, { branchId: f.branchId, sessionId, lineIds: [robe._id], expectedRevision: revision });
  // The lead (not a named counter) recounts; the save lands but the phone never hears back.
  const row = await f.line(sessionId, 'Robe');
  const entry = { lineId: row._id, quantity: 9, mode: 'replace' as const, clientKey: 'lost-reply', expectedRevision: row.revision };
  const saveAsLead = (entries = [entry]) => f.lead.mutation(count.saveCounts, { branchId: f.branchId, sessionId, entries });
  await expect(saveAsLead()).resolves.toMatchObject({ results: [{ kind: 'saved', countedQty: 9 }] });
  // The named counter sends the recount back for review: the lead is no longer a counter.
  await f.send(sessionId, f.second);
  await expect(saveAsLead()).resolves.toMatchObject({ results: [{ kind: 'saved', countedQty: 9, revision: row.revision + 1 }] });
  // A new save still needs a counter.
  await expect(saveAsLead([{ ...entry, clientKey: 'new-save' }])).rejects.toMatchObject(refusal('COUNT_NOT_COUNTER'));
});

it('takes counts in a recount only on the lines sent back in it; earlier ones keep their count and reason, and the first count is kept once', async () => {
  const f = await fixture();
  const sessionId = await sentRound(f, [f.robe, f.candle], { Robe: 3, Candle: 1 });
  const robeId = (await f.line(sessionId, 'Robe'))._id;
  const sendBack = async (label: string) => {
    const { revision } = await f.review(sessionId);
    const row = await f.line(sessionId, label);
    await f.lead.mutation(count.sendBackForRecount, { branchId: f.branchId, sessionId, lineIds: [row._id], expectedRevision: revision });
  };
  await sendBack('Robe');
  await f.countAs(sessionId, { Robe: 4 });
  // Until the round goes back for review, the line sent back takes counts again.
  await f.countAs(sessionId, { Robe: 5 });
  await f.send(sessionId);
  await f.reasonAll(sessionId);
  // The second recount sends only Candle back: Robe keeps its count and reason.
  await sendBack('Candle');
  // The header names the recount, so the sheet opens only its lines.
  await expect(f.receiver.query(count.countSession, { branchId: f.branchId, sessionId })).resolves.toMatchObject({ state: 'recount', recountRound: 2 });
  await expect(f.countAs(sessionId, { Robe: 10 })).resolves.toMatchObject(lineRefused('COUNT_LINE_LOCKED', 'Only the lines sent back can be counted now.'));
  await f.countAs(sessionId, { Candle: 0 });
  await f.send(sessionId);
  expect(await f.t.run(ctx => ctx.db.get(robeId))).toMatchObject({ status: 'counted', countedQty: 5, reasonCode: 'entry_error', firstCount: { qty: 3 }, recountRound: 1 });
  expect(await f.session(sessionId)).toMatchObject({ recountRound: 2 });
  // A third sends Robe back again: its first count is still the very first.
  await sendBack('Robe');
  expect(await f.t.run(ctx => ctx.db.get(robeId))).toMatchObject({ status: 'recount', firstCount: { qty: 3, systemAtCount: 10 }, recountRound: 3 });
  await expect(f.countAs(sessionId, { Candle: 1 })).resolves.toMatchObject(lineRefused('COUNT_LINE_LOCKED'));
  await f.countAs(sessionId, { Robe: 10 });
  await f.send(sessionId);
  await expect(f.review(sessionId)).resolves.toMatchObject({ state: 'review', totals: { counted: 2, changed: 0, missingReasons: 0 } });
});

it('saves “matches the system” in a recount as stock then, and posts nothing for it after a later sale', async () => {
  const f = await fixture();
  const sessionId = await f.start({ scope: { kind: 'items', variantIds: [f.robe] }, blind: false });
  await f.countAs(sessionId, { Robe: 7 });
  await f.send(sessionId);
  await f.reasonAll(sessionId);
  const { revision } = await f.review(sessionId);
  const robeId = (await f.line(sessionId, 'Robe'))._id;
  await f.lead.mutation(count.sendBackForRecount, { branchId: f.branchId, sessionId, lineIds: [robeId], expectedRevision: revision });
  // Two sell before the recount: the system has 8 when the counter says it matches.
  tick();
  await f.move(f.robe, -2, 'sale', { allowNegative: false });
  tick();
  const sentBack = await f.line(sessionId, 'Robe');
  await f.receiver.mutation(count.saveCounts, {
    branchId: f.branchId, sessionId,
    entries: [{ lineId: robeId, quantity: 0, mode: 'replace', clientKey: 'recount-match', expectedRevision: sentBack.revision, matchSystem: true }],
  });
  expect(await f.t.run(ctx => ctx.db.get(robeId))).toMatchObject({
    status: 'counted', countedQty: 8, systemAtCount: 8, diff: 0, changed: false, recountRound: 1, firstCount: { qty: 7, systemAtCount: 10 },
  });
  const entry = (await f.t.run(ctx => ctx.db.query('stockCountEntries').order('desc').collect())).find(row => row.lineId === robeId);
  expect(entry).toMatchObject({ matchSystem: true, quantity: 8, countedQty: 8, recountRound: 1 });
  await f.send(sessionId);
  // One more sells after the recount: posting keeps that sale and writes no count movement.
  tick();
  await f.move(f.robe, -1, 'sale', { allowNegative: false });
  await f.approve(sessionId);
  await f.drain();
  expect(await f.session(sessionId)).toMatchObject({ state: 'posted' });
  expect(await f.countMovements()).toEqual([]);
  expect(await f.level(f.robe)).toMatchObject({ onHand: 7 });
});

it('needs reasons only where the item’s total changed: lot lines netting to zero need none', async () => {
  const f = await fixture();
  const sessionId = await f.start({ scope: { kind: 'items', variantIds: [f.serum, f.robe] } });
  await f.countAs(sessionId, { 'Serum L-0390': 6, 'Serum L-0431': 4, Robe: 9 });
  await f.send(sessionId);
  await expect(f.review(sessionId)).resolves.toMatchObject({ totals: { changed: 3, missingReasons: 1 } });
  await expect(f.approve(sessionId)).rejects.toMatchObject({ data: { code: 'COUNT_REASONS_REQUIRED', message: 'Choose a reason for 1 line before approving.', lines: 1 } });
  const robe = (await f.reviewLines(sessionId)).find(row => row.label.startsWith('Robe'))!;
  await f.lead.mutation(count.setCountReasons, { branchId: f.branchId, sessionId, entries: [{ lineId: robe._id, reasonCode: 'damaged', expectedRevision: robe.revision }] });
  await expect(f.review(sessionId)).resolves.toMatchObject({ totals: { missingReasons: 0 } });
  await f.approve(sessionId);
  await f.drain();
  expect((await f.countMovements()).map(row => [row.delta, row.reasonCode ?? null]).sort()).toEqual([[-1, 'damaged'], [-2, null], [2, null]]);
});

it('names the placeholder lot of units returned before lot tracking as not identified, with no date', async () => {
  const f = await fixture();
  await f.t.run(async ctx => {
    await ctx.db.patch(f.lot0390, { code: legacyUnattributedLotCode, expiresAt: 1 });
    const balance = await ctx.db.query('stockLotBalances').withIndex('by_branchId_and_lotId', q => q.eq('branchId', f.branchId).eq('lotId', f.lot0390)).unique();
    await ctx.db.patch(balance!._id, { expiresAt: 1 });
  });
  const sessionId = await f.start({ scope: { kind: 'items', variantIds: [f.serum] } });
  const sheet = await f.lines(sessionId);
  const placeholder = sheet.find(row => row.lotId === f.lot0390)!;
  expect(placeholder).toMatchObject({ unidentified: true });
  expect(placeholder.lotExpiresAt).toBeUndefined();
  expect(sheet.find(row => row.lotId === f.lot0431)).toMatchObject({ unidentified: false, lotCode: 'L-0431', lotExpiresAt: expect.any(Number) });
  await f.receiver.mutation(count.saveCounts, {
    branchId: f.branchId, sessionId, entries: [{ lineId: placeholder._id, quantity: 3, mode: 'replace', clientKey: 'p', expectedRevision: placeholder.revision }],
  });
  await f.send(sessionId);
  const [line] = await f.reviewLines(sessionId);
  expect(line).toMatchObject({ lotId: f.lot0390, unidentified: true });
  expect(line.lotExpiresAt).toBeUndefined();
});

it('needs a reason on each lot line when the item’s lots don’t net to zero', async () => {
  const f = await fixture();
  const sessionId = await f.start({ scope: { kind: 'items', variantIds: [f.serum] } });
  await f.countAs(sessionId, { 'Serum L-0390': 6, 'Serum L-0431': 5 });
  await f.send(sessionId);
  await expect(f.review(sessionId)).resolves.toMatchObject({ totals: { changed: 2, missingReasons: 2 } });
  await expect(f.approve(sessionId)).rejects.toMatchObject(refusal('COUNT_REASONS_REQUIRED'));
});

it('finds a found lot whose code was taken among many tied found lots, and refuses approval past 50 untied ones', async () => {
  const f = await fixture();
  const sessionId = await f.start({ scope: { kind: 'items', variantIds: [f.serum] } });
  await f.countAs(sessionId, { 'Serum L-0390': 4, 'Serum L-0431': 6 });
  await f.send(sessionId);
  const expiresAt = Date.now() + 60 * DAY;
  const found = (code: string, countedQty: number, lotId?: Id<'stockLots'>) => ({
    sessionId, branchId: f.branchId, variantId: f.serum, lotId, foundLot: { code, expiresAt }, label: 'Serum · Standard', status: 'counted' as const,
    snapshotOnHand: 0, countedQty, countedAt: Date.now(), systemAtCount: 0, diff: countedQty,
    changed: false, overRule: false, recountRound: 0, revision: 1,
  });
  // 60 found lots already tied to real lots (codes sorting first), then one whose code another lot took with another expiry.
  await f.t.run(async ctx => {
    for (let i = 0; i < 60; i++) await ctx.db.insert('stockCountLines', found(`A-${String(i).padStart(2, '0')}`, 1, f.lot0390));
    await ctx.db.insert('stockCountLines', found('L-0900', 2));
    await writeStockMovement(ctx, {
      branchId: f.otherBranchId, variantId: f.serum, delta: 1, kind: 'purchase_receipt', sourceKey: 'other-branch', actor: 'buyer',
      lotReceipt: { code: 'L-0900', expiresAt: Date.now() + 30 * DAY },
    });
  });
  await expect(f.review(sessionId)).resolves.toMatchObject({ totals: { lotCodeTaken: 1, tooManyFoundLots: false } });
  await expect(f.approve(sessionId)).rejects.toMatchObject({
    data: expect.objectContaining({
      code: 'COUNT_LOT_CODE_TAKEN', lotCode: 'L-0900',
      message: 'Lot L-0900 already exists with another expiry, so this found lot can’t be added. Send it back and count it as 0, then count those units in a new round.',
    }) as unknown,
  });
  // Past 50 found lots not tied to a lot, approval can't check them all.
  await f.t.run(async ctx => { for (let i = 0; i < 50; i++) await ctx.db.insert('stockCountLines', found(`N-${String(i).padStart(2, '0')}`, 0)); });
  await expect(f.review(sessionId)).resolves.toMatchObject({ totals: { tooManyFoundLots: true } });
  await expect(f.approve(sessionId)).rejects.toMatchObject({
    data: expect.objectContaining({ code: 'COUNT_FOUND_LOTS_LIMIT', message: 'This count has more than 50 found lots, more than one approval can check. Cancel it, and count found lots in smaller rounds.' }) as unknown,
  });
});

it('says only the owner can approve when every lead counted', async () => {
  const f = await fixture({ twoLeads: true });
  const sessionId = await f.start({ scope: { kind: 'items', variantIds: [f.robe, f.candle] } });
  await f.countAs(sessionId, { Robe: 9 }, f.lead);
  await f.countAs(sessionId, { Candle: 0 }, f.lead2);
  await f.send(sessionId, f.lead);
  await f.reasonAll(sessionId);
  await expect(f.review(sessionId)).resolves.toMatchObject({ approval: { status: 'ownerOnly', activeLeads: 2 } });
  await expect(f.approve(sessionId, f.lead2)).rejects.toMatchObject({
    data: expect.objectContaining({
      code: 'COUNT_APPROVER_COUNTED', approver: 'owner', message: 'Every lead here counted in this count, so only the owner can approve it.',
    }) as unknown,
  });
  await expect(f.approve(sessionId, f.owner)).resolves.toMatchObject({ selfApproved: false });
});

it('shows counting in review only while a line new stock added can still be counted', async () => {
  const f = await fixture();
  const sessionId = await f.start();
  await f.t.run(async ctx => {
    const variantId = await seedCountItem(ctx, f.branchId, f.categoryId, { name: 'Tea', sku: 'TEA-1' });
    await writeStockMovement(ctx, { branchId: f.branchId, variantId, delta: 6, kind: 'purchase_receipt', sourceKey: 'tea', actor: 'buyer' });
  });
  await f.countAs(sessionId, { Robe: 10, 'Serum L-0390': 4, 'Serum L-0431': 6, Candle: 0, Oil: 0, Tea: 5 });
  await f.send(sessionId);
  const header = () => f.receiver.query(count.countSession, { branchId: f.branchId, sessionId });
  await expect(header()).resolves.toMatchObject({ state: 'review', permissions: { canCount: true } });
  // Once Tea went back and was recounted, nothing is left to count in review.
  const { revision } = await f.review(sessionId);
  await f.lead.mutation(count.sendBackForRecount, { branchId: f.branchId, sessionId, lineIds: [(await f.line(sessionId, 'Tea'))._id], expectedRevision: revision });
  await f.countAs(sessionId, { Tea: 6 });
  await f.send(sessionId);
  await expect(header()).resolves.toMatchObject({ state: 'review', permissions: { canCount: false } });
  await expect(f.countAs(sessionId, { Tea: 7 })).resolves.toMatchObject(lineRefused('COUNT_NOT_COUNTING'));
});

it('counts every active lead, however many other stock roles the branch has', async () => {
  const f = await fixture();
  await f.t.run(async ctx => {
    const staff = (email: string, tokenIdentifier: string, role: 'manager' | 'cashier') =>
      ctx.db.insert('staffGrants', { role, branchIds: [f.branchId], email, tokenIdentifier, createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com' });
    for (let i = 0; i < 200; i++) {
      const staffGrantId = await staff(`c${i}@example.com`, `c${i}`, 'cashier');
      await ctx.db.insert('stockGrants', { branchId: f.branchId, staffGrantId, roles: { ...emptyStockRoles, receiver: true }, revision: 1, changedBy: 'owner', changedAt: 1 });
    }
    const staffGrantId = await staff('mai@example.com', 'lead3', 'manager');
    await ctx.db.insert('stockGrants', { branchId: f.branchId, staffGrantId, roles: { ...emptyStockRoles, lead: true }, revision: 1, changedBy: 'owner', changedAt: 1 });
  });
  const sessionId = await sentRound(f, [f.robe], { Robe: 9 }, f.lead);
  await expect(f.review(sessionId)).resolves.toMatchObject({ approval: { status: 'anotherLead', activeLeads: 2 } });
});

// ── Posting: sales between count and posting, bins, holds and paging ──────

it('clamps untracked stock at 0 when a sale after the count would take it below 0 while units are held', async () => {
  const f = await fixture();
  await f.t.run(async ctx => { for (const row of await ctx.db.query('stockBinPositions').collect()) await ctx.db.delete(row._id); });
  const hold = await holdOf(f, f.robe, 3, 'robe');
  // Counted 2 against 10; then 5 sell, leaving 5 with 3 held. Posting −8 would end at −3 with units held.
  const sessionId = await sentRound(f, [f.robe], { Robe: 2 });
  await f.move(f.robe, -5, 'sale', { allowNegative: false });
  await f.approve(sessionId);
  await f.drain();
  expect(await f.session(sessionId)).toMatchObject({ state: 'posted', postedLines: 1, skippedLines: 0 });
  expect(await changedLine(f, sessionId)).toMatchObject({ frozenDelta: -8, postedDelta: -5, postSkip: 'held_below_zero' });
  expect(await f.level(f.robe)).toMatchObject({ onHand: 0, needsRecount: true });
  expect(await f.t.run(ctx => ctx.db.get(hold))).toMatchObject({ closedReason: 'verified_count' });
});

it('clamps held untracked stock with units in a bin: the bin empties to Unassigned first', async () => {
  const f = await fixture();
  await holdOf(f, f.robe, 3, 'robe');
  // 10 on hand, 4 in the bin, 3 held. Counted 1; then 3 sell, leaving 7 (4 in the bin). Posting −9 clamps at −7.
  const sessionId = await sentRound(f, [f.robe], { Robe: 1 });
  await f.move(f.robe, -3, 'sale', { allowNegative: false });
  await f.approve(sessionId);
  await f.drain();
  expect(await f.session(sessionId)).toMatchObject({ state: 'posted', postedLines: 1 });
  expect(await changedLine(f, sessionId)).toMatchObject({ postedDelta: -7, postSkip: 'held_below_zero' });
  expect(await f.level(f.robe)).toMatchObject({ onHand: 0, needsRecount: true });
  expect((await f.t.run(ctx => ctx.db.query('stockBinPositions').collect())).filter(row => row.variantId === f.robe && row.quantity > 0)).toEqual([]);
});

it('posts untracked stock below 0 with every unit in a bin: they move to Unassigned and the item needs a recount', async () => {
  const f = await fixture();
  // Counted 2 against 10; then the 6 unassigned sell, leaving the bin's 4. Posting −8 ends at −4.
  const sessionId = await sentRound(f, [f.robe], { Robe: 2 });
  await f.move(f.robe, -6, 'sale', { allowNegative: false });
  await f.approve(sessionId);
  await f.drain();
  expect(await changedLine(f, sessionId)).toMatchObject({ postedDelta: -8 });
  expect(await f.level(f.robe)).toMatchObject({ onHand: -4, needsRecount: true });
  expect((await f.t.run(ctx => ctx.db.query('stockBinPositions').collect())).filter(row => row.variantId === f.robe && row.quantity > 0)).toEqual([]);
});

it('clamps a lot that is partly in a bin and partly held after a write-off, and releases the hold', async () => {
  const f = await fixture();
  // L-0390: 2 of 4 in the bin; L-0431: all 6 in the bin, so a hold of 1 takes L-0390.
  await f.t.run(async ctx => {
    await ctx.db.insert('stockBinPositions', { branchId: f.branchId, variantId: f.serum, binId: f.binId, lotId: f.lot0390, quantity: 2 });
    await ctx.db.insert('stockBinPositions', { branchId: f.branchId, variantId: f.serum, binId: f.binId, lotId: f.lot0431, quantity: 6 });
  });
  const hold = await holdOf(f, f.serum, 1, 'serum');
  expect((await f.t.run(ctx => ctx.db.get(hold)))?.allocations).toEqual([{ lotId: f.lot0390, quantity: 1 }]);
  const sessionId = await sentRound(f, [f.serum], { 'Serum L-0390': 0, 'Serum L-0431': 6 });
  await f.move(f.serum, -1, 'write_off', { lotAllocations: [{ lotId: f.lot0390, quantity: 1 }] });
  await f.approve(sessionId);
  await f.drain();
  expect(await f.session(sessionId)).toMatchObject({ state: 'posted', postedLines: 1, skippedLines: 0 });
  expect(await changedLine(f, sessionId)).toMatchObject({ frozenDelta: -4, postedDelta: -3, postSkip: 'lot_below_zero' });
  expect((await f.lotBalance(f.lot0390))!.onHand).toBe(0);
  expect(await f.level(f.serum)).toMatchObject({ onHand: 6, needsRecount: true });
  expect(await f.t.run(ctx => ctx.db.get(hold))).toMatchObject({ closedReason: 'verified_count' });
});

it('clears Needs recount on an item whose lot lines straddle a page boundary, on its true last line', async () => {
  const f = await fixture();
  const { bulk, balm } = await f.t.run(async ctx => {
    const bulk: Id<'productVariants'>[] = [];
    for (let i = 0; i < 48; i++) bulk.push(await seedCountItem(ctx, f.branchId, f.categoryId, { name: `Bulk${i}`, onHand: 5 }));
    const balm = await seedCountItem(ctx, f.branchId, f.categoryId, { name: 'Balm', tracked: [{ code: 'B-1', quantity: 1 }, { code: 'B-2', quantity: 2 }, { code: 'B-3', quantity: 3 }], needsRecount: true });
    return { bulk, balm };
  });
  const sessionId = await f.start({ scope: { kind: 'items', variantIds: [...bulk, balm] } });
  const rows = await f.lines(sessionId);
  for (let i = 0; i < rows.length; i += 50) {
    await f.receiver.mutation(count.saveCounts, {
      branchId: f.branchId, sessionId, entries: rows.slice(i, i + 50).map(row => ({
        lineId: row._id, quantity: row.label.startsWith('Balm') ? 2 : 5, mode: 'replace' as const, clientKey: `p${row._id}`, expectedRevision: row.revision,
      })),
    });
  }
  await f.send(sessionId);
  await f.approve(sessionId);
  await f.drain();
  // Balm's lots net to zero (+1, 0, −1): no reasons needed, and the item is fully counted across the two pages.
  expect(await f.session(sessionId)).toMatchObject({ state: 'posted', skippedLines: 0 });
  expect(await f.level(balm)).toMatchObject({ onHand: 6, needsRecount: false });
});

it('keeps Needs recount when an earlier lot line of the item is uncounted', async () => {
  const f = await fixture();
  await f.t.run(async ctx => {
    const row = await ctx.db.query('stockLevels').withIndex('by_variantId_and_branchId', q => q.eq('variantId', f.serum).eq('branchId', f.branchId)).unique();
    await ctx.db.patch(row!._id, { needsRecount: true });
  });
  const sessionId = await f.start({ scope: { kind: 'items', variantIds: [f.serum] } });
  const [first, second] = await f.lines(sessionId);
  // Count only the item's last line; its first lot stays uncounted.
  await f.receiver.mutation(count.saveCounts, {
    branchId: f.branchId, sessionId, entries: [{ lineId: second._id, quantity: second.lotCode === 'L-0390' ? 4 : 6, mode: 'replace', clientKey: 'last', expectedRevision: second.revision }],
  });
  expect(first.status).toBe('pending');
  await f.send(sessionId);
  await f.approve(sessionId);
  await f.drain();
  expect(await f.session(sessionId)).toMatchObject({ state: 'posted' });
  expect(await f.level(f.serum)).toMatchObject({ onHand: 10, needsRecount: true });
});

// ── What each viewer may do on the sheet, and the round's history ────────

it('tells each viewer which lines they may count now and which counts are theirs, without system numbers', async () => {
  const f = await fixture();
  const sessionId = await f.start({ scope: { kind: 'items', variantIds: [f.robe, f.candle] } });
  await f.countAs(sessionId, { Robe: 3 }, f.receiver);
  await f.countAs(sessionId, { Candle: 2 }, f.second);
  const flags = async (as: typeof f.lead) => Object.fromEntries((await f.lines(sessionId, as)).map(row => [row.label.split(' ')[0], [row.canCount, row.countedByYou]]));
  // While counting every line is open to a counter, and each sees which counts they saved.
  expect(await flags(f.receiver)).toEqual({ Robe: [true, true], Candle: [true, false] });
  expect(await flags(f.second)).toEqual({ Robe: [true, false], Candle: [true, true] });
  await f.send(sessionId, f.receiver);
  // Under review nothing takes a count.
  expect(await flags(f.receiver)).toEqual({ Robe: [false, true], Candle: [false, false] });
  await f.reasonAll(sessionId);
  const { revision } = await f.review(sessionId);
  const robe = await f.line(sessionId, 'Robe');
  await f.lead.mutation(count.sendBackForRecount, { branchId: f.branchId, sessionId, lineIds: [robe._id], assignee: f.secondId, expectedRevision: revision });
  // The line went back to Aom: only Aom, a lead or the owner may count it; Candle stays locked for everyone.
  expect(await flags(f.second)).toEqual({ Robe: [true, false], Candle: [false, true] });
  expect(await flags(f.receiver)).toEqual({ Robe: [false, false], Candle: [false, false] });
  expect(await flags(f.lead)).toEqual({ Robe: [true, false], Candle: [false, false] });
  expect(await flags(f.owner)).toEqual({ Robe: [true, false], Candle: [false, false] });
  for (const row of await f.lines(sessionId, f.receiver)) {
    for (const key of ['systemAtCount', 'diff', 'snapshotOnHand', 'onHand', 'changed', 'overRule', 'firstCount']) expect(row).not.toHaveProperty(key);
  }
  // What the flag says is what a save does.
  await expect(f.countAs(sessionId, { Robe: 9 }, f.receiver)).resolves.toMatchObject(lineRefused('COUNT_RECOUNT_NOT_YOURS'));
  await f.countAs(sessionId, { Robe: 10 }, f.second);
  expect(await flags(f.second)).toEqual({ Robe: [true, true], Candle: [false, true] });
  // A named-counter round is closed to everyone else.
  await f.lead.mutation(count.cancelCount, { branchId: f.branchId, sessionId, reason: 'Done looking' });
  const named = await f.lead.mutation(count.startCount, {
    branchId: f.branchId, operationKey: 'named', scope: { kind: 'items', variantIds: [f.serum] }, counters: [f.secondId],
  });
  await f.drain();
  expect((await f.lines(named, f.receiver)).map(row => row.canCount)).toEqual([false, false]);
  expect((await f.lines(named, f.second)).map(row => row.canCount)).toEqual([true, true]);
});

it('shows a round’s history to stock roles at its branch, without numbers to a non-lead while it is blind', async () => {
  const f = await fixture();
  const history = (as: typeof f.lead, entityId: string) =>
    as.query(api.settings.recordHistory.list, { entityType: 'stockCount', entityId, paginationOpts: { numItems: 20, cursor: null } });
  const sessionId = await sentRound(f, [f.robe], { Robe: 8 });
  await f.approve(sessionId);
  await f.drain();
  const full = await history(f.lead, sessionId);
  expect(full.page.map(row => row.kind)).toEqual(['count_approved', 'count_sent', 'count_started']);
  expect(full.page[0]).toMatchObject({ actor: 'ploy@example.com', after: { selfApproved: false, partial: false, changed: 1 } });
  // A receiver sees who did what and when, but no payload while the round is blind.
  const blind = await history(f.receiver, sessionId);
  expect(blind.page.map(row => [row.kind, row.actor])).toEqual(full.page.map(row => [row.kind, row.actor]));
  for (const row of blind.page) {
    expect(row.after).toBeUndefined();
    expect(row.before).toBeUndefined();
  }
  // An open round shows the receiver everything; the owner always sees it all.
  const open = await f.start({ scope: { kind: 'items', variantIds: [f.candle] }, blind: false });
  await expect(history(f.receiver, open)).resolves.toMatchObject({ page: [{ kind: 'count_started', after: { blind: false } }] });
  await expect(history(f.owner, sessionId)).resolves.toMatchObject({ page: [{ kind: 'count_approved', after: { changed: 1 } }, {}, {}] });
  // No stock role at the branch, or a round that isn't there: refused.
  const outsider = f.t.withIdentity({ email: 'guest@example.com', emailVerified: true, tokenIdentifier: 'outsider' });
  await f.t.run(ctx => ctx.db.insert('staffGrants', {
    role: 'cashier', branchIds: [f.branchId], email: 'guest@example.com', tokenIdentifier: 'outsider', createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com',
  }));
  await expect(history(outsider, sessionId)).rejects.toThrow();
  await expect(history(f.lead, 'not-a-count')).rejects.toThrow();
});

// ── A round's posted changes, Block, below 0, own counts and recount lines ─

it('lists a posted round’s changes to the owner with no stock grant, and to a non-lead only when the round wasn’t blind', async () => {
  const f = await fixture({ twoLeads: true });
  const page = { numItems: 25, cursor: null };
  const changes = (as: typeof f.lead, sessionId: Id<'stockCountSessions'>) => as.query(count.countPostedChanges, { branchId: f.branchId, sessionId, paginationOpts: page });
  // The owner counts Oil (0, needs recount: its zero move clears that) and Robe (9 of 10), approves it and opens its history.
  const sessionId = await sentRound(f, [f.robe, f.oil], { Robe: 9, Oil: 0 }, f.owner);
  await f.approve(sessionId, f.owner);
  await f.drain();
  // Activity needs a stock role at the branch, which the owner doesn't hold here; the round's own changes don't.
  await expect(f.owner.query(stock.sourceActivity, { branchId: f.branchId, sourceId: sessionId, paginationOpts: page })).rejects.toMatchObject(refusal('STOCK_FORBIDDEN'));
  const rows = (await changes(f.owner, sessionId)).page;
  expect(rows.map(row => [row.itemLabel.split(' ')[0], row.delta, row.recount ?? null]).sort()).toEqual([['Oil', 0, 'cleared'], ['Robe', -1, null]]);
  expect(rows[0]).not.toHaveProperty('actor');
  await expect(changes(f.lead, sessionId)).resolves.toMatchObject({ page: [{}, {}] });
  // A receiver reads none of a blind round's numbers, and all of an open one's.
  await expect(changes(f.receiver, sessionId)).rejects.toMatchObject(refusal('STOCK_FORBIDDEN'));
  const open = await f.start({ scope: { kind: 'items', variantIds: [f.candle] }, blind: false });
  await f.countAs(open, { Candle: 2 });
  await f.send(open);
  await f.reasonAll(open);
  await f.approve(open);
  await f.drain();
  await expect(changes(f.receiver, open)).resolves.toMatchObject({ page: [{ delta: 2 }] });
});

it('labels the zero move that leaves a skipped line’s item for a recount, and lists unchanged skipped lines', async () => {
  const f = await fixture();
  const sessionId = await f.start({ scope: { kind: 'items', variantIds: [f.robe, f.oil] } });
  await f.countAs(sessionId, { Robe: 9, Oil: 0 });
  await f.send(sessionId);
  await f.reasonAll(sessionId);
  await f.approve(sessionId);
  // Oil matched (0) but needs a recount; it is gone by posting, so its unchanged line is skipped.
  await f.t.run(ctx => ctx.db.delete(f.oil));
  await f.drain();
  expect(await f.session(sessionId)).toMatchObject({ state: 'posted', skippedLines: 1 });
  // The changed lines don't hold it; the lines posting skipped or noted do.
  expect((await f.reviewLines(sessionId)).map(row => row.label.split(' ')[0])).toEqual(['Robe']);
  const notes = await f.lead.query(count.countPostingNotes, { branchId: f.branchId, sessionId, paginationOpts: { numItems: 25, cursor: null } });
  expect(notes.page.map(row => [row.label.split(' ')[0], row.postSkip])).toEqual([['Oil', 'item_missing']]);
  await expect(f.receiver.query(count.countPostingNotes, { branchId: f.branchId, sessionId, paginationOpts: { numItems: 25, cursor: null } }))
    .rejects.toMatchObject(refusal('STOCK_FORBIDDEN'));

  // A found lot skipped at posting leaves its item for a recount with a zero move: labelled as such.
  const round = await f.start();
  await f.receiver.mutation(count.addFoundLot, { branchId: f.branchId, sessionId: round, variantId: f.serum, code: 'L-0700', expiresAt: Date.now() + 60 * DAY });
  await f.countAs(round, { Robe: 10, 'Serum L-0390': 4, 'Serum L-0431': 6, 'Serum L-0700': 2, Candle: 0 });
  await f.send(round, f.receiver, true);
  await f.reasonAll(round);
  await f.approve(round);
  await f.t.run(ctx => writeStockMovement(ctx, {
    branchId: f.otherBranchId, variantId: f.serum, delta: 1, kind: 'purchase_receipt', sourceKey: 'other-branch', actor: 'buyer',
    lotReceipt: { code: 'L-0700', expiresAt: Date.now() + 30 * DAY },
  }));
  await f.drain();
  const moves = (await f.lead.query(count.countPostedChanges, { branchId: f.branchId, sessionId: round, paginationOpts: { numItems: 25, cursor: null } })).page;
  expect(moves.filter(row => row.recount === 'marked').map(row => [row.itemLabel.split(' ')[0], row.delta])).toEqual([['Serum', 0]]);
});

it('says Block was unlocked only by the round that unlocked it', async () => {
  const f = await fixture();
  const fullRound = async () => {
    const sessionId = await f.start();
    await f.countAs(sessionId, { Robe: 10, 'Serum L-0390': 4, 'Serum L-0431': 6, Candle: 0, Oil: 0 });
    await f.send(sessionId);
    await f.approve(sessionId);
    await f.drain();
    return sessionId;
  };
  const first = await fullRound();
  await expect(f.review(first)).resolves.toMatchObject({ posting: { fullCount: true, unlockedBlock: true } });
  // A second full count at a branch Block is already unlocked at counts in full, but unlocks nothing.
  const second = await fullRound();
  await expect(f.review(second)).resolves.toMatchObject({ posting: { fullCount: true, unlockedBlock: false } });
  await expect(f.review(first)).resolves.toMatchObject({ posting: { unlockedBlock: true } });
});

it('counts the changed lines that would end below 0 at posting, from live stock, bounded', async () => {
  const f = await fixture();
  const sessionId = await sentRound(f, [f.robe, f.candle], { Robe: 3, Candle: 1 });
  await expect(f.review(sessionId)).resolves.toMatchObject({ totals: { belowZero: { lines: 0, atLeast: false } } });
  // Robe was counted 3 of 10 (−7); a sale of 5 since leaves 5, so posting would end at −2.
  await f.move(f.robe, -5, 'sale');
  await expect(f.review(sessionId)).resolves.toMatchObject({ totals: { belowZero: { lines: 1, atLeast: false } } });
  // Past the lines it reads, it says so: more changed lines than it checks.
  await f.t.run(async ctx => {
    const robe = (await ctx.db.query('stockCountLines').withIndex('by_sessionId_and_variantId_and_lotId', q => q.eq('sessionId', sessionId).eq('variantId', f.robe)).first())!;
    const fields = {
      sessionId, branchId: robe.branchId, variantId: robe.variantId, status: 'counted' as const, snapshotOnHand: 10,
      countedQty: 0, systemAtCount: 10, changed: true, overRule: false, recountRound: 0, revision: 1,
    };
    for (let i = 0; i < 60; i++) await ctx.db.insert('stockCountLines', { ...fields, label: `Robe copy ${i}`, diff: -10 });
  });
  const bounded = (await f.review(sessionId)).totals.belowZero;
  expect(bounded.atLeast).toBe(true);
  expect(bounded.lines).toBeGreaterThan(1);
});

it('reads a counter’s own counts on the server, and how many sent-back lines wait for each viewer', async () => {
  const f = await fixture();
  const mine = async (sessionId: Id<'stockCountSessions'>, as: typeof f.lead) =>
    (await as.query(count.countLines, { branchId: f.branchId, sessionId, mine: true, paginationOpts: { numItems: 25, cursor: null } })).page.map(row => row.label.split(' ')[0]);
  const sessionId = await f.start({ scope: { kind: 'items', variantIds: [f.robe, f.candle, f.oil] } });
  await f.countAs(sessionId, { Robe: 8 });
  await f.countAs(sessionId, { Candle: 2, Oil: 0 }, f.second);
  expect(await mine(sessionId, f.receiver)).toEqual(['Robe']);
  expect((await mine(sessionId, f.second)).sort()).toEqual(['Candle', 'Oil']);
  expect(await mine(sessionId, f.lead)).toEqual([]);
  await f.send(sessionId);
  // Robe and Candle go back to the second counter: the header says how many lines wait for each viewer.
  const rows = await f.reviewLines(sessionId);
  const { revision } = await f.review(sessionId);
  await f.lead.mutation(count.sendBackForRecount, { branchId: f.branchId, sessionId, lineIds: rows.map(row => row._id), assignee: f.secondId, expectedRevision: revision });
  const header = (as: typeof f.lead) => as.query(count.countSession, { branchId: f.branchId, sessionId });
  await expect(header(f.second)).resolves.toMatchObject({ recountForYou: { lines: 2, atLeast: false } });
  await expect(header(f.receiver)).resolves.toMatchObject({ recountForYou: { lines: 0, atLeast: false } });
  await expect(f.review(sessionId)).resolves.toMatchObject({ totals: { recountLines: { lines: 2, atLeast: false } } });
  // Sent-back lines leave the counter's own counts until counted again.
  expect(await mine(sessionId, f.second)).toEqual(['Oil']);
});

it('keeps a changed line on its page when it gets a reason, across 100 changed lines', async () => {
  const f = await fixture();
  const variantIds = await f.t.run(async ctx => {
    const ids: Id<'productVariants'>[] = [];
    for (let i = 0; i < 100; i++) ids.push(await seedCountItem(ctx, f.branchId, f.categoryId, { name: `Towel ${String(i).padStart(3, '0')}`, sku: `TOW-${i}`, onHand: 5 }));
    return ids;
  });
  const sessionId = await f.start({ scope: { kind: 'items', variantIds } });
  const rows = await f.lines(sessionId);
  for (let from = 0; from < rows.length; from += 25) {
    await f.receiver.mutation(count.saveCounts, {
      branchId: f.branchId, sessionId,
      entries: rows.slice(from, from + 25).map((row, i) => ({ lineId: row._id, quantity: 4, mode: 'replace' as const, clientKey: `long${from + i}`, expectedRevision: row.revision })),
    });
  }
  await f.send(sessionId);
  const page = (cursor: string | null) => f.lead.query(count.countReviewLines, { branchId: f.branchId, sessionId, paginationOpts: { numItems: 25, cursor } });
  const first = await page(null);
  const second = await page(first.continueCursor);
  const ids = (result: { page: { _id: string }[] }) => result.page.map(line => line._id);
  // The first line of the first page and of the second: an answered line used to move past every loaded page.
  await f.lead.mutation(count.setCountReasons, {
    branchId: f.branchId, sessionId,
    entries: [first.page[0]!, second.page[0]!].map(line => ({ lineId: line._id, reasonCode: 'entry_error', expectedRevision: line.revision })),
  });
  const firstAfter = await page(null);
  const secondAfter = await page(firstAfter.continueCursor);
  expect(ids(firstAfter)).toEqual(ids(first));
  expect(ids(secondAfter)).toEqual(ids(second));
  expect(firstAfter.page[0]!.reasonCode).toBe('entry_error');
  const all = await f.reviewLines(sessionId);
  expect(new Set(all.map(line => line._id)).size).toBe(100);
  await expect(f.review(sessionId)).resolves.toMatchObject({ totals: { missingReasons: 98 } });
}, 60_000);
