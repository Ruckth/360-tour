import { v, type Infer } from 'convex/values';
import { roundRatio } from './money';
import { includedVat } from './orderMath';
import { resortMidnight, resortTodayIso, DAY_MS } from './time';
import {
  categoryValidator, commissionFor, rateFor, rateValidator, rewardFor,
  type Category, type Claimant, type ProgrammeSettings,
} from './referralProgram';

/**
 * Referral money lifecycle, one machine for partner commission and guest invite rewards:
 * Tracked → Review → On hold → Payable → Paid, plus Void and Tracked only (a partner without terms).
 * Pure rules; the ledger rows and credit writes live in convex/marketing.
 */

export const STAGES = ['tracked', 'review', 'on_hold', 'payable', 'paid', 'void', 'tracked_only'] as const;
export type Stage = (typeof STAGES)[number];
export const stageValidator = v.union(
  v.literal('tracked'), v.literal('review'), v.literal('on_hold'), v.literal('payable'),
  v.literal('paid'), v.literal('void'), v.literal('tracked_only'),
);

export const payeeValidator = v.union(
  v.object({ kind: v.literal('partner'), affiliateId: v.id('marketingAffiliates') }),
  v.object({ kind: v.literal('guest'), customerId: v.id('customers') }),
);
export type Payee = Infer<typeof payeeValidator>;

export function samePayee(a: Payee | null, b: Payee | null) {
  if (!a || !b) return a === b;
  return a.kind === 'partner' ? b.kind === 'partner' && a.affiliateId === b.affiliateId : b.kind === 'guest' && a.customerId === b.customerId;
}

export const partValidator = v.object({ category: categoryValidator, net: v.number(), rate: rateValidator, amount: v.number() });
export type Part = Infer<typeof partValidator>;

/* ---------- Categories and basis ---------- */

const LINE_CATEGORY: Record<string, Category> = {
  booking: 'stays', room: 'stays', stay_addon: 'stays',
  service: 'spa', appointment: 'spa',
  product: 'dining', extra: 'dining',
};

/** A sale line's category; packages, vouchers and anything else earn nothing. */
export const lineCategory = (kind: string): Category | null => LINE_CATEGORY[kind] ?? null;

/**
 * Splits `total` satang into whole parts by `weights` (satang). Each part is rounded down and the
 * remainder goes to the part with the largest weight (the first on a tie), so the parts always sum to
 * `total`. With no weight at all every part is 0.
 */
export function splitByWeight(total: number, weights: readonly number[]): number[] {
  const clean = weights.map(weight => Math.max(Math.round(weight), 0));
  const sum = clean.reduce((a, b) => a + b, 0);
  const amount = Math.max(total, 0);
  if (sum <= 0) return clean.map(() => 0);
  const parts = clean.map(weight => Number((BigInt(amount) * BigInt(weight)) / BigInt(sum)));
  const largest = clean.indexOf(Math.max(...clean));
  parts[largest] = parts[largest]! + amount - parts.reduce((a, b) => a + b, 0);
  return parts;
}

/** One sale line as the split reads it. */
export type ShareLine = {
  kind: string;
  /** The line's net after discounts. */
  net: number;
  /** Money refunded on this line (order and visit refund records). */
  refunded?: number;
  /** The part of `net` that carries the 7% VAT (VAT included): 0 on a VAT-exempt line. Absent = all of it. */
  taxable?: number;
};

/** A category's part of the collected money, and how much of it carries VAT. */
export type Share = { category: Category; net: number; taxable: number };

const BUCKETS = ['stays', 'spa', 'dining', null] as const;

/**
 * Splits the money a sale collected (`collected`, net of refunds) into categories by what each line
 * still holds: its net less its own refunds. Lines without a category keep their share out of every
 * category. Parts are whole satang that add up to `collected` (splitByWeight). A category is listed
 * whenever the sale has a line in it, even while nothing is collected yet. `taxable` is the part of the
 * whole sale's money that carries VAT, from each line's own VAT (VAT-exempt lines carry none).
 */
