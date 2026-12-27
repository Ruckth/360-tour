import { validate } from 'convex-helpers/validators';
import { v } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import type { StaffActor } from '../../auth/model';
import { insertVoucherCode, type AdjustmentChange, type AdjustmentWriter } from '../../commerce/model';
import { reserveWrites } from '../../lib/readBudget';
import { endAfterPause, isCredit, VOUCHER_SALE, voucherEnd } from '../../shared/commerce';
import { assertMoney } from '../../shared/money';
import { refuse } from '../../shared/refuse';
import { containsVoucherCode } from '../../shared/voucherCode';
import { coversBranch } from './creditSpend';
import { markChaseStale } from './customerChaseQueue';
import { readOrderProjection } from './orderLifecycle';

/**
 * Changes to a sold gift voucher (rules: docs/commerce/vouchers.md). Who may do what is the shared edit
 * engine's rule (commerce `adjust`): this writer adds the branch and what the voucher itself allows.
 * Prepaid credit and invite rewards have no code and are edited elsewhere, or not at all.
 */

type Voucher = Doc<'vouchers'>;
type Balances = { paid: number; goodwill: number };
type EntryKind = Doc<'voucherEntries'>['kind'];

export const nameInput = v.object({ name: v.string() });
export const lastDayInput = v.object({ lastDay: v.string(), consent: v.optional(v.string()) });
export const amountInput = v.object({ amount: v.number() });

const balances = (voucher: Voucher): Balances => ({ paid: voucher.paidBalance, goodwill: voucher.goodwillBalance });
/** Past its last day, whether or not the nightly job has written it down. A pause stops the clock. */
export const voucherEnded = (voucher: Voucher, now: number) => voucher.status === 'expired' ||
  (voucher.status === 'active' && !voucher.pause && voucher.effectiveExpiresAt !== null && now >= voucher.effectiveExpiresAt);

/** A gift voucher at a branch this person works at; anything else reads as missing. */
export async function giftVoucher(ctx: MutationCtx, actor: StaffActor, id: Id<'vouchers'>): Promise<Voucher> {
  const voucher = await readOrderProjection(ctx, () => ctx.db.get(id));
  if (!voucher || isCredit(voucher) || !voucher.activeCodeId || !coversBranch(actor, voucher.branchId)) {
    refuse('ADJUSTMENT_TARGET_MISSING', 'Voucher not found.');
  }
  return voucher;
}

/**
 * What is left after the last day: nothing on a voucher sold alone. A voucher from a package keeps its paid
 * value for a refund when the package's terms say so; goodwill always goes.
 */
const keptAfterEnd = (voucher: Voucher): Balances =>
  ({ paid: voucher.source.kind === 'package' && voucher.terms.preserveExpiredPackageValue ? voucher.paidBalance : 0, goodwill: 0 });

/** Writes that a voucher ended: its status, what was lost, and one ledger entry per end date. Reserve 2 writes. */
export async function writeVoucherExpiry(ctx: MutationCtx, voucher: Voucher, now: number) {
  const before = balances(voucher), after = keptAfterEnd(voucher);
  await ctx.db.patch(voucher._id, { status: 'expired', paidBalance: after.paid, goodwillBalance: after.goodwill, revision: voucher.revision + 1 });
  await ctx.db.insert('voucherEntries', {
    voucherId: voucher._id, kind: 'expire', sourceKey: `expire:${voucher._id}:${voucher.effectiveExpiresAt}`,
    before, after, guestFact: { key: 'expired' }, actor: 'system', createdAt: now,
  });
  await markChaseStale(ctx, [voucher.customerId]);
  return { paid: before.paid - after.paid, goodwill: before.goodwill - after.goodwill };
}

/** What an ended voucher lost: from its last end if that is written down, else what the end takes. */
export async function lostValue(ctx: QueryCtx, voucher: Voucher) {
  if (voucher.status !== 'expired') {
    const before = balances(voucher), after = keptAfterEnd(voucher);
    return before.paid - after.paid + before.goodwill - after.goodwill;
  }
  const last = await readOrderProjection(ctx, () => ctx.db.query('voucherEntries')
    .withIndex('by_voucherId_and_kind', q => q.eq('voucherId', voucher._id).eq('kind', 'expire')).order('desc').first());
  return last ? last.before.paid - last.after.paid + last.before.goodwill - last.after.goodwill : 0;
}

