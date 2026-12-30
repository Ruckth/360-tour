import { validate } from 'convex-helpers/validators';
import { v } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import type { StaffActor } from '../../auth/model';
import { transferHistorySourceKey, type AdjustmentChange, type AdjustmentWriter } from '../../commerce/model';
import { reserveWrites } from '../../lib/readBudget';
import { endToday, PACKAGE_SALE, voucherEnd } from '../../shared/commerce';
import { refuse } from '../../shared/refuse';
import { coversBranch } from './creditSpend';
import { assertCustomerCanLink } from './customerAccess';
import { markChaseStale } from './customerChaseQueue';
import { samePerson } from './customerIds';
import { requireReach } from './customerScope';
import { readOrderProjection } from './orderLifecycle';
import { grantEnded, sessionsLeft } from './sessionDesk';
import { lastDayInput } from './voucherEdits';

/**
 * Changes to a sold package (rules: docs/commerce/packages.md). Who may do what is the shared edit engine's rule
 * (commerce `adjust`): this writer adds the branch, the guests a person may open, and what the package itself allows.
 */

type Grant = Doc<'sessionGrants'>;
type Balances = { paid: number; goodwill: number };

export const sessionsInput = v.object({ sessions: v.number() });
export const servicesInput = v.object({ serviceIds: v.array(v.id('services')), consent: v.string() });
export const newOwnerInput = v.object({ customerId: v.id('customers'), consent: v.string() });

export const GRANT_EDITS = ['extend', 'transfer', 'pause', 'resume', 'addGoodwill', 'removeGoodwill', 'narrowServices', 'shorten'] as const;

/** Whether the package allows this change now, rights aside. The writer below refuses the same cases with the reason. */
export function grantEditFits(kind: (typeof GRANT_EDITS)[number], grant: Grant, actor: Pick<StaffActor, 'capabilities'>, now: number) {
  const live = !grantEnded(grant, now), left = sessionsLeft(grant) > 0;
  switch (kind) {
    // Bringing an ended package back is a manager's own decision.
    case 'extend': return left && (live || actor.capabilities.approve);
    case 'transfer': return live && left && grant.issuedTerms.allowTransfer;
    case 'pause': return live && left && !grant.pause;
    case 'resume': return !!grant.pause;
    case 'addGoodwill': return live;
    case 'removeGoodwill': return live && grant.goodwillUnits > 0;
    case 'narrowServices': return live && left && grant.issuedTerms.serviceIds.length > 1;
    case 'shorten': return live && left;
  }
}

/** A sold package at a branch this person works at, of a guest they may open; anything else reads as missing. */
export async function soldGrant(ctx: MutationCtx, actor: StaffActor, id: Id<'sessionGrants'>) {
  const grant = await readOrderProjection(ctx, () => ctx.db.get(id));
  if (!grant || !coversBranch(actor, grant.branchId)) refuse('ADJUSTMENT_TARGET_MISSING', 'Package not found.');
  await requireReach(ctx, actor, grant.ownerId);
  return grant;
}

/** Everything one package row sold: its sessions (one grant for each part) and whether a gift voucher in it still has value. */
export async function soldTogether(ctx: QueryCtx, grant: Grant) {
  const line = await readOrderProjection(ctx, () => ctx.db.get(grant.lineId));
  const contents = line?.saleSnapshot?.contents ?? [];
  const read = <T>(rows: Promise<T | null>[]) => Promise.all(rows).then(found => found.filter(row => row !== null));
  const [grants, vouchers] = await Promise.all([
    read(contents.flatMap(part => part.grantId ? [readOrderProjection(ctx, () => ctx.db.get(part.grantId!))] : [])),
    read(contents.flatMap(part => part.voucherId ? [readOrderProjection(ctx, () => ctx.db.get(part.voucherId!))] : [])),
  ]);
  return { grants, voucherLeft: vouchers.some(voucher => voucher.status === 'active' && voucher.paidBalance + voucher.goodwillBalance > 0) };
}

type Edit = {
  before: AdjustmentChange['before']; after: AdjustmentChange['after']; fact: Doc<'sessionUses'>['guestFact'];
  patch: Partial<Grant>; balances?: Balances; sessions?: number; consent?: string;
  /** Other sessions of the same sold package that move with it. */
  moves?: { ownerId: Id<'customers'>; others: Grant[] };
};