export function splitSale(lines: readonly ShareLine[], collected: number): { shares: Share[]; taxable: number } {
  const weight = BUCKETS.map(() => 0);
  const taxableWeight = BUCKETS.map(() => 0);
  const present = new Set<Category>();
  for (const line of lines) {
    const category = lineCategory(line.kind);
    const index = BUCKETS.indexOf(category);
    const net = Math.max(line.net, 0);
    const remaining = Math.max(net - Math.max(line.refunded ?? 0, 0), 0);
    const taxable = Math.min(Math.max(line.taxable ?? net, 0), net);
    weight[index] = weight[index]! + remaining;
    taxableWeight[index] = taxableWeight[index]! + (net > 0 ? roundRatio(BigInt(remaining) * BigInt(taxable), net) : 0);
    if (category) present.add(category);
  }
  const parts = splitByWeight(collected, weight);
  const taxableOf = (index: number) => (weight[index]! > 0 ? roundRatio(BigInt(parts[index]!) * BigInt(taxableWeight[index]!), weight[index]!) : 0);
  const anyWeight = weight.some(value => value > 0);
  return {
    shares: BUCKETS.flatMap((category, index) => (category && present.has(category) ? [{ category, net: parts[index]!, taxable: taxableOf(index) }] : [])),
    taxable: anyWeight ? BUCKETS.reduce((total, _, index) => total + taxableOf(index), 0) : Math.max(collected, 0),
  };
}

export const categoryShares = (lines: readonly ShareLine[], collected: number) => splitSale(lines, collected).shares;

/**
 * `net` = collected less the 7% VAT included in its `taxable` part (VAT-exempt money keeps its full
 * value; the app has no service charge); `gross` = collected.
 */
export function basisAmount(net: number, basis: ProgrammeSettings['partners']['basis'], taxable = net): number {
  const amount = Math.max(net, 0);
  return basis === 'net' ? amount - includedVat(Math.min(Math.max(taxable, 0), amount)) : amount;
}

/* ---------- Expected commission or reward ---------- */

export type ExpectedInput = {
  payee: Payee | null;
  /** The partner's programme type id, frozen on the sale's candidate. */
  partnerType?: string;
  /** The sale's categories and their share of the collected money (splitSale). */
  shares: readonly { category: Category; net: number; taxable?: number }[];
  /** All collected money on the sale (eligible net). */
  net: number;
  /** The part of `net` that carries VAT (splitSale); absent = all of it. */
  taxable?: number;
};

/**
 * What the payee should earn on this sale with the frozen settings. `hasTerms` is false when a partner
 * has no commission on any of the sale's categories (or a guest reward is ฿0): the sale is tracked only.
 * Partners: per part, a percent rate × its basis; nothing below `minBooking`.
 *
 * A fixed rate is paid once per sale (“per completed booking or visit”), not once per category: when
 * several categories of one sale have a fixed rate, only the highest fixed amount is paid, on its own
 * part, and the other fixed parts show ฿0 (a fixed part with no money left pays nothing). Percent parts
 * are added per category as usual.
 */
export function expectedFor(credit: ExpectedInput, settings: ProgrammeSettings): { parts: Part[]; expected: number; hasTerms: boolean } {
  if (!credit.payee) return { parts: [], expected: 0, hasTerms: false };
  const basis = settings.partners.basis;
  if (credit.payee.kind === 'guest') {
    const reward = settings.invites.reward;
    const expected = rewardFor(settings, basisAmount(credit.net, basis, credit.taxable ?? credit.net));
    return { parts: [], expected, hasTerms: reward.kind === 'percent' || reward.amount > 0 };
  }
  const partner = { affiliateId: credit.payee.affiliateId, partnerType: credit.partnerType };
  const below = credit.net < settings.partners.minBooking;
  const rated = credit.shares.map(share => {
    const rate = rateFor(settings, partner, share.category);
    return { share, rate, amount: below ? 0 : commissionFor(rate, basisAmount(share.net, basis, share.taxable ?? share.net)) };
  });
  const fixedPaid = rated.reduce<number>((best, item, index) =>
    item.rate.kind === 'fixed' && item.amount > 0 && (best < 0 || item.amount > rated[best]!.amount) ? index : best, -1);
  const parts = rated.map((item, index) => ({
    category: item.share.category,
    net: item.share.net,
    rate: item.rate,
    amount: item.rate.kind === 'fixed' && index !== fixedPaid ? 0 : item.amount,
  }));
  return {
    parts,
    expected: parts.reduce((total, part) => total + part.amount, 0),
    hasTerms: parts.some(part => part.rate.kind !== 'off'),
  };
}

/* ---------- Stages ---------- */

/** Where a new credit starts. */
export function initialStage(input: {
  hasPayee: boolean; hasTerms: boolean; flagged: boolean; overLimit: boolean; conflict: boolean;
  conflicts: ProgrammeSettings['attribution']['conflicts'];
}): Stage {
  if (!input.hasPayee || !input.hasTerms) return 'tracked_only';
  if (input.flagged || input.overLimit || (input.conflict && input.conflicts === 'review')) return 'review';
  return 'tracked';
}

