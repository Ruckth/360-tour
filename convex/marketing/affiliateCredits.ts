import type { Infer } from 'convex/values';
import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import { flags as featureFlags } from '../lib/env';
import { readBudget, ReadBudgetExceeded } from '../lib/readBudget';
import { affiliateInvite, affiliateSnapshot } from '../shared/affiliateTypes';
import { DAY_MS, resortTodayIso } from '../shared/time';
import { MAX_ORDER_REFUNDS, bookingBalance, lineNet, lineVatBase, roundMoney } from '../shared/orderMath';
import { excludesAffiliateCredit, projectTender } from '../shared/tenderProjection';
import { isCouponEligibleLine } from '../shared/posCoupons';
import { ATTRIBUTION_WINDOW_MS, MAX_SESSIONS_READ, isVisitorKey, type MarketingCapture } from '../shared/marketingAttribution';
import { refuse } from '../shared/refuse';
import { sha256 } from '../shared/displayTokens';
import { canonicalPhone } from '../shared/phone';
import { PROGRAMME_DEFAULTS, sameValue, type ProgrammeSettings } from '../shared/referralProgram';
import {
  beforePayable, claimantCount, expectedFor, initialStage, nextStage, pickWinner, splitSale, type Payee, type ShareLine, type Stage,
} from '../shared/referralLedger';
import { programmeAt, programmeVersion, type ProgrammeInForce } from './private/programme';
import { settleTo } from './private/ledgerLines';

export type AffiliateSnapshot = Infer<typeof affiliateSnapshot>;
export type AffiliateInvite = Infer<typeof affiliateInvite>;

const LIMIT = 500;

type CreditCtx = QueryCtx | MutationCtx;

async function creditSource<T extends 'bookings' | 'orders'>(ctx: CreditCtx, id: Id<T>) {
  const budget = readBudget(ctx);
  if (!budget.range()) throw new ReadBudgetExceeded();
  const row = await ctx.db.get(id);
  if (row && !budget.document(row)) throw new ReadBudgetExceeded();
  return row;
}

async function creditRows<T>(ctx: CreditCtx, query: AsyncIterable<T>, limit: number): Promise<T[]> {
  const budget = readBudget(ctx);
  if (!budget.range()) throw new ReadBudgetExceeded();
  const rows: T[] = [];
  for await (const row of query) {
    if (!budget.document(row)) throw new ReadBudgetExceeded();
    if (rows.length === limit) refuse("refused", "Sale history exceeds the credit review limit");
    rows.push(row);
  }
  return rows;
}

