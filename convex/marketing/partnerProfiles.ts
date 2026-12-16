import { v } from 'convex/values';
import type { Doc, Id } from '../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../_generated/server';
import { marketingQuery, partnerAccessSummary, partnerMutation, partnerQuery, type PartnerContext } from '../auth/model';
import { appendRecordHistory } from '../audit/model';
import { flags } from '../lib/env';
import { canReadMarketingPersonalData } from '../shared/marketingPrivacy';
import {
  cleanPayoutMethod, cleanTaxDetails, maskedPayoutMethod, maskPayoutMethod, partnerLocale, partnerNeeds,
  partnerPayee, partnerPayoutMethod,
} from '../shared/partnerPayout';
import { partnerTermsDigest } from '../shared/partnerPortal';
import { refuse } from '../shared/refuse';
import { maskThaiId } from '../shared/thaiId';
import { programmeAt } from './private/programme';

/**
 * A partner's own details from the portal (terms, payout, tax, language) and the
 * owner's masked view. Portal endpoints act only on `ctx.partner`. Tax IDs and account numbers are
 * returned masked by every endpoint here; history keeps masked values only.
 */

const profileOf = (ctx: QueryCtx, affiliateId: Id<'marketingAffiliates'>) =>
  ctx.db.query('partnerPayoutProfiles').withIndex('by_affiliateId', q => q.eq('affiliateId', affiliateId)).unique();

const maskedTax = v.object({
  payee: partnerPayee, legalName: v.union(v.string(), v.null()), taxId: v.union(v.string(), v.null()),
  taxBranch: v.union(v.string(), v.null()), address: v.union(v.string(), v.null()),
});
const terms = v.object({ acceptedVersion: v.union(v.number(), v.null()), acceptedAt: v.union(v.number(), v.null()) });
const need = v.union(v.literal('terms'), v.literal('payout'), v.literal('tax'));

function taxView(profile: Doc<'partnerPayoutProfiles'> | null, personal: boolean) {
  if (!profile?.payee) return null;
  return {
    payee: profile.payee,
    legalName: personal ? profile.legalName ?? null : null,
    taxId: profile.taxId ? maskThaiId(profile.taxId) : null,
    taxBranch: profile.taxBranch ?? null,
    address: personal ? profile.address ?? null : null,
  };
}
/** Masked numbers always; the account holder's name only for roles that may read partner personal data. */
function payoutView(profile: Doc<'partnerPayoutProfiles'> | null, personal: boolean) {
  if (!profile?.method) return null;
  const masked = maskPayoutMethod(profile.method);
  return masked.kind === 'bank' && !personal ? { ...masked, accountName: '' } : masked;
}
const termsView = (profile: Doc<'partnerPayoutProfiles'> | null) =>
  ({ acceptedVersion: profile?.termsVersion ?? null, acceptedAt: profile?.termsAcceptedAt ?? null });

/** The signed-in partner: who they are, what they still need to do, and their details masked. */
export const me = partnerQuery({
  args: {},
  returns: v.object({
    name: v.string(), slug: v.string(), partnerType: v.union(v.string(), v.null()), locale: v.union(partnerLocale, v.null()),
    terms, payout: v.union(maskedPayoutMethod, v.null()), tax: v.union(maskedTax, v.null()), needs: v.array(need),
  }),
  handler: async (ctx) => {
    const [partner, profile] = await Promise.all([ctx.db.get(ctx.partner.affiliateId), profileOf(ctx, ctx.partner.affiliateId)]);
    if (!partner) refuse('refused', 'This partner sign-in is no longer active.');
    return {
      name: partner.name, slug: partner.slug, partnerType: partner.partnerType ?? null, locale: partner.locale ?? null,
      terms: termsView(profile),
      payout: payoutView(profile, true),
      tax: taxView(profile, true),
      needs: partnerNeeds(profile),
    };
  },
});

/** Writes the partner's profile (creating it on the first change) with the next revision. */
async function saveProfile(ctx: MutationCtx, affiliateId: Id<'marketingAffiliates'>, patch: Partial<Doc<'partnerPayoutProfiles'>>) {
  const old = await profileOf(ctx, affiliateId);
  if (old) {
    await ctx.db.patch(old._id, { ...patch, revision: old.revision + 1 });
    return { id: old._id, old };
  }
  return { id: await ctx.db.insert('partnerPayoutProfiles', { affiliateId, ...patch, revision: 1 }), old: null };
}
/** The partner and the sign-in that made the change, so history tells two sign-ins of one partner apart. */
const actorOf = ({ affiliateId, accountId }: PartnerContext) => `partner:${affiliateId}/account:${accountId}`;