export type StageEvent =
  | { kind: 'approved'; completed: boolean }
  | { kind: 'rejected' }
  | { kind: 'completed' }
  | { kind: 'released'; amount: number }
  | { kind: 'paid' }
  /** The sale was cancelled or fully refunded. */
  | { kind: 'sale_closed' }
  /** Money moved between sales (a paid row was unlinked), or a commission went over the approval limit: review again. */
  | { kind: 'reopened' };

/** Referral credit lifecycle. Events that don't apply leave the stage as it is. */
export function nextStage(stage: Stage, event: StageEvent): Stage {
  switch (event.kind) {
    case 'approved':
      return stage === 'review' ? (event.completed ? 'on_hold' : 'tracked') : stage;
    case 'rejected':
      return stage === 'review' || stage === 'tracked_only' || stage === 'tracked' || stage === 'on_hold' ? 'void' : stage;
    case 'completed':
      return stage === 'tracked' ? 'on_hold' : stage;
    case 'released':
      return stage === 'on_hold' ? (event.amount > 0 ? 'payable' : 'void') : stage;
    case 'paid':
      return stage === 'payable' ? 'paid' : stage;
    case 'sale_closed':
      return stage === 'tracked' || stage === 'review' || stage === 'on_hold' || stage === 'tracked_only' ? 'void' : stage;
    // Money already earned stays in the ledger; approving again goes back through on hold and payable,
    // which earns the difference, and rejecting reverses it.
    case 'reopened':
      return stage === 'tracked_only' ? stage : 'review';
  }
}

/** Money that earns from now on: payable and paid credits only change through ledger lines. */
export const beforePayable = (stage: Stage) => stage !== 'payable' && stage !== 'paid';

/** When on-hold money becomes payable: completion + the partner hold or the guest release days. */
export function releaseAtFor(completedAt: number, payee: Payee['kind'], settings: ProgrammeSettings) {
  return completedAt + (payee === 'partner' ? settings.payouts.holdDays : settings.invites.releaseDays) * DAY_MS;
}

/* ---------- Who claims a sale ---------- */

export type Claim =
  | { kind: 'partner'; origin: 'link' | 'coupon'; affiliateId: string; eligible: boolean }
  | { kind: 'invite'; via: 'typed' | 'link'; eligible: boolean };

/** A partner's coupon and an invite typed at checkout or the desk are codes; links are partner or invite. */
export function claimantClass(claim: Claim): Claimant {
  if (claim.kind === 'partner') return claim.origin === 'coupon' ? 'code' : 'partner';
  return claim.via === 'typed' ? 'code' : 'invite';
}

/** One reward per sale: the eligible claim whose class comes first in `order` (input order breaks ties). */
export function pickWinner<T extends Claim>(claims: readonly T[], order: readonly Claimant[]): T | null {
  const rank = (claim: T) => {
    const index = order.indexOf(claimantClass(claim));
    return index < 0 ? order.length : index;
  };
  return claims.filter(claim => claim.eligible).reduce<T | null>((best, claim) => (best === null || rank(claim) < rank(best) ? claim : best), null);
}

/** Distinct eligible claimants: each partner once, the inviting guest once. */
export function claimantCount(claims: readonly Claim[]) {
  return new Set(claims.filter(claim => claim.eligible).map(claim => (claim.kind === 'partner' ? `partner:${claim.affiliateId}` : 'invite'))).size;
}

/* ---------- Guest rewards ---------- */

/** The resort calendar year containing `now`, as [start, end) instants. */
export function resortYear(now: number) {
  const year = Number(resortTodayIso(now).slice(0, 4));
  return { from: resortMidnight(`${year}-01-01`), to: resortMidnight(`${year + 1}-01-01`) };
}

export type GuestEarn = { amount: number; note?: 'cap_reached'; milestone?: { friends: number; bonus: number } };

/**
 * A new guest reward: the reward unless the inviter already has `capPerYear` rewards this resort year
 * (then ฿0, note `cap_reached`), and a milestone bonus when this reward makes the inviter's rewarded-friend
 * count reach a milestone. Both counts include only friends whose reward still stands (lines above ฿0).
 */
export function guestEarn(input: { expected: number; rewardedThisYear: number; rewardedEver: number }, settings: ProgrammeSettings): GuestEarn {
  if (input.expected <= 0) return { amount: 0 };
  if (input.rewardedThisYear >= settings.invites.capPerYear) return { amount: 0, note: 'cap_reached' };
  const milestone = settings.invites.milestones.find(m => m.friends === input.rewardedEver + 1);
  return { amount: input.expected, ...(milestone ? { milestone: { friends: milestone.friends, bonus: milestone.bonus } } : {}) };
}
