import { v } from 'convex/values';
import { authenticatedMutation, authenticatedQuery, publicQuery } from './model';
import { claimPartner, partnerInvitePreview, partnerStatus } from './private/partnerAccess';
import { flags } from '../lib/env';
import { partnerClaimResult, partnerInvitePreviewResult, partnerStatusResult } from './validators';

/** Outside partners sign in with any Clerk method and link to one partner record. */

export const available = publicQuery({
  reason: 'The partner portal asks whether partner sign-in is open before offering a sign-in form.',
  args: {},
  returns: v.boolean(),
  handler: () => flags.partnerPortal(),
});

export const status = authenticatedQuery({
  args: {},
  returns: partnerStatusResult,
  handler: (ctx) => partnerStatus(ctx, ctx.identity),
});

/** The partner a waiting join link would link to, for the portal's "Link this sign-in?" step. Never spends it. */
export const invitePreview = authenticatedQuery({
  args: { token: v.string() },
  returns: partnerInvitePreviewResult,
  handler: (ctx, { token }) => partnerInvitePreview(ctx, token),
});

export const claim = authenticatedMutation({
  args: { token: v.optional(v.string()) },
  returns: partnerClaimResult,
  handler: (ctx, { token }) => claimPartner(ctx, ctx.identity, token),
});
