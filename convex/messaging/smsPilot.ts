// SMS pilot backend: STOP/START/HELP compliance, per-resort E.164 consent ledger and desk follow-up entry points.
import { v } from 'convex/values';
import type { Doc, Id } from '../_generated/dataModel';
import {
  adminMutation,
  adminQuery,
  canAccessResortDesk,
  internalMutation,
  type MutationCtx,
} from '../auth/model';
import { maintenancePaused } from '../lib/maintenance';
import {
  SMS_CONSENT_WORDING_V1,
  normalizeSmsDestination,
  smsConsentRecordSourceValidator,
  smsConsentStatusValidator,
} from '../shared/sms';
import { buildAdminSearchText } from './adminChatMetadata';
import { initialInboxProjection } from './inboxProjection';
import { acceptStaffInbound, recordStaffInbound } from './staffIngress';
import {
  configuredSmsAllowedUrlDomains,
  configuredSmsSenderDetails,
  configuredSmsSenders,
  defaultSmsSender,
  smsSenderCapability,
} from './channels/sms';
import { toConversationSmsConsent, type ConversationSmsConsent } from './channels/smsConsent';
import { refuse } from '../shared/refuse';
import { appendRecordHistory } from '../audit/model';
import { flags, readEnv, runtimeEnv } from '../lib/env';
import { withoutErasing } from '../pos/model';

const CONSENT_LIST_LIMIT = 50;
const THREAD_SYNC_LIMIT = 20;

function smsThreadRefKey(phoneE164: string, accountAddress: string) {
  return `thread:${phoneE164}|${accountAddress}`;
}

async function findSmsThread(ctx: MutationCtx, phoneE164: string, accountAddress: string): Promise<Doc<'conversations'> | null> {
  const ref = await ctx.db
    .query('staffChannelRefs')
    .withIndex('by_channel_and_refKey', (q) => q.eq('channel', 'sms').eq('refKey', smsThreadRefKey(phoneE164, accountAddress)))
    .first();
  if (!ref) return null;
  const session = await ctx.db.get(ref.sessionId);
  if (
    !session
    || session.channel !== 'sms'
    || session.visitorPhone !== phoneE164
    || session.staffChannelAddress !== accountAddress
  ) {
    return null;
  }
  return session;
}

async function ensureSmsThreadRef(ctx: MutationCtx, phoneE164: string, accountAddress: string, sessionId: Id<'conversations'>) {
  const refKey = smsThreadRefKey(phoneE164, accountAddress);
  const existing = await ctx.db
    .query('staffChannelRefs')
    .withIndex('by_channel_and_refKey', (q) => q.eq('channel', 'sms').eq('refKey', refKey))
    .first();
  if (!existing) {
    await ctx.db.insert('staffChannelRefs', { channel: 'sms', refKey, sessionId, createdAt: Date.now() });
  }
}

async function syncConversationsSmsConsent(
  ctx: MutationCtx,
  accountAddress: string,
  phoneE164: string,
  snapshot: ConversationSmsConsent,
) {
  const sessions = await ctx.db
    .query('conversations')
    .withIndex('by_visitor', (q) => q.eq('visitorId', `sms:${phoneE164}`))
    .order('desc')
    .take(THREAD_SYNC_LIMIT);
  for (const session of sessions) {
    if (session.channel === 'sms' && session.staffChannelAddress === accountAddress && session.visitorPhone === phoneE164) {
      await ctx.db.patch(session._id, { smsConsent: snapshot });
    }
  }
}

