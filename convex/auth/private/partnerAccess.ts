import type { UserIdentity } from 'convex/server';
import type { Infer } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { appendRecordHistory } from '../../audit/model';
import { flags } from '../../lib/env';
import { randomSecret, SECRET_SHAPE, sha256 } from '../../shared/displayTokens';
import { normalizeGuestPhone } from '../../shared/phone';
import { refuse } from '../../shared/refuse';
import { DAY_MS } from '../../shared/time';
import type { partnerInvitePreviewResult, partnerLinkedVia, partnerStatusResult } from '../validators';

/**
 * Outside partners. A Clerk sign-in, by any method, is bound to exactly one
 * partner record: through the owner's one-time join link, or through a verified email or phone that
 * matches exactly one invited partner. The portal's builders (`partnerQuery`/`partnerMutation`) scope
 * every read and write to that binding; no portal endpoint takes a partner id from the browser.
 */

export const PARTNER_INVITE_TTL_MS = 14 * DAY_MS;
export const PARTNER_JOIN_PATH = '/partners/join/';
type LinkedVia = Infer<typeof partnerLinkedVia>;
type PartnerStatus = Infer<typeof partnerStatusResult>;
type PartnerInvitePreview = Infer<typeof partnerInvitePreviewResult>;
type Identity = Pick<UserIdentity, 'tokenIdentifier' | 'subject' | 'email' | 'emailVerified' | 'phoneNumber' | 'phoneNumberVerified'>;
export type PartnerContext = { affiliateId: Id<'marketingAffiliates'>; accountId: Id<'partnerAccounts'>; linkedVia: LinkedVia };

/** Purpose-labelled, so a join token can never match another kind of stored token hash. */
export const partnerInviteHash = (token: string) => sha256(`partner-invite:v1:${token}`);

const bindingFor = (ctx: QueryCtx, tokenIdentifier: string) =>
  ctx.db.query('partnerAccounts').withIndex('by_tokenIdentifier', q => q.eq('tokenIdentifier', tokenIdentifier)).unique();
const accountOf = (ctx: QueryCtx, affiliateId: Id<'marketingAffiliates'>) =>
  ctx.db.query('partnerAccounts').withIndex('by_affiliateId', q => q.eq('affiliateId', affiliateId)).first();

async function inviteFor(ctx: QueryCtx, token: string) {
  const tokenHash = await partnerInviteHash(token);
  return ctx.db.query('partnerInvites').withIndex('by_tokenHash', q => q.eq('tokenHash', tokenHash)).unique();
}

/** Open (unused) invites of a partner, newest first, at most a few. */
const openInvites = async (ctx: QueryCtx, affiliateId: Id<'marketingAffiliates'>) =>
  (await ctx.db.query('partnerInvites').withIndex('by_affiliateId', q => q.eq('affiliateId', affiliateId)).order('desc').take(20))
    .filter(invite => invite.usedAt === undefined);

/** The custom ctx of `partnerQuery`/`partnerMutation`: the signed-in partner, or a refusal. */
export async function requirePartner(ctx: QueryCtx | MutationCtx): Promise<PartnerContext> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) refuse('not_authenticated', 'Not authenticated');
  if (!flags.partnerPortal()) refuse('refused', 'The partner portal is not available.');
  const account = await bindingFor(ctx, identity.tokenIdentifier);
  if (!account) refuse('refused', 'This sign-in is not linked to a partner.');
  const partner = await ctx.db.get(account.affiliateId);
  if (!partner || partner.status === 'archived' || partner.portal !== 'active') refuse('refused', 'This partner sign-in is no longer active.');
  return { affiliateId: partner._id, accountId: account._id, linkedVia: account.linkedVia };
}

const verifiedEmail = (identity: Identity) =>
  identity.emailVerified === true && identity.email?.trim() ? identity.email.trim().toLowerCase() : undefined;
const verifiedPhone = (identity: Identity) =>
  identity.phoneNumberVerified === true && identity.phoneNumber?.trim() ? normalizeGuestPhone(identity.phoneNumber) : undefined;

/**
 * Partners this sign-in's verified email or phone may claim: active ones (so a second sign-in learns the
 * partner is taken) and invited ones whose join link is still open, so an expired invite closes the
 * email and phone route too. Read through the portal-keyed indexes and stopped at two, which is all
 * the callers need to tell none, one and ambiguous apart.
 */
