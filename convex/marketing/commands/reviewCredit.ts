import { ConvexError, v, type ObjectType } from 'convex/values';
import type { Doc } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { marketingMutation } from '../../auth/model';
import { flags } from '../../lib/env';
import { saleCompletion } from '../../pos/model';
import { beforePayable, nextStage, releaseAtFor, samePayee, type Payee } from '../../shared/referralLedger';
import { appendCreditChange, creditMoney, creditTerms, frozenSettings } from '../affiliateCredits';
import { settleTo } from '../private/ledgerLines';

const decisionArgs = {
  creditId: v.id("affiliateCredits"),
  decision: v.union(v.literal("approved"), v.literal("rejected")),
  reason: v.string(),
  expectedRevision: v.number(),
  affiliateId: v.optional(v.id("marketingAffiliates")),
  /** Approve for the inviting guest, whoever the frozen pick was (programme credits only). */
  pick: v.optional(v.literal("guest")),
};
export type CreditDecision = ObjectType<typeof decisionArgs>;

export const reviewCredit = marketingMutation({
  permission: "reviewCredits",
  args: decisionArgs,
  handler: async (ctx, args) => {
    await decideCredit(ctx, ctx.marketing.email, args);
    return null;
  },
});

/**
 * One review decision with every check: the single Review path and each item of a batch
 * (decideCredits) run this same code. `actor` is the signed-in reviewer's email.
 */
export async function decideCredit(ctx: MutationCtx, actorEmail: string, args: CreditDecision) {
  const actor = { email: actorEmail };
  const row = await ctx.db.get(args.creditId);
  if (!row) throw new ConvexError("Credit not found");
  if (row.revision !== args.expectedRevision)
    throw new ConvexError("Credit changed; refresh before reviewing");
  if (row.state !== "pending")
    throw new ConvexError("Only pending credits can be reviewed");
  const reason = args.reason.trim();
  if (!reason || reason.length > 1000)
    throw new ConvexError("Give a decision reason of 1–1000 characters");
  const money = await creditMoney(ctx, row);
  if (money.net !== row.eligibleNet || money.eligible !== row.eligible)
    throw new ConvexError(
      "Sale changed; refresh the credit before reviewing",
    );
  let affiliateId = row.affiliateId;
  // A programme credit whose winner is the inviting guest is approved for the guest.
  // So is one where the reviewer picks the guest over a frozen partner (whatever became of that
  // partner); the partner's money goes back in the same write.
  const programme = flags.affiliateProgramme() && row.stage !== undefined;
  if (args.pick === "guest" && (!programme || args.decision !== "approved" || args.affiliateId))
    throw new ConvexError("Pick the inviting guest only to approve a programme credit, without a partner");
  const guestPick = programme && args.decision === "approved" && !args.affiliateId && (args.pick === "guest" || row.payee?.kind === "guest");
  if (guestPick) affiliateId = undefined;
  if (args.decision === "approved" && guestPick) {
    if (!money.eligible)
      throw new ConvexError("Only eligible settled sales can be approved");
    if (!row.snapshot.invite?.eligible)
      throw new ConvexError("This sale has no eligible inviting guest");
  } else if (args.decision === "approved") {
    if (!money.eligible)
      throw new ConvexError("Only eligible settled sales can be approved");
    if (
      row.snapshot.flags.includes("affiliate_conflict") &&
      !args.affiliateId
    )
      throw new ConvexError(
        "Choose the partner explicitly to resolve this conflict",
      );
    affiliateId = args.affiliateId ?? affiliateId;
    const candidate = row.snapshot.candidates.find(
      (c) => c.affiliateId === affiliateId && c.eligible,
    );
    if (!candidate)
      throw new ConvexError("Choose an eligible frozen partner candidate");
    const partner = await ctx.db.get(candidate.affiliateId);
    if (!partner || partner.status === "archived")
      throw new ConvexError("Archived partner cannot receive credit");
  }
  await ctx.db.patch(row._id, {
    state: args.decision,
    affiliateId,
    reason,
    eligible: money.eligible,
    eligibleNet: money.net,
    approvedNet: args.decision === "approved" ? money.net : 0,
    revision: row.revision + 1,
    updatedAt: Date.now(),
    ...(programme ? await reviewedStage(ctx, row, args.decision, guestPick ? { kind: "guest", customerId: row.snapshot.invite!.customerId } : affiliateId ? { kind: "partner", affiliateId } : null, money.net, actor.email) : {}),
  });
  await appendCreditChange(
    ctx,
    (await ctx.db.get(row._id))!,
    actor.email,
    "reviewed",
    reason,
  );
}

/**
 * Where a reviewed programme credit goes. Approved: tracked, or on hold at once when the
 * sale already completed, so the release earns what is owed less anything already earned (a reopened
 * credit); tracked only when the chosen payee has no terms. Rejected: void, and anything already earned
 * is reversed. Money an earlier payee holds goes back when another payee is approved.
 */
async function reviewedStage(
  ctx: MutationCtx,
  row: Doc<"affiliateCredits">,
  decision: "approved" | "rejected",
  picked: Payee | null,
  net: number,
  actor: string,
) {
  const settings = await frozenSettings(ctx, row);
  const now = Date.now();
  // A tracked-only credit approved for a candidate with terms joins the lifecycle like a reviewed one, and
  // a pending credit that still says payable or paid (it went back to Review) is a reviewed one too.
  const from = row.stage === "tracked_only" || !beforePayable(row.stage!) ? "review" : row.stage!;
  if (decision === "rejected") {
    if (row.payee) await settleTo(ctx, row, row.payee, 0, settings, actor, now, { note: "rejected" });
    return { stage: nextStage(from, { kind: "rejected" }), expected: 0 };
  }
  const sale = {
    booking: row.bookingId ? await ctx.db.get(row.bookingId) : null,
    order: row.orderId ? await ctx.db.get(row.orderId) : null,
  };
  const terms = await creditTerms(ctx, sale, settings, picked, net);
  const completion = await saleCompletion(ctx, row);
  const completedAt = completion.completed ? completion.completedAt : null;
  const stage = !terms.hasTerms ? "tracked_only" as const : nextStage(from, { kind: "approved", completed: completedAt !== null });
  if (row.payee && !samePayee(row.payee, picked)) await settleTo(ctx, row, row.payee, 0, settings, actor, now, { note: "pick_changed" });
  if (picked && stage === "tracked_only") await settleTo(ctx, row, picked, 0, settings, actor, now, { note: "no_terms" });
  return {
    stage,
    payee: picked ?? undefined,
    expected: terms.expected,
    parts: terms.parts,
    prepicked: false,
    ...(stage === "on_hold" && picked && completedAt !== null ? { completedAt, releaseAt: releaseAtFor(completedAt, picked.kind, settings) } : {}),
  };
}