export const grantWriter: AdjustmentWriter = {
  assertScope: async (ctx, actor, { target, kind }) => {
    if (target.targetType !== 'grant') refuse('ADJUSTMENT_UNSUPPORTED', 'This can’t be changed here. Open its receipt and change it there.');
    const grant = await soldGrant(ctx, actor, target.targetId);
    if (kind === 'extend' && !actor.capabilities.approve && grantEnded(grant, Date.now())) {
      refuse('NEEDS_MANAGER', 'Only a manager can bring back an expired package.');
    }
  },
  prepare: async (ctx, actor, { target, kind, input }) => {
    if (target.targetType !== 'grant') refuse('ADJUSTMENT_UNSUPPORTED', 'This can’t be changed here. Open its receipt and change it there.');
    const grant = await soldGrant(ctx, actor, target.targetId);
    const now = Date.now(), ended = grantEnded(grant, now), { expiresAt, issuedTerms } = grant;
    const held: Balances = { paid: grant.paidUnits, goodwill: grant.goodwillUnits };
    const live = (needsSessions = true) => {
      if (ended) refuse('ADJUSTMENT_ENDED', 'This package has expired. Extend it first.');
      if (needsSessions && !sessionsLeft(grant)) refuse('ADJUSTMENT_CLOSED', 'This package has no sessions left.');
    };
    // A new last day already counts the days paused so far: the pause adds only those from now on.
    const pausedFromNow = grant.pause ? { pause: { ...grant.pause, startedAt: now } } : {};
    const edit = await (async (): Promise<Edit> => {
      switch (kind) {
        case 'extend':
        case 'shorten': {
          if (!validate(lastDayInput, input)) break;
          if (kind === 'shorten') live();
          else if (!sessionsLeft(grant)) refuse('ADJUSTMENT_CLOSED', 'This package has no sessions left.');
          const end = voucherEnd(input.lastDay, now);
          if (end === null) refuse('ADJUSTMENT_INVALID_INPUT', 'Choose a day from today on, at most ten years away.');
          const current = endToday(expiresAt, grant.pause, now);
          if (kind === 'shorten' ? end >= current : end <= current) refuse('ADJUSTMENT_INVALID_INPUT', kind === 'shorten' ? 'Choose an earlier last day.' : 'Choose a later last day.');
          const change = { before: { expiresAt }, after: { expiresAt: end }, patch: { expiresAt: end, ...pausedFromNow } };
          if (kind === 'shorten') return { ...change, fact: { key: 'updated' }, consent: input.consent ?? '' };
          const fact = { key: 'extended' as const, args: { date: end } };
          if (!ended || grant.terms.preserveExpiredPackageValue || !held.paid) return { ...change, fact };
          // Sold under terms that end the money with the last day: the sessions come back as a gift, never to be refunded.
          const balances = { paid: 0, goodwill: held.paid + held.goodwill };
          return { before: { ...change.before, paidUnits: held.paid, goodwillUnits: held.goodwill }, after: { ...change.after, paidUnits: 0, goodwillUnits: balances.goodwill },
            patch: change.patch, balances, sessions: held.paid, fact };
        }
        case 'pause': {
          live();
          if (grant.pause) refuse('ADJUSTMENT_NO_CHANGE', 'This package is already paused.');
          return { before: { pause: false }, after: { pause: true }, patch: { pause: { startedAt: now } }, fact: { key: 'paused' } };
        }
        case 'resume': {
          if (!grant.pause) refuse('ADJUSTMENT_NO_CHANGE', 'This package is not paused.');
          const end = endToday(expiresAt, grant.pause, now);
          return { before: { pause: true, expiresAt }, after: { pause: false, expiresAt: end }, patch: { pause: undefined, expiresAt: end }, fact: { key: 'resumed', args: { date: end } } };
        }
        case 'addGoodwill':
        case 'removeGoodwill': {
          if (!validate(sessionsInput, input)) break;
          live(false);
          const { sessions } = input;
          if (!Number.isSafeInteger(sessions) || sessions < 1) refuse('ADJUSTMENT_INVALID_INPUT', 'Enter a whole number of sessions.');
          const sign = kind === 'addGoodwill' ? 1 : -1, goodwill = held.goodwill + sign * sessions;
          if (goodwill < 0) refuse('ADJUSTMENT_INVALID_INPUT', 'Only goodwill sessions can be taken off. Paid ones leave through a return.');
          if (goodwill > PACKAGE_SALE.maxUnits) refuse('ADJUSTMENT_INVALID_INPUT', `A package holds at most ${PACKAGE_SALE.maxUnits} goodwill sessions.`);
          return { before: { goodwillUnits: held.goodwill }, after: { goodwillUnits: goodwill }, patch: {}, balances: { ...held, goodwill }, sessions: sign * sessions,
            fact: { key: sign > 0 ? 'goodwillAdded' : 'goodwillRemoved' } };
        }
        case 'narrowServices': {
          if (!validate(servicesInput, input)) break;
          live();
          const keep = issuedTerms.serviceIds.filter(id => input.serviceIds.includes(id));
          if (!keep.length || new Set(input.serviceIds).size !== keep.length) refuse('ADJUSTMENT_INVALID_INPUT', "Keep at least one of the package's own services.");
          if (keep.length === issuedTerms.serviceIds.length) refuse('ADJUSTMENT_NO_CHANGE', 'The services are unchanged.');
          return { before: { sessions: [{ key: 'services', serviceIds: issuedTerms.serviceIds }] }, after: { sessions: [{ key: 'services', serviceIds: keep }] },
            patch: { issuedTerms: { ...issuedTerms, serviceIds: keep } }, fact: { key: 'updated' }, consent: input.consent };
        }
        case 'transfer': {
          if (!validate(newOwnerInput, input)) break;
          live();
          if (!issuedTerms.allowTransfer) refuse('ADJUSTMENT_CLOSED', "This package was sold as one that can't be passed on.");
          const { customerId } = input;
          await requireReach(ctx, actor, customerId, { created: true });
          assertCustomerCanLink(await readOrderProjection(ctx, () => ctx.db.get(customerId)));
          if (await samePerson(ctx, customerId, grant.ownerId)) refuse('ADJUSTMENT_NO_CHANGE', 'This package is already theirs.');
          // All unused sessions of the package go together; the last day stays. A used-up part stays as history.
          const others = (await soldTogether(ctx, grant)).grants.filter(row => row._id !== grant._id && sessionsLeft(row) > 0);
          if (others.some(row => row.pendingReturnId)) refuse('ADJUSTMENT_RETURN_PENDING', 'Finish the open return before editing this record.');
          // Who had it and who has it now are never written here: the next guest may read this history.
          return { before: {}, after: {}, patch: { ownerId: customerId, passedOnAt: now }, fact: { key: 'transferredIn' }, consent: input.consent, moves: { ownerId: customerId, others } };
        }
      }
      refuse('ADJUSTMENT_INVALID_INPUT', 'This edit is unavailable for a package.');
    })();
    const { before, after, patch, fact, balances = held, sessions = 0, consent, moves } = edit;
    return {
      before, after, quantityDelta: sessions, ...(consent === undefined ? {} : { consent: { recordedAt: now, evidence: consent.trim(), customerId: grant.ownerId } }),
      apply: async ({ revisionAfter, recordedAt, sourceKey, reasonCode, reasonText }) => {
        const write = async (row: Grant, revision: number, key: string, change: Partial<Grant>, next: Balances) => {
          reserveWrites(ctx, 2 + row.grantServiceIds.length);
          const services = change.issuedTerms?.serviceIds;
          const usable = next.paid + next.goodwill > 0 && !('pause' in change ? change.pause : row.pause);
          const grantServiceIds: Id<'grantServices'>[] = [];
          for (const id of row.grantServiceIds) {
            const service = await readOrderProjection(ctx, () => ctx.db.get(id));
            if (services && service && !services.includes(service.serviceId)) { await ctx.db.delete(id); continue; }
            grantServiceIds.push(id);
            await ctx.db.patch(id, { usable, expiresAt: change.expiresAt ?? row.expiresAt, ownerId: change.ownerId ?? row.ownerId });
          }
          await ctx.db.patch(row._id, { ...change, ...(services ? { grantServiceIds } : {}), paidUnits: next.paid, goodwillUnits: next.goodwill, revision });
          return await ctx.db.insert('sessionUses', {
            grantId: row._id, kind: kind === 'transfer' ? 'transfer' : 'edit', sourceKey: key, createdAt: recordedAt, actor: actor.email,
            before: { paid: row.paidUnits, goodwill: row.goodwillUnits }, after: next, guestFact: fact, reasonCode, reasonText,
            ...(moves ? { beneficiaryId: moves.ownerId } : {}),
          });
        };
        const id = await write(grant, revisionAfter, sourceKey, patch, balances);
        const effects = [{ kind: 'sessionUse' as const, id }];
        for (const row of moves?.others ?? []) {
          const moved = await write(row, row.revision + 1, transferHistorySourceKey({ targetType: 'grant', targetId: row._id }, row.revision + 1),
            { ownerId: moves!.ownerId, passedOnAt: now }, { paid: row.paidUnits, goodwill: row.goodwillUnits });
          effects.push({ kind: 'sessionUse', id: moved });
        }
        await markChaseStale(ctx, [grant.ownerId, moves?.ownerId]);
        return effects;
      },
    };
  },
};