/** Records that the partner accepted the current terms; an older or unknown version is refused. */
export const acceptTerms = partnerMutation({
  args: { termsVersion: v.number() },
  returns: v.null(),
  handler: async (ctx, { termsVersion }) => {
    // Partner terms follow the programme version in force (`portal.terms`); only that one can be accepted.
    const [inForce, partner] = await Promise.all([programmeAt(ctx, Date.now()), ctx.db.get(ctx.partner.affiliateId)]);
    if (termsVersion !== inForce.version) refuse('refused', 'These terms have changed. Reload the page and read the current terms.');
    if (!partner) refuse('refused', 'This partner sign-in is no longer active.');
    const termsDigest = partnerTermsDigest(inForce.settings, { affiliateId: partner._id, partnerType: partner.partnerType });
    const { id, old } = await saveProfile(ctx, ctx.partner.affiliateId, { termsVersion, termsAcceptedAt: Date.now(), termsDigest });
    await appendRecordHistory(ctx, {
      entityType: 'partnerPayoutProfile', entityId: id, actor: actorOf(ctx.partner), kind: 'terms_accepted',
      before: { termsVersion: old?.termsVersion ?? null }, after: { termsVersion },
    });
    return null;
  },
});

export const setPayout = partnerMutation({
  args: { method: partnerPayoutMethod },
  returns: v.null(),
  handler: async (ctx, args) => {
    const cleaned = cleanPayoutMethod(args.method);
    if ('problem' in cleaned) refuse('refused', cleaned.problem);
    const { id, old } = await saveProfile(ctx, ctx.partner.affiliateId, { method: cleaned.method, changedAt: Date.now() });
    await appendRecordHistory(ctx, {
      entityType: 'partnerPayoutProfile', entityId: id, actor: actorOf(ctx.partner), kind: 'payout_changed',
      before: { method: old?.method ? maskPayoutMethod(old.method) : null }, after: { method: maskPayoutMethod(cleaned.method) },
    });
    return null;
  },
});

export const setTax = partnerMutation({
  args: { payee: partnerPayee, legalName: v.string(), taxId: v.optional(v.string()), taxBranch: v.optional(v.string()), address: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const cleaned = cleanTaxDetails(args);
    if ('problem' in cleaned) refuse('refused', cleaned.problem);
    const { tax } = cleaned;
    // Every tax field is written, so a cleared one (a branch after switching to individual) is removed.
    const { id, old } = await saveProfile(ctx, ctx.partner.affiliateId, {
      payee: tax.payee, legalName: tax.legalName, taxId: tax.taxId, taxBranch: tax.taxBranch, address: tax.address, changedAt: Date.now(),
    });
    await appendRecordHistory(ctx, {
      entityType: 'partnerPayoutProfile', entityId: id, actor: actorOf(ctx.partner), kind: 'tax_changed',
      before: { payee: old?.payee ?? null, taxId: old?.taxId ? maskThaiId(old.taxId) : null, taxBranch: old?.taxBranch ?? null },
      after: { payee: tax.payee, taxId: tax.taxId ? maskThaiId(tax.taxId) : null, taxBranch: tax.taxBranch ?? null },
    });
    return null;
  },
});

/** The portal language, kept on the partner so the next sign-in opens in it. */
export const setLocale = partnerMutation({
  args: { locale: partnerLocale },
  returns: v.null(),
  handler: async (ctx, { locale }) => {
    await ctx.db.patch(ctx.partner.affiliateId, { locale });
    return null;
  },
});

/**
 * The owner's view of one partner's portal: sign-in state and the partner's details, masked. Roles
 * without partner personal data see neither the legal name nor the address. Full values only ever
 * appear on the finance print view.
 */
export const forOwner = marketingQuery({
  permission: 'view',
  args: { affiliateId: v.id('marketingAffiliates') },
  returns: v.union(v.null(), v.object({
    enabled: v.boolean(),
    portal: v.union(v.literal('off'), v.literal('invited'), v.literal('active')),
    invite: v.union(v.null(), v.object({ createdAt: v.number(), expiresAt: v.number() })),
    account: v.union(v.null(), v.object({ linkedVia: v.union(v.literal('invite'), v.literal('email'), v.literal('phone')), linkedAt: v.number() })),
    terms, payout: v.union(maskedPayoutMethod, v.null()), tax: v.union(maskedTax, v.null()), needs: v.array(need),
    changedAt: v.union(v.number(), v.null()),
  })),
  handler: async (ctx, { affiliateId }) => {
    const partner = await ctx.db.get(affiliateId);
    if (!partner) return null;
    const [profile, access] = await Promise.all([profileOf(ctx, affiliateId), partnerAccessSummary(ctx, affiliateId)]);
    return {
      enabled: flags.partnerPortal(),
      portal: partner.portal ?? 'off',
      ...access,
      terms: termsView(profile),
      payout: payoutView(profile, canReadMarketingPersonalData(ctx.marketing)),
      tax: taxView(profile, canReadMarketingPersonalData(ctx.marketing)),
      needs: partnerNeeds(profile),
      changedAt: profile?.changedAt ?? null,
    };
  },
});
