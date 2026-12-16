import { ConvexError, v } from 'convex/values';
import type { Doc } from '../../_generated/dataModel';
import { marketingMutation } from '../../auth/model';
import { affiliateState } from '../../shared/affiliateTypes';
import { appendRecordHistory } from '../../audit/model';

type LinkStatus = Doc<"marketingLinks">["status"];

export const setAffiliateStatus = marketingMutation({
  permission: "partners",
  args: { affiliateId: v.id("marketingAffiliates"), status: affiliateState },
  handler: async (ctx, args) => {
    const actor = ctx.marketing;
    const row = await ctx.db.get(args.affiliateId);
    if (!row) throw new ConvexError("Partner not found");
    if (row.status === "archived" && args.status !== "archived")
      throw new ConvexError("Archived partners cannot reopen");
    await ctx.db.patch(row._id, {
      status: args.status,
      updatedAt: Date.now(),
      updatedByEmail: actor.email,
    });
    // Keep every existing alias safe when the partner is disabled: pausing stops the live ones (drafts and
    // archived links keep their state), archiving archives them all. Activation is deliberate per additional
    // alias, except the partner's own `r/` links: only a partner pause pauses those (the Links tab can't), so
    // resuming opens them again with the canonical link.
    const links = await ctx.db
      .query("marketingLinks")
      .withIndex("by_affiliateId", (q) => q.eq("affiliateId", row._id))
      .take(501);
    if (links.length > 500)
      throw new ConvexError("Too many partner aliases to change safely");
    for (const link of links) {
      const next: LinkStatus | null = args.status === "archived" ? "archived"
        : args.status === "paused" ? (link.status === "active" ? "paused" : null)
        : link._id === row.canonicalLinkId || (link.status === "paused" && link.slug.startsWith("r/")) ? "active" : null;
      if (next && next !== link.status)
        await ctx.db.patch(link._id, {
          status: next,
          updatedAt: Date.now(),
          updatedByEmail: actor.email,
        });
    }
    await appendRecordHistory(ctx, {
      entityType: "marketingAffiliate",
      entityId: row._id,
      actor: actor.email,
      kind: "status_changed",
      before: { status: row.status },
      after: { status: args.status },
    });
    return null;
  },
});
