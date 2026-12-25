/** The owner's list: what a look found, kept as ids and reasons. Names and dates are read off the rows when it is shown. */
import type { Doc, Id, TableNames } from '../../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../../_generated/server';
import { resortDayRange } from '../../../shared/time';
import type { ErasureKind, ErasureReason } from '../../validators';
import { toCome } from './before';
import { KINDS, markOf, REASONS, searched, WHOLE, type Found } from './find';
import { ERASED_NAME, finder } from './identity';
import { parts, strings, valuesAt, type Row } from './paths';
import { contactOf, rowOf, ruleOf, whose, type Subject } from './whose';

type Job = Doc<'careErasureJobs'>;
export type Line = Doc<'careErasureFinds'>;

/** Lines one list holds. A common name must not crowd out what was found by a number. */
const NAMED_LINES = 500;
const OTHER_LINES = 2000;
export const ALL_LINES = NAMED_LINES + OTHER_LINES;
export const DONE_PLACE = 1000;
const placeOf = (kind: ErasureKind, reason: ErasureReason) => KINDS.indexOf(kind) * 10 + REASONS.indexOf(reason);
const share = (reason: ErasureReason) => reason === 'sameName' ? 'named' as const : 'other' as const;

export const lineFor = (ctx: QueryCtx, jobId: Id<'careErasureJobs'>, rowId: string) =>
  ctx.db.query('careErasureFinds').withIndex('by_jobId_and_rowId', q => q.eq('jobId', jobId).eq('rowId', rowId)).unique();

const same = (line: Line, next: Partial<Line>) => Object.entries(next).every(([key, value]) => line[key as keyof Line] === value);

/** Puts what was found on the list, or refreshes its line. `job` is this step's own copy. */
export async function putLine(ctx: MutationCtx, subject: Subject, job: Job, found: Found) {
  const line = await lineFor(ctx, job._id, found.row._id);
  const mark = await markOf(ctx, subject, found.table, found.row), look = job.look, ahead = toCome(found.table, found.row) || undefined;
  if (!line) {
    const group = share(found.reason);
    if (job.lines[group] >= (group === 'named' ? NAMED_LINES : OTHER_LINES)) { job.cut = true; return; }
    job.lines = { ...job.lines, [group]: job.lines[group] + 1 };
    await ctx.db.insert('careErasureFinds', {
      jobId: job._id, table: found.table, rowId: found.row._id, kind: found.kind, reason: found.reason, state: 'open', mark, look, place: placeOf(found.kind, found.reason),
      ...(ahead ? { ahead } : {}), ...(job.phase === 'erase' ? { late: true } : {}),
    });
    return;
  }
  // Two rows of one chat or stay may each say something: the strongest reason stands.
  const met = line.look === look;
  const reason = met && REASONS.indexOf(line.reason) < REASONS.indexOf(found.reason) ? line.reason : found.reason;
  const kind = met && line.kind === 'chat' ? 'chat' : found.kind;
  const fresh = line.state === 'done';
  const moved = job.phase === 'look' && line.state === 'ticked' && line.mark !== mark;
  const next: Partial<Line> = {
    mark, look, reason, kind, ahead, place: placeOf(kind, reason),
    ...(moved || fresh ? { state: 'open' as const } : {}),
    // Something of theirs came to a record that was already dealt with.
    ...(fresh ? { late: true } : {}),
    ...(moved ? { changed: true } : job.phase === 'look' && !met ? { changed: undefined } : {}),
  };
  if (share(line.reason) !== share(reason)) job.lines = { ...job.lines, [share(line.reason)]: job.lines[share(line.reason)] - 1, [share(reason)]: job.lines[share(reason)] + 1 };
  if (!same(line, next)) await ctx.db.patch(line._id, next);
}

export async function dropLine(ctx: MutationCtx, job: Pick<Job, 'lines'>, line: Line) {
  job.lines = { ...job.lines, [share(line.reason)]: Math.max(0, job.lines[share(line.reason)] - 1) };
  await ctx.db.delete(line._id);
}
/** The hash goes with the words it was made of: nobody can try numbers against it afterwards. */
export const doneLine = (ctx: MutationCtx, line: Line) => ctx.db.patch(line._id, { state: 'done', place: DONE_PLACE, changed: undefined, mark: '' });
/** The row is not what was looked at any more, so it is left alone and the owner is told. */
export const changedLine = (ctx: MutationCtx, line: Line) => ctx.db.patch(line._id, { state: 'open', changed: true, mark: '' });

/**
 * A line this look didn't meet again. An unchanged row keeps its line, whatever the search says now; a
 * changed one no longer mentions the person, unless there are no words left to tell by: then the owner is told.
 */
export async function recheck(ctx: MutationCtx, subject: Subject, job: Job, line: Line) {
  if (line.state === 'done') return;
  const table = line.table as TableNames, row = await rowOf(ctx, subject, table, line.rowId);
  if (!row) return dropLine(ctx, job, line);
  if (line.look === job.look) return;
  if (await markOf(ctx, subject, table, row) !== line.mark) {
    // Ticked, and then left alone because it had changed: the owner hears about that too.
    if (job.identity && !(job.phase === 'erase' && line.changed)) return dropLine(ctx, job, line);
    if (!line.changed) await changedLine(ctx, line);
    return;
  }
  // It was theirs by a number the look no longer goes by: it stays, but nobody ticks it along.
  if (job.phase === 'look' && line.reason === 'numberNow') await ctx.db.patch(line._id, { reason: 'numberBefore', state: 'open', place: placeOf(line.kind, 'numberBefore') });
}

