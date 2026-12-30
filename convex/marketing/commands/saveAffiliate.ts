import { ConvexError, v } from 'convex/values';
import { marketingMutation } from '../../auth/model';
import { isIsoDate } from '../../shared/dates';
import { appendRecordHistory } from '../../audit/model';
import { normalizeGuestPhone } from '../../shared/phone';
import { cleanLineId, isPartnerType, partnerLocale } from '../../shared/partnerPayout';
import { flags } from '../../lib/env';
import { programmeAt } from '../private/programme';
import { refuseOlderSave } from '../../shared/refuse';
import { canReadMarketingPersonalData } from '../../shared/marketingPrivacy';

export const saveAffiliate = marketingMutation({
  permission: "partners",
  args: {
    id: v.optional(v.id("marketingAffiliates")),
    name: v.string(),
    slug: v.string(),
    campaignId: v.id("marketingCampaigns"),
    contactEmail: v.optional(v.string()),
    propertySlugs: v.optional(v.array(v.string())),
    startsOn: v.optional(v.string()),
    endsOn: v.optional(v.string()),
    notes: v.optional(v.string()),
    // Portal state (`portal`) changes only through invites, claims and Remove sign-in.
    partnerType: v.optional(v.string()),
    contactPhone: v.optional(v.string()),
    lineId: v.optional(v.string()),
    locale: v.optional(partnerLocale),
    /**
     * A new partner starts active: its /r/ link opens and its sales earn at once, as Activate on the
     * Overview would do. Left out, it starts paused with its link in draft. Existing partners change
     * status with Pause and Activate (setAffiliateStatus).
     */
    active: v.optional(v.boolean()),
    /** The `updatedAt` the form was opened with; a save over a newer one is refused. */
    expectedUpdatedAt: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const actor = ctx.marketing;
    const { id, active, expectedUpdatedAt, ...input } = args;
    if (id && active !== undefined)
      throw new ConvexError("Pause or activate an existing partner from its card");
    const old = id ? await ctx.db.get(id) : null;
    // Someone who isn't shown a partner's contacts and notes can't change them either: whatever was sent, what is stored stays.
    const kept = old && !canReadMarketingPersonalData(actor)
      ? { contactEmail: old.contactEmail, contactPhone: old.contactPhone, lineId: old.lineId, notes: old.notes } : null;
    if (kept) Object.assign(input, { contactEmail: undefined, contactPhone: undefined, lineId: undefined, notes: undefined });
    const slug = input.slug.trim().toLowerCase();
    const name = input.name.trim();
    const contactEmail = input.contactEmail?.trim().toLowerCase() || undefined;
    if (!name || name.length > 120 || !/^[a-z0-9][a-z0-9-]{0,29}$/.test(slug))
      throw new ConvexError(
        "Enter a name and a slug of 1–30 lowercase letters, numbers or hyphens",
      );
    if (contactEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail))
      throw new ConvexError("Enter a valid contact email");
    const partnerType = input.partnerType?.trim() || undefined;
    // With the programme on, the owner's own partner types (Settings) are the choices;
    // off, the four fixed ones. Either way a partner keeps the type it has (one removed from Settings, or
    // the programme's own while it is off) until someone picks another.
    const sameType = partnerType !== undefined && old?.partnerType === partnerType;
    if (partnerType && !sameType && flags.affiliateProgramme()) {
      const types = (await programmeAt(ctx, Date.now())).settings.partners.types;
      if (!types.some((type) => type.id === partnerType))
        throw new ConvexError(`Choose a partner type: ${types.map((type) => type.name).join(", ")}`);
    } else if (partnerType && !sameType && !isPartnerType(partnerType))
      throw new ConvexError("Choose a partner type: driver, tour desk, creator or agency");
    const contactPhone = input.contactPhone?.trim() ? normalizeGuestPhone(input.contactPhone) : undefined;
    if (input.contactPhone?.trim() && !contactPhone)
      throw new ConvexError("Enter a valid phone number. Include the country code for numbers outside Thailand.");
    const lineId = input.lineId?.trim() ? cleanLineId(input.lineId) ?? undefined : undefined;
    if (input.lineId?.trim() && !lineId)
      throw new ConvexError("Enter a LINE ID of up to 20 letters, numbers, dots, dashes or underscores");
    if (
      (input.startsOn && !isIsoDate(input.startsOn)) ||
      (input.endsOn && !isIsoDate(input.endsOn)) ||
      (input.startsOn && input.endsOn && input.startsOn > input.endsOn)
    )
      throw new ConvexError("Invalid partner dates");
    if (
      (input.propertySlugs?.length ?? 0) > 100 ||
      (input.notes?.length ?? 0) > 4000
    )
      throw new ConvexError("Partner scope or notes too long");
    for (const propertySlug of input.propertySlugs ?? [])
      if (
        !(await ctx.db
          .query("properties")
          .withIndex("by_slug", (q) => q.eq("slug", propertySlug))
          .unique())
      )
        throw new ConvexError("Property not found");
    if (!(await ctx.db.get(args.campaignId)))
      throw new ConvexError("Campaign not found");
    if (id && !old) throw new ConvexError("Partner not found");
    if (old && old.slug !== slug)
      throw new ConvexError("Partner slug is permanent");
    if (old?.status === "archived")
      throw new ConvexError("Archived partners cannot be edited");
    const taken = await ctx.db
      .query("marketingAffiliates")
      .withIndex("by_slug", (q) => q.eq("slug", slug))
      .unique();
    if (taken && taken._id !== id)
      throw new ConvexError("Partner slug is taken");
    const fields = {
      ...input,
      name,
      slug,
      contactEmail,
      partnerType,
      contactPhone,
      lineId,
      // Named even when empty: a key left out of a patch keeps the old value, so these could not be cleared.
      locale: input.locale,
      startsOn: input.startsOn || undefined,
      endsOn: input.endsOn || undefined,
      notes: input.notes || undefined,
      ...kept,
      updatedAt: Date.now(),
      updatedByEmail: actor.email,
    };
    if (old && id) {
      // Nothing differs from what is stored (a lost answer sent again): no write and no refusal.
      const same = Object.entries(fields).every(([key, value]) => key === 'updatedAt' || key === 'updatedByEmail'
        || JSON.stringify(value ?? null) === JSON.stringify(old[key as keyof typeof old] ?? null));
      if (same) return id;
      refuseOlderSave(old.updatedAt, expectedUpdatedAt);
      await ctx.db.patch(id, { ...fields, updatedAt: Math.max(fields.updatedAt, old.updatedAt + 1) });
      if (old.canonicalLinkId)
        await ctx.db.patch(old.canonicalLinkId, {
          name,
          campaignId: input.campaignId,
          updatedAt: Date.now(),
          updatedByEmail: actor.email,
        });
      await appendRecordHistory(ctx, {
        entityType: "marketingAffiliate",
        entityId: id,
        actor: actor.email,
        kind: "updated",
        before: {
          name: old.name,
          campaignId: old.campaignId,
          notes: old.notes ?? null,
          contactEmail: old.contactEmail ?? null,
          propertySlugs: old.propertySlugs ?? null,
          startsOn: old.startsOn ?? null,
          endsOn: old.endsOn ?? null,
          partnerType: old.partnerType ?? null,
          contactPhone: old.contactPhone ?? null,
          lineId: old.lineId ?? null,
          locale: old.locale ?? null,
        },
        after: {
          name,
          campaignId: input.campaignId,
          notes: fields.notes ?? null,
          contactEmail: fields.contactEmail ?? null,
          propertySlugs: input.propertySlugs ?? null,
          startsOn: input.startsOn ?? null,
          endsOn: input.endsOn ?? null,
          partnerType: partnerType ?? null,
          contactPhone: fields.contactPhone ?? null,
          lineId: fields.lineId ?? null,
          locale: input.locale ?? null,
        },
      });
      return id;
    }
    const alias = await ctx.db
      .query("marketingLinks")
      .withIndex("by_slug", (q) => q.eq("slug", `r/${slug}`))
      .unique();
    if (alias) throw new ConvexError("Partner alias is taken");
    const affiliateId = await ctx.db.insert("marketingAffiliates", {
      ...fields,
      status: active ? "active" : "paused",
      createdAt: Date.now(),
    });
    const canonicalLinkId = await ctx.db.insert("marketingLinks", {
      slug: `r/${slug}`,
      name,
      campaignId: input.campaignId,
      affiliateId,
      destination: { kind: "booking" },
      entry: "link",
      status: active ? "active" : "draft",
      opens: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      updatedByEmail: actor.email,
    });
    await ctx.db.patch(affiliateId, { canonicalLinkId });
    await appendRecordHistory(ctx, {
      entityType: "marketingAffiliate",
      entityId: affiliateId,
      actor: actor.email,
      kind: "created",
      after: {
        name,
        slug,
        campaignId: input.campaignId,
        contactEmail: contactEmail ?? null,
        propertySlugs: input.propertySlugs ?? null,
        startsOn: input.startsOn ?? null,
        endsOn: input.endsOn ?? null,
        notes: input.notes ?? null,
        partnerType: partnerType ?? null,
        contactPhone: contactPhone ?? null,
        lineId: lineId ?? null,
        locale: input.locale ?? null,
        ...(active ? { status: "active" } : {}),
      },
    });
    return affiliateId;
  },
});
