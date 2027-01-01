// invariant-only: plain Errors here are invariants: callers treat ConvexError as a refusal and must not swallow these. User-facing refusals use shared/refuse.
import { v } from 'convex/values';
import type { Doc, Id, TableNames } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { readBudget, reserveWrites } from '../../lib/readBudget';
import type { Tender, TenderMethod } from '../../shared/orderMath';
import { sha256 } from '../../shared/displayTokens';

const TILL_PAGE_SIZE = 32;
const ATTEMPT_STATUS_LIMIT = 12;

export const tillPaymentRollout = v.object({
  retired: v.optional(v.object({
    at: v.number(),
    actor: v.string(),
    reason: v.string(),
  })),
  /** Retired: which pay panel the till had loaded, and its open direct panels. Cleared by maintenance/paymentRollout. */
  acknowledged: v.optional(v.object({ mode: v.literal('attempts'), revision: v.number(), at: v.number() })),
  panels: v.optional(v.array(v.object({ panelKey: v.string(), orderId: v.id('orders'), actor: v.string(), openedAt: v.number() }))),
});

export async function readPaymentRows<T>(ctx: QueryCtx, read: () => Promise<readonly T[]>) {
  const budget = readBudget(ctx);
  budget.range();
  budget.assert();
  const rows = await read();
  for (const row of rows) budget.document(row);
  budget.assert();
  return rows;
}

export async function findPaymentTill(ctx: QueryCtx, tillId: Id<'tills'>): Promise<Doc<'tills'> | undefined> {
  const [till] = await readPaymentRows(ctx, async () => {
    const till = await ctx.db.get('tills', tillId);
    return till ? [till] : [];
  });
  return till;
}

export function validPaymentDeviceKey(key: string | undefined): key is string {
  return key !== undefined && /^[A-Za-z0-9_-]{20,128}$/.test(key);
}

export const paymentTabArgs = { tabKey: v.optional(v.string()) };
type PaymentTab = { tillId: string; tabKey?: string };

export async function ownsPaymentAttempt(
  attempt: Doc<'paymentAttempts'>, actor: { tokenIdentifier?: string }, args: PaymentTab,
) {
  return actor.tokenIdentifier !== undefined && attempt.tillId === args.tillId && attempt.ownerToken === actor.tokenIdentifier &&
    validPaymentDeviceKey(args.tabKey) && attempt.ownerTab === await sha256(args.tabKey);
}

export async function findDevicePaymentTill(ctx: QueryCtx, deviceKey: string) {
  const hash = await sha256(deviceKey);
  const [till] = await readPaymentRows(ctx, () => ctx.db.query('tills')
    .withIndex('by_paymentDeviceHash', q => q.eq('paymentDeviceHash', hash)).take(1));
  return till;
}

export async function ensurePaymentTill(ctx: MutationCtx, deviceKey: string) {
  const till = await findDevicePaymentTill(ctx, deviceKey);
  if (till) {
    if (till.number === undefined) {
      reserveWrites(ctx, 1);
      await ctx.db.patch('tills', till._id, { number: await tillNumber(ctx, till) });
    }
    return till._id;
  }
  const [latest] = await readPaymentRows(ctx, () => ctx.db.query('tills').order('desc').take(1));
  const number = latest ? await tillNumber(ctx, latest) + 1 : 1;
  reserveWrites(ctx, 1);
  return await ctx.db.insert('tills', { key: 'payment', paymentDeviceHash: await sha256(deviceKey), number });
}

/** Tills read to number one from before numbers were written: tills are never deleted, so its place holds. */
const NUMBERED_TILLS = 500;

export async function tillNumber(ctx: QueryCtx, till: Doc<'tills'>) {
  if (till.number !== undefined) return till.number;
  const earlier = await readPaymentRows(ctx, () => ctx.db.query('tills')
    .withIndex('by_creation_time', q => q.lt('_creationTime', till._creationTime)).take(NUMBERED_TILLS));
  return earlier.length + 1;
}

export async function paymentTillLabel(ctx: QueryCtx, till: Doc<'tills'>) {
  return till.name ?? `${till.key === 'default' ? 'Default till' : 'Till'} ${await tillNumber(ctx, till)}`;
}