// ---------------------------------------------------------------- showing it

/** Where the owner can look at a row; the list page of its kind when it has no page of its own. */
function pageFor(table: string, row: Row): string | null {
  const at = (key: string) => typeof row[key] === 'string' ? row[key] as string : undefined;
  const id = row._id;
  const booking = table === 'bookings' ? id : at('bookingId');
  if (booking) return `/admin/hotel?booking=${booking}`;
  const appointment = table === 'appointments' ? id : at('appointmentId');
  if (appointment) return `/admin/staff/calendar?${typeof row.start === 'number' ? `date=${resortDayRange(row.start).date}&` : ''}appointment=${appointment}`;
  const order = table === 'orders' ? id : at('orderId');
  if (order) return `/admin/checkout?order=${order}`;
  const chat = table === 'conversations' ? id : at('sessionId');
  if (chat) return `/admin/chats?session=${chat}`;
  const customer = table === 'customers' ? id : at('customerId');
  if (customer) return `/admin/customers/${customer}`;
  const list: [RegExp, string][] = [
    [/^leads$/, '/admin/leads'], [/^(businessFacts|chatUnknown)/, '/admin/questions'], [/^(suppl|purchase)/, '/admin/stock/purchasing'], [/^stock/, '/admin/stock/activity'],
    [/^(staff(Days|TimeOff)|roster)/, '/admin/staff/calendar'], [/^staff(Assistant|Task)/, '/admin/ask-ai'], [/^guestTransfer/, '/admin/transfers'],
    [/^marketingCampaigns$/, '/admin/marketing/campaigns'], [/^(marketingAffiliates|affiliate)/, '/admin/marketing/affiliates'], [/^branches$/, '/admin/settings?tab=branches'],
  ];
  return list.find(([pattern]) => pattern.test(table))?.[1] ?? null;
}

/** Records only the system keeps: they have no page, so the line itself says what they are. */
const KEPT_AS: Partial<Record<TableNames, string>> = {
  channelEvents: 'Message log entry', providerMessages: 'Message log entry', recordChanges: 'History entry', dateBlocks: 'Blocked dates', tills: 'Till setting', commerceSettings: 'Stock cost setting',
  stayGatewayEvents: 'Online payment log entry', stripeCaptureReviews: 'Card payment check', serviceStripeCaptureReviews: 'Card payment check',
  commerceAdjustments: 'Credit or package change', commissionSourceRules: 'Commission change', payChangeRequests: 'Staff level request',
};
/** "stockTransfers" → "Stock transfers": what a record without a page of its own is called. */
const called = (table: string) => KEPT_AS[table as TableNames] ?? table.replace(/([A-Z])/g, ' $1').toLowerCase().replace(/^./, letter => letter.toUpperCase());

/** One line as the owner reads it. Once the erasing began it says no names, and quotes nothing. */
export async function showLine(ctx: QueryCtx, subject: Subject, job: Job, line: Line) {
  const table = line.table as TableNames, row = await rowOf(ctx, subject, table, line.rowId);
  const shown = {
    id: line._id, kind: line.kind, reason: line.reason, ticked: line.state === 'ticked', changed: line.changed === true, late: line.late === true,
    canTick: job.phase === 'look' || WHOLE.includes(line.kind), gone: !row,
    what: line.kind === 'note' && table !== 'conversations' ? called(table) : table === 'conversations' && row ? String(row.channel) : null,
    href: null as string | null, date: null as number | string | null, name: null as string | null, owner: null as string | null, around: null as string | null,
  };
  if (!row) return shown;
  const occupant = table === 'occupantRegistrations' ? await rowOf(ctx, subject, 'stayingGuests', row.occupantId) : null;
  const at = (key: string) => row[key] as number | string | undefined;
  Object.assign(shown, { href: pageFor(table, occupant ?? row), date: at('checkIn') ?? at('start') ?? at('paidAt') ?? at('createdAt') ?? row._creationTime });
  if (job.phase !== 'look') return shown;
  const { name, phones, emails } = contactOf(row, ruleOf(table).contacts?.[0] ?? {});
  const written = table === 'occupantRegistrations' ? strings((row as unknown as Doc<'occupantRegistrations'>).answers).slice(0, 2).join(' ') : at('guestName') ?? at('name') ?? at('phoneE164') ?? at('email');
  shown.name = String(name ?? phones[0] ?? emails[0] ?? written ?? '').slice(0, 120) || null;
  const owner = await whose(ctx, subject, table, row);
  const profile = owner.is === 'other' && table !== 'customers' ? await rowOf(ctx, subject, 'customers', owner.customerId) : null;
  shown.owner = profile && profile.name !== ERASED_NAME ? String(profile.name) : null;
  if (line.kind === 'note' && table !== 'conversations' || line.kind === 'customer') {
    const find = job.identity ? finder(job.identity) : null;
    shown.around = searched(table, row).flatMap(path => strings(valuesAt(row, parts(path)))).map(text => find?.around(text) ?? null).find(text => text !== null) ?? null;
  }
  return shown;
}