async function contactMatches(ctx: QueryCtx, identity: Identity, now: number) {
  const email = verifiedEmail(identity);
  const phone = verifiedPhone(identity);
  const found = new Map<Id<'marketingAffiliates'>, { partner: Doc<'marketingAffiliates'>; via: LinkedVia }>();
  for (const portal of ['invited', 'active'] as const) {
    const candidates: [LinkedVia, AsyncIterable<Doc<'marketingAffiliates'>>][] = [];
    if (email) candidates.push(['email', ctx.db.query('marketingAffiliates').withIndex('by_contactEmail_and_portal', q => q.eq('contactEmail', email).eq('portal', portal))]);
    if (phone) candidates.push(['phone', ctx.db.query('marketingAffiliates').withIndex('by_contactPhone_and_portal', q => q.eq('contactPhone', phone).eq('portal', portal))]);
    for (const [via, partners] of candidates) {
      for await (const partner of partners) {
        if (found.has(partner._id)) continue;
        if (portal === 'invited' && !(await openInvites(ctx, partner._id)).some(invite => invite.expiresAt > now)) continue;
        found.set(partner._id, { partner, via });
        if (found.size > 1) return [...found.values()];
      }
    }
  }
  return [...found.values()];
}

/** Where this sign-in stands. Never throws for an unlinked sign-in, so the portal can explain it. */
export async function partnerStatus(ctx: QueryCtx, identity: Identity): Promise<PartnerStatus> {
  if (!flags.partnerPortal()) return { state: 'unlinked', reason: 'unavailable' };
  const account = await bindingFor(ctx, identity.tokenIdentifier);
  if (account) {
    const partner = await ctx.db.get(account.affiliateId);
    if (!partner || partner.status === 'archived') return { state: 'unlinked', reason: 'archived' };
    if (partner.portal !== 'active') return { state: 'unlinked', reason: 'removed' };
    return { state: 'linked', partnerName: partner.name };
  }
  const matches = await contactMatches(ctx, identity, Date.now());
  if (matches.length === 0) return { state: 'unlinked', reason: 'not_found' };
  if (matches.length > 1) return { state: 'unlinked', reason: 'ambiguous' };
  const { partner } = matches[0];
  if (partner.status === 'archived') return { state: 'unlinked', reason: 'archived' };
  if (await accountOf(ctx, partner._id)) return { state: 'unlinked', reason: 'taken' };
  return { state: 'unlinked', reason: 'claimable', partnerName: partner.name };
}

/**
 * The partner a join link would link this sign-in to, without spending the link, so the portal can ask
 * "Link this sign-in to …?" first. Only the name and whether the link still works; never why not.
 */
export async function partnerInvitePreview(ctx: QueryCtx, token: string): Promise<PartnerInvitePreview> {
  if (!flags.partnerPortal() || !SECRET_SHAPE.test(token)) return { valid: false };
  const invite = await inviteFor(ctx, token);
  if (!invite || invite.usedAt !== undefined || invite.expiresAt <= Date.now()) return { valid: false };
  const partner = await ctx.db.get(invite.affiliateId);
  if (!partner || partner.status === 'archived' || partner.portal !== 'invited') return { valid: false };
  return { valid: true, partnerName: partner.name };
}

type ClaimRefusal = 'unavailable' | 'invite_invalid' | 'invite_expired' | 'invite_used' | 'archived' | 'removed' | 'taken' | 'bound_elsewhere' | 'ambiguous' | 'not_found';
const CLAIM_REFUSALS: Record<ClaimRefusal, string> = {
  unavailable: 'The partner portal is not available.',
  invite_invalid: 'This invite link is not valid. Ask the resort for a new one.',
  invite_expired: 'This invite link has expired. Ask the resort for a new one.',
  invite_used: 'This invite link was already used. Ask the resort for a new one.',
  archived: 'This partner is no longer active.',
  removed: 'Partner sign-in was turned off for this partner.',
  taken: 'This partner already has a sign-in. Ask the resort to remove it first.',
  bound_elsewhere: 'This sign-in already belongs to another partner.',
  ambiguous: 'More than one partner uses this email or phone. Open the invite link the resort sent you.',
  not_found: 'No partner invite matches this sign-in. Open the invite link the resort sent you.',
};
function refuseClaim(reason: ClaimRefusal): never {
  refuse('refused', CLAIM_REFUSALS[reason], { reason });
}

/**
 * Binds this sign-in to one partner and opens the portal for it. With a token: the unused, unexpired
 * invite it hashes to. Without: the one invited partner its verified email or phone matches. Calling
 * it again for the same sign-in and partner returns the same answer.
 */