async function upsertSmsConsentRow(
  ctx: MutationCtx,
  args: {
    accountAddress: string;
    phoneE164: string;
    status: 'opted_in' | 'opted_out';
    source: string;
    wordingVersion?: string;
    guestName?: string;
    customerId?: Id<'customers'>;
    propertyId?: Id<'properties'>;
    recordedBy: string;
  },
): Promise<{ consentId: Id<'smsConsents'>; snapshot: ConversationSmsConsent; before: Doc<'smsConsents'> | null }> {
  const now = Date.now();
  const existing = await ctx.db
    .query('smsConsents')
    .withIndex('by_accountAddress_and_phoneE164', (q) =>
      q.eq('accountAddress', args.accountAddress).eq('phoneE164', args.phoneE164),
    )
    .unique();

  const cleanedName = args.guestName?.trim() || undefined;
  let consentId: Id<'smsConsents'>;
  if (existing) {
    await ctx.db.patch(existing._id, {
      status: args.status,
      source: args.source,
      ...(args.wordingVersion ? { wordingVersion: args.wordingVersion } : {}),
      ...(cleanedName ? { guestName: cleanedName } : {}),
      ...(args.customerId ? { customerId: args.customerId } : {}),
      ...(args.propertyId ? { propertyId: args.propertyId } : {}),
      recordedBy: args.recordedBy,
      updatedAt: now,
    });
    consentId = existing._id;
  } else {
    consentId = await ctx.db.insert('smsConsents', {
      accountAddress: args.accountAddress,
      phoneE164: args.phoneE164,
      status: args.status,
      source: args.source,
      ...(args.wordingVersion ? { wordingVersion: args.wordingVersion } : {}),
      ...(cleanedName ? { guestName: cleanedName } : {}),
      ...(args.customerId ? { customerId: args.customerId } : {}),
      ...(args.propertyId ? { propertyId: args.propertyId } : {}),
      recordedBy: args.recordedBy,
      createdAt: now,
      updatedAt: now,
    });
  }

  const updated = (await ctx.db.get(consentId))!;
  const snapshot = toConversationSmsConsent(updated);
  await syncConversationsSmsConsent(ctx, args.accountAddress, args.phoneE164, snapshot);
  return { consentId, snapshot, before: existing };
}

// ---------- Twilio signed inbound webhook (HTTP handler lives in smsIngress.ts) ----------

export const receiveInbound = internalMutation({
  args: {
    messageSid: v.string(),
    from: v.string(),
    to: v.string(),
    body: v.string(),
    keyword: v.optional(v.union(v.literal('stop'), v.literal('start'), v.literal('help'))),
    profileName: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    if (maintenancePaused()) throw new Error('Maintenance'); // invariant-only: provider / webhook
    const inboundId = await acceptStaffInbound(ctx, {
      channel: 'sms',
      providerKey: args.messageSid,
      accountAddress: args.to,
    });
    if (!inboundId) {
      return { duplicate: true as const, sessionId: null, messageId: null };
    }

    const now = Date.now();
    let consentSnapshot: ConversationSmsConsent | undefined;
    let consentScope: Doc<'smsConsents'> | null = null;

    if (args.keyword === 'stop') {
      const updated = await upsertSmsConsentRow(ctx, {
        accountAddress: args.to,
        phoneE164: args.from,
        status: 'opted_out',
        source: 'inbound_stop',
        ...(args.profileName ? { guestName: args.profileName } : {}),
        recordedBy: 'webhook:twilio',
      });
      consentSnapshot = updated.snapshot;
      consentScope = updated.before;
      await appendRecordHistory(ctx, {
        entityType: 'smsConsent',
        entityId: updated.consentId,
        actor: 'webhook:twilio',
        kind: 'opted_out',
        before: updated.before ? { status: updated.before.status, source: updated.before.source } : null,
        after: { status: 'opted_out', source: 'inbound_stop', phoneE164: args.from, accountAddress: args.to },
      });
    } else if (args.keyword === 'start') {
      const updated = await upsertSmsConsentRow(ctx, {
        accountAddress: args.to,
        phoneE164: args.from,
        status: 'opted_in',
        source: 'inbound_start',
        ...(args.profileName ? { guestName: args.profileName } : {}),
        recordedBy: 'webhook:twilio',
      });
      consentSnapshot = updated.snapshot;
      consentScope = updated.before;
      await appendRecordHistory(ctx, {
        entityType: 'smsConsent',
        entityId: updated.consentId,
        actor: 'webhook:twilio',
        kind: 'opted_in',
        before: updated.before ? { status: updated.before.status, source: updated.before.source } : null,
        after: { status: 'opted_in', source: 'inbound_start', phoneE164: args.from, accountAddress: args.to },
      });
    } else {
      // Normal inbound message or HELP: never auto-grant or alter existing consent state.
      const existingConsent = await ctx.db
        .query('smsConsents')
        .withIndex('by_accountAddress_and_phoneE164', (q) =>
          q.eq('accountAddress', args.to).eq('phoneE164', args.from),
        )
        .unique();
      if (existingConsent) {
        consentSnapshot = toConversationSmsConsent(existingConsent);
        consentScope = existingConsent;
      }
    }

    const existingThread = await findSmsThread(ctx, args.from, args.to);
    const { sessionId, messageId } = await recordStaffInbound(ctx, inboundId, {
      sessionId: existingThread?._id,
      visitorId: `sms:${args.from}`,
      staffChannelAddress: args.to,
      contact: { phone: args.from, ...(args.profileName ? { name: args.profileName } : {}) },
      content: args.body,
      timestamp: now,
      conversationFields: {
        ...(consentSnapshot ? { smsConsent: consentSnapshot } : {}),
        ...(consentScope?.propertyId && !existingThread?.propertyId && !existingThread?.propertySlug
          ? { propertyId: consentScope.propertyId } : {}),
        ...(consentScope?.customerId && !existingThread?.customerId ? { customerId: consentScope.customerId } : {}),
      },
    });

    if (!existingThread) {
      await ensureSmsThreadRef(ctx, args.from, args.to, sessionId);
    }

    return { duplicate: false as const, sessionId, messageId };
  },
});