/** Frozen once, on booking creation / order settlement. Never reconstruct historical candidates. */
export async function captureAffiliateSnapshot(
  ctx: QueryCtx | MutationCtx,
  input: {
    linkId?: Id<"marketingLinks">;
    marketing?: MarketingCapture;
    couponId?: Id<"coupons">;
    propertySlug?: string;
    guestEmail?: string;
    staff: boolean;
    /** Guest phone, used for the same-phone self-referral check while the programme is enabled. */
    guestPhone?: string;
    /** Guest invite on the sale (only recorded while the programme is enabled). */
    invite?: AffiliateInvite;
  },
): Promise<AffiliateSnapshot> {
  const candidates: AffiliateSnapshot["candidates"] = [];
  const today = resortTodayIso();
  // With the programme on, the sale freezes the version in force and reads its click window.
  const programme = featureFlags.affiliateProgramme() ? await programmeAt(ctx, Date.now()) : null;
  const windowMs = programme ? programme.settings.attribution.clickDays * DAY_MS : ATTRIBUTION_WINDOW_MS;
  const coupon = input.couponId ? await ctx.db.get(input.couponId) : null;
  const eligibleReason = (partner: Doc<"marketingAffiliates">) => {
    if (partner.status !== "active") return "partner_inactive";
    if (
      (partner.startsOn && today < partner.startsOn) ||
      (partner.endsOn && today > partner.endsOn)
    )
      return "outside_dates";
    if (
      partner.propertySlugs?.length &&
      (!input.propertySlug ||
        !partner.propertySlugs.includes(input.propertySlug))
    )
      return "outside_scope";
    return undefined;
  };
  // Acquisition reporting and affiliate credit are separate: a later ordinary link does not erase
  // the latest eligible partner touch. Reads use the same 30-day window and 200-session bound.
  const linkIds = input.linkId ? [input.linkId] : [];
  const recordedLinkIds = new Set<Id<"marketingLinks">>();
  if (isVisitorKey(input.marketing?.visitorKey)) {
    const now = Date.now();
    const sessions = await ctx.db
      .query("marketingSessions")
      .withIndex("by_visitorKey_and_startedAt", (q) =>
        q
          .eq("visitorKey", input.marketing!.visitorKey!)
          .gte("startedAt", now - windowMs)
          .lte("startedAt", now),
      )
      .order("desc")
      .take(MAX_SESSIONS_READ);
    for (const session of sessions) {
      if (!session.linkId) continue;
      recordedLinkIds.add(session.linkId);
      if (!linkIds.includes(session.linkId)) linkIds.push(session.linkId);
    }
  }
  let latestIneligible: AffiliateSnapshot["candidates"][number] | undefined;
  for (const linkId of linkIds) {
    const link = await ctx.db.get(linkId);
    const partner = link?.affiliateId
      ? await ctx.db.get(link.affiliateId)
      : null;
    if (!link || !partner) continue;
    const reason =
      eligibleReason(partner) ??
      (link.status !== "active" ? "link_inactive" : undefined);
    const candidate = {
      affiliateId: partner._id,
      name: partner.name,
      slug: partner.slug,
      origin: "link" as const,
      eligible: !reason,
      ...(reason ? { reason } : {}),
      ...(partner.contactEmail ? { contactEmail: partner.contactEmail } : {}),
      ...(programme && partner.partnerType ? { partnerType: partner.partnerType } : {}),
      linkId: link._id,
      // Anonymous raw opens cannot be tied to this guest. A matching server session can.
      evidence: recordedLinkIds.has(link._id) ? "recorded_session" as const : "claimed_slug" as const,
    };
    if (!reason) {
      candidates.push(candidate);
      break;
    }
    latestIneligible ??= candidate;
  }
  if (!candidates.length && latestIneligible) candidates.push(latestIneligible);
  if (coupon?.affiliateId) {
    const partner = await ctx.db.get(coupon.affiliateId);
    if (partner) {
      const reason =
        eligibleReason(partner) ??
        (coupon.status !== "active" ? "coupon_inactive" : undefined);
      candidates.push({
        affiliateId: partner._id,
        name: partner.name,
        slug: partner.slug,
        origin: "coupon",
        eligible: !reason,
        ...(reason ? { reason } : {}),
        ...(partner.contactEmail ? { contactEmail: partner.contactEmail } : {}),
        ...(programme && partner.partnerType ? { partnerType: partner.partnerType } : {}),
        couponId: coupon._id,
      });
    }
  }
  if (programme) return programmeSnapshot(ctx, input, candidates, programme);
  const chosen =
    candidates.find((c) => c.origin === "link" && c.eligible) ??
    candidates.find((c) => c.origin === "coupon" && c.eligible);
  const flags: string[] = [];
  if (new Set(candidates.map((c) => c.affiliateId)).size > 1)
    flags.push("affiliate_conflict");
  const email = input.guestEmail?.trim().toLowerCase();
  if (email && candidates.some((c) => c.contactEmail === email))
    flags.push("self_referral");
  if (input.staff)
    flags.push("staff_order");
  const linkCandidate = candidates.find(c => c.origin === "link");
  // Flags are review warnings; a recorded visit is the normal case and stays on the candidate only.
  if (linkCandidate?.evidence === "claimed_slug") flags.push("referral_claimed_slug");
  return {
    capturedAt: Date.now(),
    candidates,
    ...(chosen ? { affiliateId: chosen.affiliateId } : {}),
    flags,
  };
}