export async function claimPartner(ctx: MutationCtx, identity: Identity, token: string | undefined): Promise<{ partnerName: string }> {
  if (!flags.partnerPortal()) refuseClaim('unavailable');
  const now = Date.now();
  let invite: Doc<'partnerInvites'> | null = null;
  if (token !== undefined) {
    invite = SECRET_SHAPE.test(token) ? await inviteFor(ctx, token) : null;
    if (!invite) refuseClaim('invite_invalid');
  }
  const bound = await bindingFor(ctx, identity.tokenIdentifier);
  if (bound) {
    if (invite && invite.affiliateId !== bound.affiliateId) refuseClaim('bound_elsewhere');
    const partner = await ctx.db.get(bound.affiliateId);
    if (!partner || partner.status === 'archived') refuseClaim('archived');
    if (partner.portal !== 'active') refuseClaim('removed');
    // Its own open link is spent now; an expired one stays as it was.
    if (invite && invite.usedAt === undefined && invite.expiresAt > now) await ctx.db.patch(invite._id, { usedAt: now });
    return { partnerName: partner.name };
  }
  let target: { partner: Doc<'marketingAffiliates'>; via: LinkedVia };
  if (invite) {
    if (invite.usedAt !== undefined) refuseClaim('invite_used');
    if (invite.expiresAt <= now) refuseClaim('invite_expired');
    const partner = await ctx.db.get(invite.affiliateId);
    if (!partner) refuseClaim('invite_invalid');
    target = { partner, via: 'invite' };
  } else {
    const matches = await contactMatches(ctx, identity, now);
    if (matches.length === 0) refuseClaim('not_found');
    if (matches.length > 1) refuseClaim('ambiguous');
    target = matches[0];
  }
  const { partner, via } = target;
  if (partner.status === 'archived') refuseClaim('archived');
  if (await accountOf(ctx, partner._id)) refuseClaim('taken');
  // A join link opens only a partner the owner invited (and hasn't since turned off).
  if (via === 'invite' && partner.portal !== 'invited') refuseClaim('invite_invalid');
  const accountId = await ctx.db.insert('partnerAccounts', {
    tokenIdentifier: identity.tokenIdentifier, subject: identity.subject, affiliateId: partner._id, linkedVia: via, linkedAt: now,
  });
  if (invite) await ctx.db.patch(invite._id, { usedAt: now });
  await ctx.db.patch(partner._id, { portal: 'active' });
  await appendRecordHistory(ctx, {
    entityType: 'partnerAccount', entityId: accountId, actor: verifiedEmail(identity) ?? 'Partner sign-in', kind: 'linked',
    after: { affiliateId: partner._id, linkedVia: via },
  });
  return { partnerName: partner.name };
}

/** Deletes the partner's open invites, so their links stop working. Returns how many there were. */
export async function revokePartnerInviteRecords(ctx: MutationCtx, affiliateId: Id<'marketingAffiliates'>) {
  const open = await openInvites(ctx, affiliateId);
  for (const invite of open) await ctx.db.delete(invite._id);
  return open.length;
}

/** A new one-time join token (returned once, stored only hashed) after revoking the older open ones. */
export async function createPartnerInviteRecord(ctx: MutationCtx, affiliateId: Id<'marketingAffiliates'>, actorEmail: string) {
  await revokePartnerInviteRecords(ctx, affiliateId);
  const token = randomSecret();
  const now = Date.now();
  const expiresAt = now + PARTNER_INVITE_TTL_MS;
  const inviteId = await ctx.db.insert('partnerInvites', {
    affiliateId, tokenHash: await partnerInviteHash(token), expiresAt, createdAt: now, createdByEmail: actorEmail,
  });
  return { inviteId, token, path: `${PARTNER_JOIN_PATH}${token}`, expiresAt };
}

/** Removes the partner's sign-ins. Returns the removed bindings (no identity fields) for history. */
export async function unlinkPartnerAccountRecords(ctx: MutationCtx, affiliateId: Id<'marketingAffiliates'>) {
  const accounts = await ctx.db.query('partnerAccounts').withIndex('by_affiliateId', q => q.eq('affiliateId', affiliateId)).take(20);
  for (const account of accounts) await ctx.db.delete(account._id);
  return accounts.map(account => ({ accountId: account._id, linkedVia: account.linkedVia, linkedAt: account.linkedAt }));
}

/** The owner's view of a partner's sign-in: the open invite's expiry and the bound sign-in, no identity details. */
export async function partnerAccessSummary(ctx: QueryCtx, affiliateId: Id<'marketingAffiliates'>) {
  const [account, open] = await Promise.all([accountOf(ctx, affiliateId), openInvites(ctx, affiliateId)]);
  return {
    account: account ? { linkedVia: account.linkedVia, linkedAt: account.linkedAt } : null,
    invite: open[0] ? { createdAt: open[0].createdAt, expiresAt: open[0].expiresAt } : null,
  };
}