// ---------- Staff desk SMS pilot endpoints ----------

export const getPilotConfig = adminQuery({
  args: {},
  handler: async (ctx) => {
    if (!(await canAccessResortDesk(ctx, 'chats'))) refuse('not_authorized', 'Chat desk access required');
    const senders = configuredSmsSenderDetails(runtimeEnv());
    return {
      replyEnabled: flags.smsChannelReply(),
      inboundEnabled: flags.smsChannelInbound(),
      credentialsConfigured: Boolean(readEnv('TWILIO_ACCOUNT_SID')?.trim() && readEnv('TWILIO_AUTH_TOKEN')?.trim()),
      senders,
      defaultSender: defaultSmsSender(runtimeEnv()),
      allowedUrlDomains: configuredSmsAllowedUrlDomains(runtimeEnv()),
      helpContact: readEnv('SMS_HELP_CONTACT')?.trim() || null,
      wording: { version: SMS_CONSENT_WORDING_V1.version, text: SMS_CONSENT_WORDING_V1.text },
    };
  },
});

export const listConsentedContacts = adminQuery({
  args: {
    status: v.optional(v.union(v.literal('opted_in'), v.literal('opted_out'), v.literal('all'))),
    search: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    if (!(await canAccessResortDesk(ctx, 'chats'))) refuse('not_authorized', 'Chat desk access required');
    const status = args.status ?? 'opted_in';
    const consents = status === 'all'
      ? await ctx.db.query('smsConsents').withIndex('by_updatedAt').order('desc').take(CONSENT_LIST_LIMIT)
      : await ctx.db
          .query('smsConsents')
          .withIndex('by_status_and_updatedAt', (q) => q.eq('status', status))
          .order('desc')
          .take(CONSENT_LIST_LIMIT);
    const rows = await withoutErasing(ctx, consents, (row) => row.customerId);

    const query = args.search?.trim().toLowerCase() ?? '';
    const digitsQuery = query.replace(/\D/g, '');
    const configured = configuredSmsSenders(runtimeEnv());

    const filtered = query
      ? rows.filter((row) => {
          if (row.phoneE164.toLowerCase().includes(query)) return true;
          if (digitsQuery.length >= 3 && row.phoneE164.replace(/\D/g, '').includes(digitsQuery)) return true;
          if (row.guestName?.toLowerCase().includes(query)) return true;
          if (row.accountAddress.toLowerCase().includes(query)) return true;
          return false;
        })
      : rows;

    return await Promise.all(
      filtered.map(async (row) => {
        const ref = await ctx.db
          .query('staffChannelRefs')
          .withIndex('by_channel_and_refKey', (q) =>
            q.eq('channel', 'sms').eq('refKey', smsThreadRefKey(row.phoneE164, row.accountAddress)),
          )
          .first();
        return {
          _id: row._id,
          accountAddress: row.accountAddress,
          phoneE164: row.phoneE164,
          status: row.status,
          source: row.source,
          wordingVersion: row.wordingVersion ?? null,
          guestName: row.guestName ?? null,
          customerId: row.customerId ?? null,
          recordedBy: row.recordedBy ?? null,
          createdAt: row.createdAt,
          updatedAt: row.updatedAt,
          senderCapability: smsSenderCapability(row.accountAddress, runtimeEnv()),
          senderConfigured: configured.includes(row.accountAddress),
          existingSessionId: ref?.sessionId ?? null,
        };
      }),
    );
  },
});

