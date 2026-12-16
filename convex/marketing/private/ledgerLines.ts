import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { guestEarn, resortYear, type Payee } from '../../shared/referralLedger';
import type { ProgrammeSettings } from '../../shared/referralProgram';

/**
 * The append-only referral ledger: earn, reversal and milestone lines in integer satang.
 * Lines are never edited: every change to what a payee holds is one more line for the difference.
 */

/** Lines one credit can have: an earn, a milestone and a reversal per payee change or refund. */
const CREDIT_LINES = 200;
/** A guest's lines read to count rewarded friends (capped at 50 a year). */
const GUEST_LINES = 2000;

type Credit = Pick<Doc<'affiliateCredits'>, '_id' | 'programVersion'>;
type Line = Doc<'referralLedger'>;

export async function creditLines(ctx: QueryCtx, creditId: Id<'affiliateCredits'>) {
  return ctx.db.query('referralLedger').withIndex('by_creditId', q => q.eq('creditId', creditId)).take(CREDIT_LINES);
}

const isPayee = (line: Line, payee: Payee) =>
  payee.kind === 'partner' ? line.affiliateId === payee.affiliateId : line.customerId === payee.customerId;

/** What one payee holds on a credit: its earn and reversal lines (milestones are the guest's, not the sale's). */
export function payeeTotal(lines: readonly Line[], payee: Payee) {
  return lines.filter(line => isPayee(line, payee) && line.kind !== 'milestone').reduce((total, line) => total + line.amount, 0);
}

async function appendLine(
  ctx: MutationCtx,
  credit: Credit,
  payee: Payee,
  line: { kind: Line['kind']; amount: number; note?: string },
  actor: string,
) {
  return ctx.db.insert('referralLedger', {
    creditId: credit._id,
    payeeKind: payee.kind,
    ...(payee.kind === 'partner' ? { affiliateId: payee.affiliateId } : { customerId: payee.customerId }),
    kind: line.kind,
    amount: line.amount,
    programVersion: credit.programVersion ?? 0,
    ...(line.note ? { note: line.note } : {}),
    createdAt: Date.now(),
    actor,
  });
}

/* ---------- A guest's rewarded friends ---------- */

type BookEntry = {
  /** Earn and reversal lines on this credit. */
  total: number;
  /** When the credit was first earned (its first line). */
  firstAt: number;
  /** Milestone lines on this credit by note (`milestone_3`), with the version they were written under. */
  milestones: Map<string, { amount: number; programVersion: number }>;
};

/** A guest's referral lines by credit. */
async function guestBook(ctx: QueryCtx, customerId: Id<'customers'>) {
  const lines = await ctx.db.query('referralLedger')
    .withIndex('by_customerId_and_createdAt', q => q.eq('customerId', customerId))
    .take(GUEST_LINES);
  const book = new Map<Id<'affiliateCredits'>, BookEntry>();
  for (const line of lines) {
    const entry = book.get(line.creditId) ?? { total: 0, firstAt: line.createdAt, milestones: new Map() };
    if (line.kind === 'milestone') {
      const note = line.note ?? '';
      const held = entry.milestones.get(note);
      entry.milestones.set(note, { amount: (held?.amount ?? 0) + line.amount, programVersion: line.programVersion });
    } else entry.total += line.amount;
    book.set(line.creditId, entry);
  }
  return book;
}

/** Friends whose reward still stands: credits whose earn and reversal lines add up to more than ฿0 (first earned from `from`). */
const rewardedFriends = (book: Map<Id<'affiliateCredits'>, BookEntry>, from = -Infinity) =>
  [...book.values()].filter(entry => entry.total > 0 && entry.firstAt >= from).length;

const milestoneNote = (friends: number) => `milestone_${friends}`;
const milestoneFriends = (note: string) => Number(/^milestone_(\d+)$/.exec(note)?.[1] ?? Number.NaN);

/** The bonus a guest holds for one milestone, over all their credits. */
const milestoneHeld = (book: Map<Id<'affiliateCredits'>, BookEntry>, friends: number) =>
  [...book.values()].reduce((total, entry) => total + (entry.milestones.get(milestoneNote(friends))?.amount ?? 0), 0);

/**
 * Milestones follow the rewarded-friend count: once it drops below a milestone the guest holds, the bonus
 * is reversed (a negative milestone line) on each credit that holds it. The next rewarded friend that
 * reaches it again earns it again.
 */
async function reverseMilestonesAbove(ctx: MutationCtx, payee: Extract<Payee, { kind: 'guest' }>, book: Map<Id<'affiliateCredits'>, BookEntry>, actor: string) {
  const count = rewardedFriends(book);
  for (const [creditId, entry] of book) {
    for (const [note, held] of entry.milestones) {
      if (held.amount <= 0 || !(milestoneFriends(note) > count)) continue;
      await appendLine(ctx, { _id: creditId, programVersion: held.programVersion }, payee, { kind: 'milestone', amount: -held.amount, note }, actor);
      held.amount = 0;
    }
  }
}

/* ---------- Settling what a payee holds ---------- */

export type Settled = { before: number; after: number };

/**
 * Moves what a payee holds on a credit (its earn and reversal lines) to `target` with one line for the
 * difference: an earn line to raise it, a reversal to lower it (`lowerOnly`: never raise). Earlier lines
 * are never edited.
 *
 * Guests: a new reward (nothing held on this credit yet) is ฿0 with note `cap_reached` once the guest
 * holds `capPerYear` rewards this resort year, and a milestone bonus follows when it makes the rewarded
 * count reach a milestone the guest doesn't hold. Only friends whose reward still stands count, so a
 * refund or a pick change that takes a reward to ฿0 also reverses milestones above the new count.
 */
export async function settleTo(
  ctx: MutationCtx,
  credit: Credit,
  payee: Payee,
  target: number,
  settings: ProgrammeSettings,
  actor: string,
  now: number,
  options: { lowerOnly?: boolean; note?: string } = {},
): Promise<Settled> {
  const held = payeeTotal(await creditLines(ctx, credit._id), payee);
  let amount = Math.max(target, 0) - held;
  if (options.lowerOnly) amount = Math.min(amount, 0);
  if (amount === 0) return { before: held, after: held };
  const reversal = { kind: 'reversal' as const, amount, ...(options.note ? { note: options.note } : {}) };
  if (payee.kind === 'partner') {
    await appendLine(ctx, credit, payee, amount > 0 ? { kind: 'earn', amount } : reversal, actor);
    return { before: held, after: held + amount };
  }
  const book = await guestBook(ctx, payee.customerId);
  if (held <= 0 && amount > 0) {
    const result = guestEarn({
      expected: amount,
      rewardedThisYear: rewardedFriends(book, resortYear(now).from),
      rewardedEver: rewardedFriends(book),
    }, settings);
    await appendLine(ctx, credit, payee, { kind: 'earn', amount: result.amount, ...(result.note ? { note: result.note } : {}) }, actor);
    if (result.milestone && milestoneHeld(book, result.milestone.friends) <= 0) {
      await appendLine(ctx, credit, payee, { kind: 'milestone', amount: result.milestone.bonus, note: milestoneNote(result.milestone.friends) }, actor);
    }
    return { before: held, after: held + result.amount };
  }
  await appendLine(ctx, credit, payee, amount > 0 ? { kind: 'earn', amount } : reversal, actor);
  if (held > 0 && held + amount <= 0) {
    book.set(credit._id, { ...(book.get(credit._id) ?? { firstAt: now, milestones: new Map() }), total: held + amount });
    await reverseMilestonesAbove(ctx, payee, book, actor);
  }
  return { before: held, after: held + amount };
}