type Edit = {
  before: AdjustmentChange['before']; after: AdjustmentChange['after']; fact: Doc<'voucherEntries'>['guestFact'];
  kind?: EntryKind; patch: Partial<Voucher>; goodwill?: number; consent?: AdjustmentChange['consent'];
  /** What the voucher held just before, when an end is written down first. */
  base?: Balances;
  /** Writes before the voucher's own patch and entry (a new code, an end not yet written down). */
  first?: () => Promise<Partial<Voucher> | void>; writes?: number;
};

export const voucherWriter: AdjustmentWriter = {
  assertScope: async (ctx, actor, { target, kind }) => {
    if (target.targetType !== 'voucher') refuse('ADJUSTMENT_UNSUPPORTED', 'This edit is unavailable for the selected target.');
    const voucher = await giftVoucher(ctx, actor, target.targetId);
    // Bringing back lost value is a gift, so it is a manager's own decision, never one a cashier rule can open.
    if (kind === 'extend' && actor.role === 'cashier' && voucherEnded(voucher, Date.now())) {
      refuse('NEEDS_MANAGER', 'Only a manager can bring back an expired voucher.');
    }
  },
  prepare: async (ctx, actor, { target, kind, input }) => {
    if (target.targetType !== 'voucher') refuse('ADJUSTMENT_UNSUPPORTED', 'This edit is unavailable for the selected target.');
    const voucher = await giftVoucher(ctx, actor, target.targetId);
    const now = Date.now();
    const held = balances(voucher);
    const ended = voucherEnded(voucher, now);
    const live = () => {
      if (voucher.status === 'disabled' || voucher.status === 'revoked') refuse('ADJUSTMENT_CLOSED', 'This voucher is no longer in use.');
      if (ended) refuse('ADJUSTMENT_ENDED', 'This voucher has expired. Extend it first.');
    };
    const edit = await (async (): Promise<Edit> => {
      switch (kind) {
        case 'rename': {
          if (!validate(nameInput, input)) break;
          const name = input.name.trim();
          if (name.length > VOUCHER_SALE.nameMax) refuse('ADJUSTMENT_INVALID_INPUT', `Keep the name within ${VOUCHER_SALE.nameMax} characters.`);
          if (containsVoucherCode(name)) refuse('ADJUSTMENT_INVALID_INPUT', 'Keep voucher codes out of the name.');
          if (name === (voucher.name ?? '')) refuse('ADJUSTMENT_NO_CHANGE', 'The name is unchanged.');
          return { before: { name: voucher.name ?? null }, after: { name: name || null }, patch: { name: name || undefined },
            fact: name ? { key: 'renamed', args: { name } } : { key: 'updated' } };
        }
        case 'extend':
        case 'shorten': {
          if (!validate(lastDayInput, input)) break;
          if (voucher.status === 'disabled' || voucher.status === 'revoked') live();
          const { effectiveExpiresAt } = voucher;
          const end = voucherEnd(input.lastDay, now);
          if (end === null) refuse('ADJUSTMENT_INVALID_INPUT', 'Choose a day from today on, at most ten years away.');
          if (kind === 'shorten') {
            live();
            if (effectiveExpiresAt !== null && end >= effectiveExpiresAt) refuse('ADJUSTMENT_INVALID_INPUT', 'Choose an earlier last day.');
            const evidence = input.consent?.trim() ?? '';
            return { before: { effectiveExpiresAt }, after: { effectiveExpiresAt: end }, patch: { effectiveExpiresAt: end },
              fact: { key: 'updated' }, consent: { recordedAt: now, evidence } };
          }
          if (effectiveExpiresAt === null) refuse('ADJUSTMENT_NO_CHANGE', 'This voucher has no last day.');
          if (end <= effectiveExpiresAt) refuse('ADJUSTMENT_INVALID_INPUT', 'Choose a later last day.');
          if (!ended) {
            return { before: { effectiveExpiresAt }, after: { effectiveExpiresAt: end }, patch: { effectiveExpiresAt: end }, fact: { key: 'extended', args: { date: end } } };
          }
          // The lost value comes back as goodwill: nobody paid for it again, so it can never be refunded.
          const lost = await lostValue(ctx, voucher);
          const base = keptAfterEnd(voucher);
          return {
            base,
            before: { effectiveExpiresAt, status: 'expired', goodwillBalance: 0 }, after: { effectiveExpiresAt: end, status: 'active', goodwillBalance: lost },
            patch: { effectiveExpiresAt: end, status: 'active', paidBalance: base.paid, goodwillBalance: lost }, goodwill: lost,
            fact: { key: 'extended', args: { date: end } },
            ...(voucher.status === 'active' ? { writes: 2, first: async () => { await writeVoucherExpiry(ctx, voucher, now); } } : {}),
          };
        }
        case 'pause': {
          live();
          if (voucher.pause) refuse('ADJUSTMENT_NO_CHANGE', 'This voucher is already paused.');
          return { before: { pause: false }, after: { pause: true }, patch: { pause: { startedAt: now } }, fact: { key: 'paused' } };
        }
        case 'resume': {
          live();
          if (!voucher.pause) refuse('ADJUSTMENT_NO_CHANGE', 'This voucher is not paused.');
          const { effectiveExpiresAt, pause } = voucher;
          const end = effectiveExpiresAt === null ? null : endAfterPause(effectiveExpiresAt, pause.startedAt, now);
          return { before: { pause: true, effectiveExpiresAt }, after: { pause: false, effectiveExpiresAt: end }, patch: { pause: undefined, effectiveExpiresAt: end },
            fact: end === null ? { key: 'updated' } : { key: 'resumed', args: { date: end } } };
        }
        case 'addGoodwill':
        case 'removeGoodwill': {
          if (!validate(amountInput, input)) break;
          live();
          assertMoney(input.amount, 'Amount');
          const sign = kind === 'addGoodwill' ? 1 : -1;
          const goodwill = held.goodwill + sign * input.amount;
          if (goodwill < 0) refuse('ADJUSTMENT_INVALID_INPUT', 'Only goodwill can be taken off. Paid value leaves through a return.');
          if (goodwill > VOUCHER_SALE.max) refuse('ADJUSTMENT_INVALID_INPUT', 'Goodwill on one voucher is at most ฿20,000.');
          return { before: { goodwillBalance: held.goodwill }, after: { goodwillBalance: goodwill }, patch: { goodwillBalance: goodwill },
            goodwill: sign * input.amount, fact: { key: sign > 0 ? 'goodwillAdded' : 'goodwillRemoved' } };
        }
        case 'disable': {
          live();
          return { before: { status: 'active' }, after: { status: 'disabled' }, patch: { status: 'disabled' }, kind: 'disable', fact: { key: 'disabled' },
            writes: 1, first: async () => { await ctx.db.patch(voucher.activeCodeId!, { status: 'disabled' }); } };
        }
        case 'reissue': {
          // A stopped voucher comes back with a new code; its value never left.
          if (voucher.status !== 'disabled') live();
          const old = await readOrderProjection(ctx, () => ctx.db.get(voucher.activeCodeId!));
          return { before: { code: old?.mask ?? null, status: voucher.status }, after: { code: '••••', status: 'active' }, patch: { status: 'active' }, kind: 'reissue', fact: { key: 'reissued' },
            writes: 2, first: async () => {
              await ctx.db.patch(voucher.activeCodeId!, { status: 'replaced' });
              return { activeCodeId: await insertVoucherCode(ctx, voucher._id) };
            } };
        }
      }
      refuse('ADJUSTMENT_INVALID_INPUT', 'This edit is unavailable for a voucher.');
    })();
    const { before, after, patch, fact, kind: entryKind = 'edit', goodwill = 0, consent, base = held, first, writes = 0 } = edit;
    return {
      before, after, goodwillFaceValueDelta: goodwill, ...(consent ? { consent } : {}),
      apply: async ({ revisionAfter, recordedAt, sourceKey, reasonCode, reasonText }) => {
        reserveWrites(ctx, 2 + writes);
        const extra = await first?.();
        await ctx.db.patch(voucher._id, { ...patch, ...extra, revision: revisionAfter });
        const id = await ctx.db.insert('voucherEntries', {
          voucherId: voucher._id, kind: entryKind, sourceKey, before: base,
          after: { paid: patch.paidBalance ?? held.paid, goodwill: patch.goodwillBalance ?? held.goodwill },
          guestFact: fact, actor: actor.email, createdAt: recordedAt, reasonCode, reasonText,
        });
        await markChaseStale(ctx, [voucher.customerId]);
        return [{ kind: 'voucherEntry' as const, id }];
      },
    };
  },
};