export const recordSmsConsent = adminMutation({
  args: {
    phone: v.string(),
    accountAddress: v.string(),
    status: smsConsentStatusValidator,
    source: smsConsentRecordSourceValidator,
    wordingVersion: v.optional(v.string()),
    guestName: v.optional(v.string()),
    customerId: v.optional(v.id('customers')),
    propertyId: v.optional(v.id('properties')),
    sessionId: v.optional(v.id('conversations')),
  },
  handler: async (ctx, args) => {
    if (!(await canAccessResortDesk(ctx, 'chats'))) refuse('not_authorized', 'Chat desk access required');
    const phoneE164 = normalizeSmsDestination(args.phone);
    if (!phoneE164) {
      refuse('refused', 'Enter a valid phone number (Thai local or international E.164).');
    }
    const accountAddress = args.accountAddress.trim();
    if (!accountAddress) {
      refuse('refused', 'Choose a configured resort SMS sender.');
    }
    if (args.status === 'opted_in') {
      if (!configuredSmsSenders(runtimeEnv()).includes(accountAddress)) {
        refuse('refused', 'This SMS sender is not configured for this resort.');
      }
      if (args.source === 'staff_opt_out') {
        refuse('refused', 'Choose how the guest gave SMS permission.');
      }
      if (args.wordingVersion !== SMS_CONSENT_WORDING_V1.version) {
        refuse('refused', 'Confirm the current SMS consent wording before recording permission.');
      }
    }
    if (args.customerId) {
      const customer = await ctx.db.get(args.customerId);
      if (!customer || customer.mergedInto) {
        refuse('refused', 'Selected customer profile is not available.');
      }
    }
    let resolvedPropertyId = args.propertyId;
    if (args.sessionId) {
      const session = await ctx.db.get(args.sessionId);
      if (!session || session.channel !== 'sms') {
        refuse('refused', 'Selected conversation is not an SMS conversation.');
      }
      if (session.visitorPhone !== phoneE164 || session.staffChannelAddress !== accountAddress) {
        refuse('refused', 'SMS consent must match the conversation E.164 phone number and resort sender.');
      }
      if (args.propertyId && session.propertyId && args.propertyId !== session.propertyId) {
        refuse('refused', 'SMS consent property does not match the conversation property.');
      }
      resolvedPropertyId = args.propertyId ?? session.propertyId;
    }

    const { consentId, snapshot, before } = await upsertSmsConsentRow(ctx, {
      accountAddress,
      phoneE164,
      status: args.status,
      source: args.source,
      ...(args.status === 'opted_in' ? { wordingVersion: args.wordingVersion } : {}),
      ...(args.guestName ? { guestName: args.guestName } : {}),
      ...(args.customerId ? { customerId: args.customerId } : {}),
      ...(resolvedPropertyId ? { propertyId: resolvedPropertyId } : {}),
      recordedBy: ctx.admin.email,
    });

    await appendRecordHistory(ctx, {
      entityType: 'smsConsent',
      entityId: consentId,
      actor: ctx.admin.email,
      kind: args.status === 'opted_in' ? 'opted_in' : 'opted_out',
      before: before ? { status: before.status, source: before.source, phoneE164: before.phoneE164, accountAddress: before.accountAddress } : null,
      after: { status: args.status, source: args.source, phoneE164, accountAddress, ...(args.wordingVersion ? { wordingVersion: args.wordingVersion } : {}) },
    });

    return { consentId, phoneE164, accountAddress, consent: snapshot };
  },
});