/**
 * The snapshot with the programme on. One claimant per sale by the frozen claim order
 * (a partner's coupon or a typed invite is a code); conflicts, self-referral by email or phone, staff
 * sales, slug-only link claims and busy devices are review flags.
 */
async function programmeSnapshot(
  ctx: QueryCtx | MutationCtx,
  input: Parameters<typeof captureAffiliateSnapshot>[1],
  candidates: AffiliateSnapshot["candidates"],
  programme: ProgrammeInForce,
): Promise<AffiliateSnapshot> {
  const settings = programme.settings;
  const now = Date.now();
  const claims = [
    ...candidates.map(c => ({ kind: "partner" as const, origin: c.origin, affiliateId: c.affiliateId, eligible: c.eligible })),
    ...(input.invite ? [{ kind: "invite" as const, via: input.invite.via, eligible: input.invite.eligible }] : []),
  ];
  const winner = pickWinner(claims, settings.attribution.order);
  const reviewFlags: string[] = [];
  if (claimantCount(claims) > 1) reviewFlags.push("affiliate_conflict");
  if (await selfReferral(ctx, input, candidates, settings)) reviewFlags.push("self_referral");
  if (input.staff) reviewFlags.push("staff_order");
  if (candidates.find(c => c.origin === "link")?.evidence === "claimed_slug") reviewFlags.push("referral_claimed_slug");
  const visitorKey = input.marketing?.visitorKey;
  const deviceKey = isVisitorKey(visitorKey) ? await sha256(visitorKey!) : undefined;
  if (deviceKey && await busyDevice(ctx, deviceKey, settings, now)) reviewFlags.push("device_limit");
  return {
    capturedAt: now,
    candidates,
    ...(winner?.kind === "partner" ? { affiliateId: winner.affiliateId } : {}),
    flags: reviewFlags,
    programVersion: programme.version,
    ...(deviceKey ? { deviceKey } : {}),
    ...(input.invite ? { invite: input.invite } : {}),
  };
}

/** The guest is a claiming partner or the inviting guest: same email or the same phone (settings decide which). */
async function selfReferral(
  ctx: QueryCtx | MutationCtx,
  input: Parameters<typeof captureAffiliateSnapshot>[1],
  candidates: AffiliateSnapshot["candidates"],
  settings: ProgrammeSettings,
) {
  const checks = settings.attribution.selfChecks;
  const email = input.guestEmail?.trim().toLowerCase();
  const phone = canonicalPhone(input.guestPhone);
  const inviter = input.invite ? await ctx.db.get(input.invite.customerId) : null;
  if (checks.email && email) {
    if (candidates.some(c => c.contactEmail === email)) return true;
    if (inviter && (inviter.emailNormalized ?? inviter.email?.trim().toLowerCase()) === email) return true;
  }
  if (checks.phone && phone) {
    for (const candidate of candidates) {
      const partner = await ctx.db.get(candidate.affiliateId);
      if (partner?.contactPhone && canonicalPhone(partner.contactPhone) === phone) return true;
    }
    if (inviter?.phone && canonicalPhone(inviter.phone) === phone) return true;
  }
  return false;
}

/** At least `deviceLimit` referred sales from this device in the last 7 days. */
async function busyDevice(ctx: QueryCtx | MutationCtx, deviceKey: string, settings: ProgrammeSettings, now: number) {
  const limit = settings.attribution.deviceLimit;
  const recent = await ctx.db.query("affiliateCredits")
    .withIndex("by_deviceKey_and_createdAt", q => q.eq("deviceKey", deviceKey).gte("createdAt", now - 7 * DAY_MS))
    .take(limit);
  return recent.length >= limit;
}

function bookingCreditMoney(row: Doc<'bookings'> | null) {
  if (!row) return { eligible: false, net: 0 };
  const money = bookingBalance(row);
  return {
    eligible:
      row.currency === "THB" &&
      row.status !== "cancelled" &&
      row.paymentStatus === "paid" &&
      money.paid > 0,
    net: row.currency === "THB" ? Math.max(money.paid, 0) : 0,
  };
}

