/** The first transaction of a look, of an erasing, and of looking again afterwards. */
import { forgetLine } from '../../../notifications/model';
import type { Doc, Id } from '../../../_generated/dataModel';
import type { MutationCtx } from '../../../_generated/server';
import { sha256 } from '../../../shared/displayTokens';
import { DAY_MS } from '../../../shared/time';
import { refuse } from '../../../shared/refuse';
import { stopLinks } from '../health';
import { hasRoom, TOO_MANY } from './before';
import { closedChat, rememberChat } from './echoes';
import { ERASED_NAME } from './identity';
import type { Row } from './paths';
import { restart } from './restart';
import { ERASURE_STAGES } from './rules';

/** A look may be used this long. */
export const LOOK_MS = DAY_MS;
/** Rows of one kind per profile closed here. The rest are closed as the job gets to them. */
const RECENT = 200;

type Job = Doc<'careErasureJobs'>;

/** What a look read off the profiles, as one hash: any edit or merge since gives another. */
export const seenNow = (profiles: readonly Doc<'customers'>[]) =>
  sha256(JSON.stringify(profiles.map(profile => [profile._id, profile.revision ?? 0, profile.name, profile.phone ?? null, profile.email ?? null])));

export const isOld = (job: Pick<Job, 'lookedAt' | 'identity'>, now = Date.now()) => !job.identity || job.lookedAt < now - LOOK_MS;

/** Starts a look, or another one over the same list. It changes nothing but the list. */
export async function beginLook(ctx: MutationCtx, profiles: Doc<'customers'>[], job: Job | null, by: string) {
  const now = Date.now(), customerIds = profiles.map(profile => profile._id);
  const fresh = {
    customerId: customerIds[0], customerIds, phase: 'look' as const, status: 'running' as const, stage: ERASURE_STAGES.look[0], cursor: null,
    identity: undefined, seen: await seenNow(profiles), lookedAt: now, cut: undefined, unsearched: [], error: undefined, requestedBy: by, updatedAt: now,
  };
  const id = job?._id ?? await ctx.db.insert('careErasureJobs', { ...fresh, removed: 0, run: 0, look: 0, lines: { named: 0, other: 0 }, operationKey: '', startedAt: now });
  await ctx.db.patch(id, { ...fresh, look: (job?.look ?? 0) + 1 });
  await restart(ctx, (await ctx.db.get(id))!);
}

/** A booking or appointment form opened before this can no longer save, and links sent before stop opening. */
async function closeForms(ctx: MutationCtx, customerId: Id<'customers'>) {
  const bookings = await ctx.db.query('bookings').withIndex('by_customerId_and_checkIn', q => q.eq('customerId', customerId)).order('desc').take(RECENT);
  const appointments = await ctx.db.query('appointments').withIndex('by_attendeeId_and_start', q => q.eq('attendeeId', customerId)).order('desc').take(RECENT);
  for (const row of [...bookings, ...appointments]) {
    await ctx.db.patch(row._id, { revision: (row.revision ?? 0) + 1, ...(row.accessToken === undefined ? {} : { accessToken: `erased-${row._id}` }) });
  }
}

/** Nobody gets back into the chats that are theirs, and nothing more is sent into them. */
async function closeChats(ctx: MutationCtx, customerId: Id<'customers'>, chats: Set<string>) {
  for (const chat of await ctx.db.query('conversations').withIndex('by_customerId_and_createdAt', q => q.eq('customerId', customerId)).order('desc').take(RECENT)) {
    rememberChat(chats, chat as unknown as Row);
    // Read before it is cleared: the LINE id is not kept among the stops either.
    if (chat.channel === 'line' && chat.channelRecipientId) await forgetLine(ctx, chat.channelRecipientId);
    await ctx.db.patch(chat._id, { ...closedChat(chat._id), guestTokenHash: undefined, channelRecipientId: undefined });
  }
}

/**
 * From the end of this transaction the profile is blank, the person's sign-in, links and chats are closed,
 * an old open form can't save, and nothing new can be written to them. The job keeps the words it needs.
 */
export async function beginErasing(ctx: MutationCtx, profiles: Doc<'customers'>[], job: Job, by: string, operationKey: string) {
  const now = Date.now(), customerIds = profiles.map(profile => profile._id), chats = new Set<string>();
  await stopLinks(ctx, customerIds);
  for (const id of customerIds) {
    // Refusing undoes what this transaction did so far.
    if (!await hasRoom(ctx)) refuse('refused', TOO_MANY);
    for (const account of await ctx.db.query('guestAccounts').withIndex('by_customerId', q => q.eq('customerId', id)).take(RECENT)) await ctx.db.delete(account._id);
    await closeChats(ctx, id, chats);
    await closeForms(ctx, id);
  }
  for (const profile of profiles) {
    await ctx.db.patch(profile._id, {
      name: ERASED_NAME, phone: undefined, phoneDigits: undefined, phoneLast4: undefined, email: undefined, emailNormalized: undefined,
      notes: undefined, birthday: undefined, anniversary: undefined, mergeReason: undefined,
      erasingAt: now, erasedAt: now, archivedAt: profile.archivedAt ?? now, updatedAt: now, revision: (profile.revision ?? 0) + 1,
    });
  }
  await ctx.db.patch(job._id, { customerIds, startedAt: now, seen: undefined, chats: [...chats] });
  await goOver(ctx, job, by, operationKey, true);
}

/** Goes over an erased person's rows again: what was linked since goes, and with `ticked` the chats, leads and consents ticked since. */
export async function goOver(ctx: MutationCtx, job: Job, by: string, operationKey: string, ticked: boolean) {
  const [first, , next] = ERASURE_STAGES.erase, now = Date.now();
  await ctx.db.patch(job._id, {
    phase: 'erase', stage: ticked ? first : next, cursor: null, removed: 0, look: job.look + 1, error: undefined, completedAt: undefined, requestedBy: by, operationKey, updatedAt: now,
  });
  await restart(ctx, (await ctx.db.get(job._id))!);
}