/** Opens or creates a staff-owned SMS conversation for a contact with recorded per-resort SMS opt-in. */
export const startSmsFollowUp = adminMutation({
  args: { consentId: v.id('smsConsents') },
  handler: async (ctx, { consentId }) => {
    if (!(await canAccessResortDesk(ctx, 'chats'))) refuse('not_authorized', 'Chat desk access required');
    const consent = await ctx.db.get(consentId);
    if (!consent) refuse('not_found', 'SMS consent record not found.');
    if (consent.status !== 'opted_in') {
      refuse('refused', 'This guest opted out of SMS messages. Record new permission before starting a follow-up.');
    }
    const phoneE164 = normalizeSmsDestination(consent.phoneE164);
    if (!phoneE164 || phoneE164 !== consent.phoneE164) {
      refuse('refused', 'Recorded SMS consent does not have a valid E.164 destination.');
    }
    if (!configuredSmsSenders(runtimeEnv()).includes(consent.accountAddress)) {
      refuse('refused', 'This resort SMS sender is no longer configured.');
    }

    const snapshot = toConversationSmsConsent(consent);
    const existing = await findSmsThread(ctx, phoneE164, consent.accountAddress);
    if (existing) {
      await ctx.db.patch(existing._id, {
        smsConsent: snapshot,
        aiPaused: true,
        adminStatus: undefined,
        resolvedAt: undefined,
        archivedAt: undefined,
        assignedAdminEmail: existing.assignedAdminEmail ?? ctx.admin.email,
        ...(consent.guestName && !existing.visitorName ? { visitorName: consent.guestName } : {}),
        ...(consent.customerId && !existing.customerId ? { customerId: consent.customerId } : {}),
        ...(consent.propertyId && !existing.propertyId ? { propertyId: consent.propertyId } : {}),
      });
      return { sessionId: existing._id, created: false as const };
    }

    const now = Date.now();
    const fields = {
      channel: 'sms' as const,
      visitorId: `sms:${phoneE164}`,
      staffChannelAddress: consent.accountAddress,
      visitorPhone: phoneE164,
      visitorContactHandle: phoneE164,
      ...(consent.guestName ? { visitorName: consent.guestName } : {}),
    };
    const sessionId = await ctx.db.insert('conversations', {
      ...initialInboxProjection(now),
      ...fields,
      ...(consent.customerId ? { customerId: consent.customerId } : {}),
      ...(consent.propertyId ? { propertyId: consent.propertyId } : {}),
      smsConsent: snapshot,
      aiPaused: true,
      inboxState: 'needs_staff',
      inboxReason: 'staff_reply',
      assignedAdminEmail: ctx.admin.email,
      lastSeenAt: now,
      createdAt: now,
      messageCount: 0,
      adminSortAt: now,
      adminSearchText: buildAdminSearchText(fields),
    });
    await ensureSmsThreadRef(ctx, phoneE164, consent.accountAddress, sessionId);
    return { sessionId, created: true as const };
  },
});