async function orderCreditMoney(ctx: CreditCtx, row: Doc<'orders'> | null) {
  if (
    !row ||
    row.currency !== "THB" ||
    row.paidAt === undefined ||
    row.voidUnreceived
  )
    return { eligible: false, net: 0 };
  const [tenders, stays, refunds, posRefunds, lines] = await Promise.all([
    creditRows(ctx, ctx.db.query("orderPayments").withIndex("by_orderId", q => q.eq("orderId", row._id)), LIMIT),
    creditRows(ctx, ctx.db.query("bookingPayments").withIndex("by_orderId", q => q.eq("orderId", row._id)), LIMIT),
    creditRows(ctx, ctx.db.query("appointmentRefunds").withIndex("by_orderId", q => q.eq("orderId", row._id)), LIMIT),
    creditRows(ctx, ctx.db.query("orderRefunds").withIndex("by_orderId", q => q.eq("orderId", row._id)), MAX_ORDER_REFUNDS),
    row.vatVersion === 2
      ? creditRows(ctx, ctx.db.query("orderLines").withIndex("by_orderId", q => q.eq("orderId", row._id)), 100)
      : [],
  ]);
  const saleDate = row.paymentEffectiveAt ?? row.paidAt;
  const excluded = lines.filter(line => excludesAffiliateCredit(line));
  const excludedIds = new Set(excluded.map(line => line._id));
  const excludedExternal = excluded.reduce((total, line) => {
    const external = line.saleSnapshot?.tenderCells.find(cell => cell.kind === 'external');
    return total + (external?.amount ?? (line.saleSnapshot ? 0 : lineNet(line)));
  }, 0);
  // Excluded POS rows' external mirrors supply their share of the payout rollup.
  const excludedPayouts = posRefunds.reduce((total, refund) =>
    refund.returnId && refund.method !== 'voucher' && excludedIds.has(refund.lineId)
      ? total + refund.amount
      : total, 0);
  const projection = projectTender({
    payments: (row.amendedTenders ?? tenders).map(p => ({ ...p, date: saleDate })),
    stayPayments: stays.filter(p => p.status === 'recorded' && p.origin === 'pos').map(p => ({ ...p, date: saleDate })),
    refunds: [
      ...refunds.map(refund => ({ ...refund, date: refund.effectiveAt })),
      ...posRefunds.filter(refund => !excludedIds.has(refund.lineId)).map(refund => ({ ...refund, date: refund.businessDate })),
    ],
    recordedPayoutTotal: Math.max((row.returnedTotal ?? 0) - excludedPayouts, 0),
  });
  const gross = roundMoney(projection.collected - excludedExternal);
  const { refunded } = projection;
  const net = Math.max(roundMoney(gross - refunded), 0);
  // Zero-cash coupon service orders remain reporting activity; full refunds do not.
  const voucherApplied = tenders.some(tender => tender.method === 'voucher') ||
    lines.some(line => line.saleSnapshot?.goodwillDiscounts.some(discount => discount.amount > 0));
  const couponDiscount = row.vatVersion === 2
    ? lines.reduce((total, line) => total + (isCouponEligibleLine(line) ? line.couponDiscount ?? 0 : 0), 0)
    : row.promotion?.discount ?? 0;
  const eligible =
    row.status === "paid" &&
    (net > 0 ||
      (gross === 0 && refunded === 0 && !voucherApplied && couponDiscount > 0));
  return { eligible, net };
}

export async function creditMoney(
  ctx: CreditCtx,
  credit: Pick<Doc<"affiliateCredits">, "bookingId" | "orderId">,
) {
  if (credit.bookingId) return bookingCreditMoney(await creditSource(ctx, credit.bookingId));
  return orderCreditMoney(ctx, credit.orderId ? await creditSource(ctx, credit.orderId) : null);
}

/** The history reason when a paid order row moved money between this sale and another (Review reads it). */
export const UNLINKED_REVIEW = "A paid order row was unlinked, moving money between this sale and another; review again before approving.";