export async function retirePaymentTill(
  ctx: MutationCtx, till: Doc<'tills'>, info: { at: number; actor: string; reason: string },
) {
  reserveWrites(ctx, 1);
  await ctx.db.patch('tills', till._id, {
    key: 'retired',
    paymentRollout: { ...till.paymentRollout, retired: info },
  });
}

/** The tills that can take payment, newest first. */
export async function paymentTills(ctx: QueryCtx) {
  const tills = await readPaymentRows(ctx, () => ctx.db.query('tills')
    .withIndex('by_key', q => q.eq('key', 'payment')).order('desc').take(TILL_PAGE_SIZE + 1));
  return { tills: tills.slice(0, TILL_PAGE_SIZE), more: tills.length > TILL_PAGE_SIZE };
}

async function openAttemptGroups(ctx: QueryCtx) {
  const states = ['collecting', 'refused', 'recovering'] as const;
  return await Promise.all(states.map(status => readPaymentRows(ctx, () =>
    ctx.db.query('paymentAttempts').withIndex('by_status', q => q.eq('status', status)).take(ATTEMPT_STATUS_LIMIT + 1),
  )));
}

/** The attempts still open, the oldest first. */
export async function waitingAttempts(ctx: QueryCtx) {
  return (await openAttemptGroups(ctx)).flatMap(group => group.slice(0, ATTEMPT_STATUS_LIMIT)).sort((a, b) => a._creationTime - b._creationTime);
}

export async function openPaymentAttempts(ctx: QueryCtx) {
  const groups = await openAttemptGroups(ctx);
  return {
    attempts: groups.flatMap(group => group.slice(0, ATTEMPT_STATUS_LIMIT).map(attempt => ({
      attemptId: attempt._id, orderId: attempt.orderId, tillId: attempt.tillId,
      owner: attempt.owner, status: attempt.status, openedAt: attempt.createdAt,
    }))),
    moreAttempts: groups.some(group => group.length > ATTEMPT_STATUS_LIMIT),
  };
}

export async function paymentGet<T extends TableNames>(ctx: QueryCtx, id: Id<T>) {
  const budget = readBudget(ctx);
  budget.range();
  budget.assert();
  const doc = await ctx.db.get(id);
  if (doc) budget.document(doc);
  budget.assert();
  return doc;
}

export function needsPaymentCheck(leg: Doc<'paymentAttempts'>['legs'][number]) {
  return leg.state === 'instructed' || leg.state === 'unknown';
}

export const MAX_PAYMENT_ATTEMPT_DEPTH = 20;

/** A child can start only once its parent is fully checked. Count immutable evidence across the chain. */
export async function paymentEvidence(ctx: QueryCtx, attempt: Doc<'paymentAttempts'>) {
  const chain = [attempt];
  let parentId = attempt.parentAttemptId;
  while (parentId) {
    if (chain.length >= MAX_PAYMENT_ATTEMPT_DEPTH) throw new Error('Payment recovery exceeds its supported depth.');
    const parent = await paymentGet(ctx, parentId);
    if (!parent || parent.orderId !== attempt.orderId || parent.status !== 'resolved') {
      throw new Error('The payment recovery chain is incomplete.');
    }
    chain.push(parent);
    parentId = parent.parentAttemptId;
  }
  const kept = new Map<TenderMethod, Tender>();
  const check: { kind: 'collection' | 'give_back'; leg: Doc<'paymentAttempts'>['legs'][number] }[] = [];
  for (const step of [...chain].reverse()) {
    for (const [kind, legs] of [['collection', step.legs], ['give_back', step.resolution?.giveBackLegs ?? []]] as const) {
      for (const leg of legs) {
        if (needsPaymentCheck(leg)) check.push({ kind, leg });
        if (leg.state !== 'taken') continue;
        const existing = kept.get(leg.method);
        const amount = (existing?.amount ?? 0) + (kind === 'collection' ? leg.amount : -leg.amount);
        if (amount < 0) throw new Error('Give-back exceeds verified money taken for this method.');
        if (amount) kept.set(leg.method, { method: leg.method, amount, ...(existing || kind === 'give_back' ? {} : { received: leg.received }) });
        else kept.delete(leg.method);
      }
    }
  }
  return { kept: [...kept.values()], check, depth: chain.length };
}