export async function appendCreditChange(
  ctx: MutationCtx,
  row: Doc<"affiliateCredits">,
  actor: string,
  kind: string,
  reason?: string,
) {
  await ctx.db.insert("affiliateCreditChanges", {
    creditId: row._id,
    revision: row.revision,
    actor,
    kind,
    state: row.state,
    eligibleNet: row.eligibleNet,
    approvedNet: row.approvedNet,
    ...(row.affiliateId ? { affiliateId: row.affiliateId } : {}),
    ...(reason ? { reason } : {}),
    recordedAt: Date.now(),
  });
}

export async function syncAffiliateCredit(
  ctx: MutationCtx,
  source: { bookingId: Id<"bookings"> } | { orderId: Id<"orders"> },
  actor = "system:affiliate",
  ineligibilityReason?: "payment_unlinked",
) {
  const booking = "bookingId" in source ? await ctx.db.get(source.bookingId) : null;
  const order = "orderId" in source ? await ctx.db.get(source.orderId) : null;
  const sale = booking ?? order;
  const snapshot = sale?.affiliateSnapshot;
  if (!snapshot) return null;
  // Only sales captured with the programme on (a frozen version) enter its lifecycle.
  const programmeOn = featureFlags.affiliateProgramme() && snapshot.programVersion !== undefined;
  if (!snapshot.candidates.length && !(programmeOn && snapshot.invite)) return null;
  const sourceKey = "bookingId" in source ? `booking:${source.bookingId}` : `order:${source.orderId}`;
  const old = await ctx.db
    .query("affiliateCredits")
    .withIndex("by_sourceKey", (q) => q.eq("sourceKey", sourceKey))
    .unique();
  const money = booking ? bookingCreditMoney(booking) : await orderCreditMoney(ctx, order);
  if (!old) {
    if (order?.vatVersion === 2 && !money.eligible && money.net === 0) return null;
    if (programmeOn) return createProgrammeCredit(ctx, { sourceKey, source, snapshot, booking, order, money, actor });
    const id = await ctx.db.insert("affiliateCredits", {
      sourceKey,
      ...source,
      snapshot,
      ...(snapshot.affiliateId ? { affiliateId: snapshot.affiliateId } : {}),
      state: "pending",
      eligibleNet: money.net,
      approvedNet: 0,
      eligible: money.eligible,
      revision: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    await appendCreditChange(ctx, (await ctx.db.get(id))!, actor, "created");
    return id;
  }
  // Unlinks move existing cash; affected credits return to review.
  // Refunds and cancellations still reverse; retries and reassignment never reopen decisions.
  const unlinked =
    ineligibilityReason === "payment_unlinked" &&
    !!sale &&
    (!booking ||
      ("paymentStatus" in sale &&
        sale.status !== "cancelled" &&
        sale.paymentStatus !== "refunded"));
  if (programmeOn && old.stage !== undefined)
    return updateProgrammeCredit(ctx, old, { booking, order, money, dead: saleClosed(booking, order, money), unlinked, actor });
  let state = old.state;
  if (old.state === "approved" && !money.eligible)
    state = unlinked ? "pending" : "reversed";
  else if (old.state === "reversed" && unlinked && money.eligible && money.net > 0)
    state = "pending";
  const approvedNet = state === "approved" ? money.net : 0;
  if (
    old.eligibleNet === money.net &&
    old.eligible === money.eligible &&
    old.state === state &&
    old.approvedNet === approvedNet
  )
    return old._id;
  const reopened = state === "pending" && old.state !== "pending";
  await ctx.db.patch(old._id, {
    state,
    // A reopened credit carries no decision; its history keeps the earlier one.
    ...(reopened ? { reason: undefined } : {}),
    eligible: money.eligible,
    eligibleNet: money.net,
    approvedNet,
    revision: old.revision + 1,
    updatedAt: Date.now(),
  });
  await appendCreditChange(
    ctx,
    (await ctx.db.get(old._id))!,
    actor,
    reopened ? "review_required" : state !== old.state ? "reversed" : "amount_changed",
    reopened
      ? UNLINKED_REVIEW
      : undefined,
  );
  return old._id;
}

/** The sale can carry a referral credit: a partner candidate, or (programme on) a guest invite. */
export function snapshotRefers(snapshot: AffiliateSnapshot | undefined) {
  return !!snapshot && (snapshot.candidates.length > 0 || (featureFlags.affiliateProgramme() && !!snapshot.invite));
}

/**
 * A Return items payout on a POS order (v27 Returns: "updates partner credit at once"): lowers the
 * order's credit by the external money this payout returned from credit-earning rows, without
 * reading the order's payment or refund history. One indexed credit read and at most two writes.
 * Gives the same credit as a full syncAffiliateCredit: after any payout the zero-cash coupon case no
 * longer applies, so the credit is eligible exactly while money is left on it. A payout never
 * creates a credit; with none, there is nothing to lower. A programme credit also re-splits its
 * categories (by line refunds) and may append a reversal line.
 */
export async function applyAffiliatePayout(
  ctx: MutationCtx,
  order: Pick<Doc<"orders">, "_id" | "status" | "affiliateSnapshot">,
  creditedPayout: number,
  actor: string,
) {
  if (!snapshotRefers(order.affiliateSnapshot) || creditedPayout <= 0) return null;
  const budget = readBudget(ctx);
  if (!budget.range()) throw new ReadBudgetExceeded();
  const old = await ctx.db
    .query("affiliateCredits")
    .withIndex("by_sourceKey", (q) => q.eq("sourceKey", `order:${order._id}`))
    .unique();
  if (!old) return null;
  if (!budget.document(old)) throw new ReadBudgetExceeded();
  const net = Math.max(roundMoney(old.eligibleNet - creditedPayout), 0);
  const eligible = order.status === "paid" && net > 0;
  if (featureFlags.affiliateProgramme() && old.stage !== undefined && old.programVersion !== undefined) {
    const full = await ctx.db.get(order._id);
    return updateProgrammeCredit(ctx, old, { booking: null, order: full, money: { eligible, net }, dead: !eligible, unlinked: false, actor });
  }
  const state = old.state === "approved" && !eligible ? "reversed" : old.state;
  const approvedNet = state === "approved" ? net : 0;
  if (old.eligibleNet === net && old.eligible === eligible && old.state === state && old.approvedNet === approvedNet) return old._id;
  const next = { ...old, state, eligible, eligibleNet: net, approvedNet, revision: old.revision + 1, updatedAt: Date.now() };
  await ctx.db.patch(old._id, { state, eligible, eligibleNet: net, approvedNet, revision: next.revision, updatedAt: next.updatedAt });
  await appendCreditChange(ctx, next, actor, state !== old.state ? "reversed" : "amount_changed");
  return old._id;
}

/* ---------- Programme lifecycle on a credit ---------- */

type SaleRows = { booking: Doc<"bookings"> | null; order: Doc<"orders"> | null };
type Money = { eligible: boolean; net: number };

/** Who the frozen snapshot pays: the winning partner, else an eligible inviting guest. */
export function snapshotPayee(snapshot: AffiliateSnapshot): Payee | null {
  if (snapshot.affiliateId) return { kind: "partner", affiliateId: snapshot.affiliateId };
  if (snapshot.invite?.eligible) return { kind: "guest", customerId: snapshot.invite.customerId };
  return null;
}

/** The settings a credit froze (version 0 or a missing row: the defaults). */
export async function frozenSettings(ctx: CreditCtx, credit: Pick<Doc<"affiliateCredits">, "programVersion">) {
  return (await programmeVersion(ctx, credit.programVersion ?? 0)) ?? PROGRAMME_DEFAULTS;
}

/** The sale was cancelled, fully refunded, voided or deleted (not merely unpaid yet). */
function saleClosed(booking: Doc<"bookings"> | null, order: Doc<"orders"> | null, money: Money) {
  if (booking) {
    const balance = bookingBalance(booking);
    return booking.status === "cancelled" || booking.paymentStatus === "refunded" || (balance.gross > 0 && balance.paid <= 0);
  }
  return order ? !money.eligible : true;
}

/**
 * An order's credit-earning lines as the category split reads them: each line's net, what was refunded
 * on it (order refund records by line, visit refund records by its appointment) and its own VAT (the base
 * frozen at payment, else orderMath's; 0 on a VAT-exempt line).
 */
async function orderShareLines(ctx: CreditCtx, order: Doc<"orders">): Promise<ShareLine[]> {
  const [lines, refunds, visitRefunds] = await Promise.all([
    creditRows(ctx, ctx.db.query("orderLines").withIndex("by_orderId", q => q.eq("orderId", order._id)), LIMIT),
    creditRows(ctx, ctx.db.query("orderRefunds").withIndex("by_orderId", q => q.eq("orderId", order._id)), MAX_ORDER_REFUNDS),
    creditRows(ctx, ctx.db.query("appointmentRefunds").withIndex("by_orderId", q => q.eq("orderId", order._id)), LIMIT),
  ]);
  const refunded = new Map<string, number>();
  const add = (key: string, amount: number) => refunded.set(key, (refunded.get(key) ?? 0) + amount);
  for (const refund of refunds) add(refund.lineId, refund.amount);
  for (const refund of visitRefunds) add(refund.appointmentId, refund.amount);
  // Stay balances paid at the till earn on the stay's own credit, as the order's money excludes them.
  return lines.filter(line => !excludesAffiliateCredit(line) && line.kind !== "booking").map(line => ({
    kind: line.kind,
    net: lineNet(line),
    refunded: (refunded.get(line._id) ?? 0) + (line.appointmentId ? refunded.get(line.appointmentId) ?? 0 : 0),
    taxable: line.saleSnapshot ? line.saleSnapshot.vatBase : lineVatBase(line),
  }));
}

/**
 * Expected commission or reward on the sale's collected money with the frozen settings. A partner earns
 * at the type frozen on their candidate when the sale was made: changing a partner's type later never
 * changes the commission on earlier sales.
 */
export async function creditTerms(ctx: CreditCtx, sale: SaleRows, settings: ProgrammeSettings, payee: Payee | null, net: number) {
  const snapshot = (sale.booking ?? sale.order)?.affiliateSnapshot;
  const partnerType = payee?.kind === "partner"
    ? snapshot?.candidates.find(candidate => candidate.affiliateId === payee.affiliateId)?.partnerType
    : undefined;
  // A stay is one taxable booking; an order is split by its lines.
  const split = sale.booking
    ? splitSale([{ kind: "booking", net: 1 }], net)
    : sale.order ? splitSale(await orderShareLines(ctx, sale.order), net) : { shares: [], taxable: net };
  return expectedFor({ payee, partnerType, shares: split.shares, net, taxable: split.taxable }, settings);
}

async function createProgrammeCredit(ctx: MutationCtx, args: SaleRows & {
  sourceKey: string; source: { bookingId: Id<"bookings"> } | { orderId: Id<"orders"> };
  snapshot: AffiliateSnapshot; money: Money; actor: string;
}) {
  const { snapshot, money } = args;
  const settings = await frozenSettings(ctx, snapshot);
  const payee = snapshotPayee(snapshot);
  const terms = await creditTerms(ctx, args, settings, payee, money.net);
  const conflict = snapshot.flags.includes("affiliate_conflict");
  const stage = initialStage({
    hasPayee: payee !== null, hasTerms: terms.hasTerms, conflict, conflicts: settings.attribution.conflicts,
    flagged: snapshot.flags.some(flag => flag !== "affiliate_conflict"),
    overLimit: terms.expected > settings.attribution.approveAbove,
  });
  const now = Date.now();
  const id = await ctx.db.insert("affiliateCredits", {
    sourceKey: args.sourceKey,
    ...args.source,
    snapshot,
    ...(snapshot.affiliateId ? { affiliateId: snapshot.affiliateId } : {}),
    state: "pending",
    eligibleNet: money.net,
    approvedNet: 0,
    eligible: money.eligible,
    revision: 0,
    createdAt: now,
    updatedAt: now,
    programVersion: snapshot.programVersion,
    stage,
    ...(payee ? { payee } : {}),
    ...(snapshot.invite ? { inviterCustomerId: snapshot.invite.customerId } : {}),
    parts: terms.parts,
    expected: terms.expected,
    ...(snapshot.deviceKey ? { deviceKey: snapshot.deviceKey } : {}),
  });
  const created = (await ctx.db.get(id))!;
  await appendCreditChange(ctx, created, args.actor, "created");
  if (stage === "tracked") {
    // Clean sales with terms skip Review; a conflict the order decided stays visible as pre-picked.
    const fields = {
      state: "approved" as const, approvedNet: money.eligible ? money.net : 0, autoApproved: true,
      ...(conflict ? { prepicked: true } : {}), revision: created.revision + 1, updatedAt: now,
    };
    await ctx.db.patch(id, fields);
    await appendCreditChange(ctx, { ...created, ...fields }, args.actor, "auto_approved");
  }
  return id;
}

/**
 * A later change to a programme credit's sale. Before it is payable the estimate just changes, and a
 * cancelled or fully refunded sale voids it. Money already earned (payable or paid, or earned before the
 * credit went back to Review) only drops, by a negative reversal line; earlier lines are never edited.
 * Unlinked money sends it back to Review, as today.
 */
async function updateProgrammeCredit(
  ctx: MutationCtx,
  old: Doc<"affiliateCredits">,
  args: SaleRows & { money: Money; dead: boolean; unlinked: boolean; actor: string },
) {
  const { money, dead } = args;
  const settings = await frozenSettings(ctx, old);
  const from: Stage = old.stage!;
  const reopen = args.unlinked && ((old.state === "approved" && !money.eligible) || (old.state === "reversed" && money.eligible && money.net > 0));
  const payee = old.payee ?? null;
  const terms = await creditTerms(ctx, args, settings, payee, money.net);
  // A booking is captured unpaid: once paid, an auto-approved commission above the approval limit needs review.
  const overLimit = !reopen && !dead && from === "tracked" && old.autoApproved === true && terms.expected > settings.attribution.approveAbove;
  const stage = reopen || overLimit ? nextStage(from, { kind: "reopened" }) : dead ? nextStage(from, { kind: "sale_closed" }) : from;
  let state = old.state;
  if (reopen || overLimit) state = "pending";
  else if (dead && old.state === "approved") state = "reversed";
  let expected = stage === "void" ? 0 : terms.expected;
  let reversal = 0;
  if (payee) {
    const settled = await settleTo(ctx, old, payee, dead ? 0 : terms.expected, settings, args.actor, Date.now(), {
      lowerOnly: true, note: dead ? "sale_closed" : "money_dropped",
    });
    reversal = settled.after - settled.before;
    if (!beforePayable(stage)) expected = settled.after;
  }
  const approvedNet = state === "approved" && money.eligible ? money.net : 0;
  if (
    reversal === 0 && old.state === state && old.stage === stage && old.eligible === money.eligible &&
    old.eligibleNet === money.net && old.approvedNet === approvedNet && old.expected === expected && sameValue(old.parts, terms.parts)
  )
    return old._id;
  const reopened = state === "pending" && old.state !== "pending";
  const fields = {
    state, stage, eligible: money.eligible, eligibleNet: money.net, approvedNet, expected, parts: terms.parts,
    ...(overLimit ? { autoApproved: false } : {}), revision: old.revision + 1, updatedAt: Date.now(),
  };
  await ctx.db.patch(old._id, { ...fields, ...(reopened ? { reason: undefined } : {}) });
  const kind = reopen || overLimit ? "review_required" : reversal ? "reversal_line" : stage !== from ? "stage_changed" : state !== old.state ? "reversed" : "amount_changed";
  await appendCreditChange(
    ctx,
    { ...old, ...fields },
    args.actor,
    kind,
    reopen
      ? UNLINKED_REVIEW
      : overLimit ? "The expected commission is above the approval limit; review before approving."
      : stage !== from ? `${from} → ${stage}` : undefined,
  );
  return old._id;
}
