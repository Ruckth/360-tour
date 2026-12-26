import { paginationOptsValidator, type PaginationOptions } from 'convex/server';
import { v } from 'convex/values';
import { mergedStream } from 'convex-helpers/server/stream';
import type { Doc, Id } from '../_generated/dataModel';
import { canCustomer, customerFeatureOn, customerMutation, customerQuery, type CustomerActor, type MutationCtx, type QueryCtx } from '../auth/model';
import { appendRecordHistory } from '../audit/model';
import { streams } from '../lib/streams';
import { allowedTypes, BIN_DAYS, FILE_NAME_MAX, fileSensitivity, MAX_FILE_BYTES, seeFileNeeds, TICKET_MINUTES } from '../shared/customerFiles';
import { randomSecret, sha256 } from '../shared/displayTokens';
import { looksLikePhone, maskContact, phoneLookupDigits } from '../shared/phone';
import { refuse } from '../shared/refuse';
import { DAY_MS } from '../shared/time';
import { hasCareRead } from './private/careReads';
import { canAddFile, canSeeFile, fileUse, isHealthFile, refuseFile } from './private/fileRules';
import { healthOpen } from './private/gate';
import { staffNames } from './private/staffNames';
import { assertSeenBooking, readVisitSource } from './private/visits';
import { requireCustomerSubject } from './model';
import { recordCareRead, requireCareRead } from './private/careReads';
import { requireRowSubject } from './private/customerSubject';
import { fileAngle, fileKind, fileMark, filePurpose, fileType } from './validators';

/**
 * Photos and files. Part C owns this file. A storage id or public address is never in an answer: the page
 * fetches `/api/customer-file/<id>?size=thumb|full` with the person's token, which checks again. The customer
 * of a file always comes from its row (requireRowSubject), then consent, sensitivity and the bin. Photos are
 * in an answer only after `open` ran today (requireCareRead with 'photos'); health files after
 * visits/health:open, and are left out until then.
 */

const fileView = v.object({
  id: v.id('customerFiles'), name: v.union(v.null(), v.string()), kind: fileKind, area: v.string(), contentType: fileType, size: v.number(), angle: v.union(v.null(), fileAngle),
  takenAt: v.number(), takenBy: v.string(), marks: v.array(fileMark), /** The photo a drawn-on copy was made from. */ originalId: v.union(v.null(), v.id('customerFiles')), hasThumb: v.boolean(), deletedAt: v.union(v.null(), v.number()),
  canDelete: v.boolean(), /** May correct it and draw on it: the right to add this kind. */ canChange: v.boolean(), /** The switches that open it. */ needs: v.array(v.string()), /** A plain paper this person may hand out. Never a photo or a health paper. */ canShare: v.boolean(), revision: v.number(),
});
const change = { fileId: v.id('customerFiles'), expectedRevision: v.number() };
const changed = v.object({ revision: v.number() });
const STALE = 'Someone else changed this file. Look at it again.';

/** A drawn-on copy shares its stored bytes with the photo it was drawn on, which has no marks field. */
async function originalOf(ctx: QueryCtx, file: Doc<'customerFiles'>) {
  if (file.marks === undefined) return null;
  const sharing = await ctx.db.query('customerFiles').withIndex('by_storageId', q => q.eq('storageId', file.storageId)).take(50);
  return sharing.find(row => row.marks === undefined && row.customerId === file.customerId)?._id ?? null;
}

async function views(ctx: QueryCtx, actor: CustomerActor, files: Doc<'customerFiles'>[]) {
  const name = staffNames(ctx);
  return Promise.all(files.map(async file => ({
    id: file._id, name: file.name ?? null, kind: file.kind, area: file.area, contentType: file.contentType, size: file.size, angle: file.angle ?? null,
    takenAt: file.takenAt, takenBy: await name(file.takenBy), marks: file.marks ?? [], originalId: await originalOf(ctx, file), hasThumb: !!file.thumbStorageId, deletedAt: file.deletedAt ?? null,
    canDelete: actor.permissions.includes('del') && file.kind !== 'signature' && file.deletedAt === undefined,
    canShare: actor.permissions.includes('book') && file.kind === 'document' && file.sensitivity === 'plain' && file.deletedAt === undefined,
    canChange: file.kind !== 'signature' && file.deletedAt === undefined && canAddFile(actor, file, true), needs: seeFileNeeds(file.kind, file.sensitivity),
    revision: file.revision,
  })));
}

type Look = { kind?: Doc<'customerFiles'>['kind']; area?: string; search?: string; bin: boolean; order: 'newest' | 'oldest' };
/** One page of the files this person may see; what is hidden is not counted. The caller has checked the customer. */
async function listFiles(ctx: QueryCtx, actor: CustomerActor, customerIds: readonly Id<'customers'>[], args: Look, paginationOpts: PaginationOptions) {
  const { numItems } = paginationOpts;
  if (!Number.isInteger(numItems) || numItems < 1 || numItems > 100) refuse('refused', 'Page size must be 1–100');
  if (args.bin && !actor.permissions.includes('del')) refuse('not_authorized', 'Not authorized');
  const photos = (args.kind === undefined || args.kind === 'photo') && actor.permissions.includes('photoSee'), health = actor.permissions.includes('healthSee');
  const [healthRead, agreed] = await Promise.all([
    health && hasCareRead(ctx, actor, customerIds, 'health'), health && healthOpen(ctx, customerIds),
    // Whenever photos can be in the answer.
    photos && requireCareRead(ctx, actor, customerIds, 'photos'),
  ]);
  const consented = healthRead && !!agreed;
  const words = args.search?.trim().toLowerCase().slice(0, FILE_NAME_MAX);
  const visible = (file: Doc<'customerFiles'>) => (args.kind === undefined || file.kind === args.kind)
    && (args.area === undefined || file.area === args.area) && (!words || !!file.name?.toLowerCase().includes(words)) && canSeeFile(actor, file, consented);
  const direction = args.order === 'newest' ? 'desc' as const : 'asc' as const;

  const db = streams(ctx.db);
  const shelves = customerIds.map(id => args.bin
    ? db.query('customerFiles').withIndex('by_customerId_and_deletedAt_and_takenAt', q => q.eq('customerId', id).gt('deletedAt', 0)).order(direction)
    : args.kind !== undefined
      ? db.query('customerFiles').withIndex('by_customerId_and_deletedAt_and_kind_and_takenAt', q => q.eq('customerId', id).eq('deletedAt', undefined).eq('kind', args.kind!)).order(direction)
      : args.area !== undefined
        ? db.query('customerFiles').withIndex('by_customerId_and_deletedAt_and_area_and_takenAt', q => q.eq('customerId', id).eq('deletedAt', undefined).eq('area', args.area!)).order(direction)
        : db.query('customerFiles').withIndex('by_customerId_and_deletedAt_and_takenAt', q => q.eq('customerId', id).eq('deletedAt', undefined)).order(direction));
  const page = await mergedStream(shelves, args.bin ? ['deletedAt', 'takenAt'] : ['takenAt'])
    .filterWith(async file => visible(file))
    .paginate({ ...paginationOpts, maximumRowsRead: 500 });
  return { ...page, page: await views(ctx, actor, page.page) };
}

/**
 * Records that this person opened this customer's photos today, and with `health` their health papers too, when
 * they may. It answers with the newest files of `first`, so what was opened shows without asking again.
 */
export const open = customerMutation({
  permission: 'photoSee',
  args: {
    customerId: v.id('customers'), health: v.optional(v.boolean()),
    first: v.optional(v.object({ kind: v.optional(fileKind), area: v.optional(v.string()), limit: v.number() })),
  },
  returns: v.array(fileView),
  handler: async (ctx, { customerId, health, first }) => {
    const { actor, customer, customerIds } = await requireCustomerSubject(ctx, 'photoSee', customerId);
    await recordCareRead(ctx, actor, customer._id, 'photos');
    if (health && canCustomer(actor, 'healthSee') && customerFeatureOn('health')) await recordCareRead(ctx, actor, customer._id, 'health');
    if (!first) return [];
    return (await listFiles(ctx, actor, customerIds, { ...first, bin: false, order: 'newest' }, { numItems: first.limit, cursor: null })).page;
  },
});

const listResult = v.object({
  page: v.array(fileView), isDone: v.boolean(), continueCursor: v.string(),
  splitCursor: v.optional(v.union(v.string(), v.null())), pageStatus: v.optional(v.union(v.literal('SplitRecommended'), v.literal('SplitRequired'), v.null())),
});
/** Only files this person may see; what is hidden is not counted. `bin` needs `del`. */
export const list = customerQuery({
  permission: 'any',
  args: {
    customerId: v.id('customers'), kind: v.optional(fileKind), area: v.optional(v.string()), /** Words of the file's name. */ search: v.optional(v.string()), bin: v.boolean(),
    order: v.union(v.literal('newest'), v.literal('oldest')), paginationOpts: paginationOptsValidator,
  },
  returns: listResult,
  handler: async (ctx, args) => {
    const { actor, customerIds } = await requireCustomerSubject(ctx, 'any', args.customerId);
    return listFiles(ctx, actor, customerIds, args, args.paginationOpts);
  },
});

/** A device's clock may be a day ahead. */
function checkTakenAt(at: number) {
  if (!Number.isFinite(at) || at < Date.parse('2000-01-01') || at > Date.now() + DAY_MS) refuse('refused', 'Check the date.');
}

/** Unused tickets one person may hold for one customer: a batch of photos, not a flood. */
const OPEN_TICKETS = 40;

const beginUploadResult = v.object({ ticket: v.string(), expiresAt: v.number(), maxBytes: v.number() });
/** A single-use upload ticket for this person, customer and purpose. Photos need `photoAdd`, signatures `forms`, results `healthAdd`. */
export const beginUpload = customerMutation({
  permission: 'any',
  args: { customerId: v.id('customers'), purpose: filePurpose, takenAt: v.number(), /** The staff email of whoever took it, when the device kept it waiting. */ takenBy: v.optional(v.string()) },
  returns: beginUploadResult,
  handler: async (ctx, args) => {
    const { actor, customer, customerIds } = await requireCustomerSubject(ctx, 'any', args.customerId);
    const { purpose } = args;
    if (args.takenBy !== undefined && args.takenBy.trim().toLowerCase() !== actor.email.toLowerCase()) refuse('not_authorized', 'Someone else is signed in. This was not sent.');
    const sensitivity = fileSensitivity(purpose.kind, purpose.sensitivity);
    const consented = !isHealthFile(purpose) || !!await healthOpen(ctx, customerIds);
    if (!canAddFile(actor, purpose, consented)) {
      if (!consented && canAddFile(actor, purpose, true)) refuse('consent_needed', 'The customer has not agreed to keeping health records.');
      refuse('not_authorized', 'Not authorized');
    }
    const area = purpose.area.trim(), name = purpose.name?.trim();
    if (!area || area.length > 60 || name && name.length > FILE_NAME_MAX) refuse('refused', 'Give a shorter name.');
    const now = Date.now();
    checkTakenAt(args.takenAt);
    if (purpose.visit) {
      const source = await readVisitSource(ctx, purpose.visit);
      if (!source?.customerId || !customerIds.includes(source.customerId)) refuse('visit_changed', 'This visit is not this customer\'s. Open it again.');
      assertSeenBooking(source, purpose.booking);
    }
    const recent = await ctx.db.query('customerFileTickets').withIndex('by_customerId', q => q.eq('customerId', customer._id)).order('desc').take(200);
    if (recent.filter(row => row.actor === actor.email && row.usedAt === undefined && row.expiresAt > now).length >= OPEN_TICKETS) {
      refuse('too_many', 'Too many uploads at once. Wait a few minutes.');
    }
    const ticket = randomSecret();
    const expiresAt = now + TICKET_MINUTES * 60_000;
    const { visit, booking, angle } = purpose;
    await ctx.db.insert('customerFileTickets', {
      tokenHash: await sha256(ticket), actor: actor.email, customerId: customer._id,
      purpose: { kind: purpose.kind, area, sensitivity, ...(angle ? { angle } : {}), ...(visit ? { visit, booking } : {}), ...(name ? { name } : {}) },
      takenAt: args.takenAt, expiresAt, createdAt: now,
    });
    return { ticket, expiresAt, maxBytes: MAX_FILE_BYTES };
  },
});

/** The row, when this person may change it: their switch, the customer, and the file itself visible to them. */
async function fileToChange(ctx: MutationCtx, key: 'del' | 'any', fileId: Id<'customerFiles'>, { consentNeeded }: { consentNeeded: boolean }) {
  const file = await ctx.db.get(fileId);
  const subject = await requireRowSubject(ctx, key, file);
  const consented = !consentNeeded || !isHealthFile(file!) || !!await healthOpen(ctx, subject.customerIds);
  // A signature is evidence of what was agreed: never changed or removed here.
  if (!canSeeFile(subject.actor, file!, consented) || file!.kind === 'signature') refuseFile();
  return { ...subject, file: file! };
}
/** Changing what a file says or shows takes the right to add that kind, not only to see it. */
async function fileToCorrect(ctx: MutationCtx, fileId: Id<'customerFiles'>) {
  const found = await fileToChange(ctx, 'any', fileId, { consentNeeded: true });
  if (!canAddFile(found.actor, found.file, true)) refuseFile();
  return found;
}
/** Refuses while a record uses the file. */
async function requireUnused(ctx: MutationCtx, fileId: Id<'customerFiles'>) {
  const use = await fileUse(ctx, fileId);
  if (use) refuse('file_in_use', `This file is used by ${use}. Correct that record first.`);
}
const expect = (file: Doc<'customerFiles'>, revision: number) => { if (file.revision !== revision) refuse('file_changed', STALE); };
/** That something changed and who did it, never what. */
const history = (ctx: MutationCtx, file: Id<'customerFiles'>, actor: CustomerActor, kind: string, reason?: string) =>
  appendRecordHistory(ctx, { entityType: 'customerFile', entityId: file, actor: actor.email, kind, ...(reason ? { reason } : {}) });

/** Into the bin for 30 days. Never a signature. */
export const remove = customerMutation({
  permission: 'del', args: change, returns: changed,
  handler: async (ctx, args) => {
    const { actor, file } = await fileToChange(ctx, 'del', args.fileId, { consentNeeded: false });
    // A second tap changes nothing.
    if (file.deletedAt !== undefined) return { revision: file.revision };
    expect(file, args.expectedRevision);
    await requireUnused(ctx, file._id);
    await ctx.db.patch(file._id, { deletedAt: Date.now(), deletedBy: actor.email, revision: file.revision + 1 });
    await history(ctx, file._id, actor, 'removed');
    return { revision: file.revision + 1 };
  },
});

export const restore = customerMutation({
  permission: 'del', args: change, returns: changed,
  handler: async (ctx, args) => {
    const { actor, file } = await fileToChange(ctx, 'del', args.fileId, { consentNeeded: false });
    if (file.deletedAt === undefined) return { revision: file.revision };
    expect(file, args.expectedRevision);
    if (file.deletedAt <= Date.now() - BIN_DAYS * DAY_MS) refuseFile();
    await ctx.db.patch(file._id, { deletedAt: undefined, deletedBy: undefined, revision: file.revision + 1 });
    await history(ctx, file._id, actor, 'restored');
    return { revision: file.revision + 1 };
  },
});

const MARK_LIMIT = 60;
const POINT_LIMIT = 4000;
/**
 * Saves a drawing. The picture as taken is never changed: the first drawing makes a copy of it that shares
 * the stored bytes, and later drawings (or removing the lines) change that copy.
 */
export const mark = customerMutation({
  permission: 'any', args: { ...change, marks: v.array(fileMark) }, returns: v.object({ fileId: v.id('customerFiles'), revision: v.number() }),
  handler: async (ctx, args) => {
    const { actor, file } = await fileToCorrect(ctx, args.fileId);
    if (file.deletedAt !== undefined || !file.contentType.startsWith('image/')) refuseFile();
    expect(file, args.expectedRevision);
    const fraction = (value: number) => Number.isFinite(value) && value >= 0 && value <= 1;
    if (args.marks.length > MARK_LIMIT || args.marks.reduce((sum, item) => sum + item.points.length, 0) > POINT_LIMIT
      || args.marks.some(item => !/^#[0-9a-f]{6}$/i.test(item.color) || (item.text?.length ?? 0) > 80 || item.points.some(point => !fraction(point.x) || !fraction(point.y)))) {
      refuse('refused', 'That is too much to draw on one photo.');
    }
    if (file.marks === undefined) {
      if (!args.marks.length) return { fileId: file._id, revision: file.revision };
      // The copy gets its own id and creation time.
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { _id, _creationTime, ...original } = file;
      const copy = await ctx.db.insert('customerFiles', { ...original, marks: args.marks, uploadedAt: Date.now(), revision: 1 });
      await history(ctx, copy, actor, 'drawn');
      return { fileId: copy, revision: 1 };
    }
    await ctx.db.patch(file._id, { marks: args.marks, revision: file.revision + 1 });
    await history(ctx, file._id, actor, 'drawn');
    return { fileId: file._id, revision: file.revision + 1 };
  },
});

/**
 * Puts right a wrong date, angle, name, type or customer. The person needs the right to add the file as it
 * was and as it will be, and the other customer must be open to them too. A picture and its drawn copies
 * are of the same person and the same type, so those two change together.
 */
export const correct = customerMutation({
  permission: 'any',
  args: {
    ...change, takenAt: v.optional(v.number()), angle: v.optional(v.union(fileAngle, v.null())), customerId: v.optional(v.id('customers')),
    kind: v.optional(fileKind), name: v.optional(v.union(v.string(), v.null())), reason: v.string(),
  },
  returns: changed,
  handler: async (ctx, args) => {
    const { actor, file, customerIds } = await fileToCorrect(ctx, args.fileId);
    const target = args.customerId ? await requireCustomerSubject(ctx, 'any', args.customerId) : null;
    if (file.deletedAt !== undefined) refuseFile();
    expect(file, args.expectedRevision);
    if (!args.reason.trim()) refuse('refused', 'Say why.');
    if (args.takenAt !== undefined) checkTakenAt(args.takenAt);

    const kind = args.kind ?? file.kind;
    const retyped = kind !== file.kind;
    const next = { kind, sensitivity: retyped ? fileSensitivity(kind, file.sensitivity === 'care' ? 'care' : 'plain') : file.sensitivity };
    // A signature is made by signing, never by renaming another file.
    if (retyped && kind === 'signature' || !canAddFile(actor, next, true)) refuseFile();
    if (retyped && !allowedTypes(kind).includes(file.contentType)) refuse('refused', 'A PDF can\'t be a photo.');
    const moved = target && !customerIds.includes(target.customer._id) ? target : null;

    const sharing = (await ctx.db.query('customerFiles').withIndex('by_storageId', q => q.eq('storageId', file.storageId)).take(50))
      .filter(row => customerIds.includes(row.customerId));
    let consent: Doc<'healthConsents'> | null = null;
    if (moved || retyped) {
      for (const row of sharing) await requireUnused(ctx, row._id);
      if (isHealthFile(next)) {
        consent = await healthOpen(ctx, moved ? moved.customerIds : customerIds);
        if (!consent) refuse('consent_needed', `${moved ? 'That' : 'The'} customer has not agreed to keeping health records.`);
      }
    }
    // A photo's name can say something private: none is given to one, and a paper turned into a photo loses its own.
    const name = kind === 'photo' ? (retyped ? undefined : file.name) : args.name === undefined ? file.name : args.name?.trim() || undefined;
    if (name && name.length > FILE_NAME_MAX) refuse('refused', 'Give a shorter name.');
    const angle = kind !== 'photo' ? undefined : args.angle === undefined ? file.angle : args.angle ?? undefined;
    const takenAt = args.takenAt ?? file.takenAt;
    const changes = [
      ...(takenAt !== file.takenAt ? ['date'] : []),
      ...(angle !== file.angle && !retyped ? ['angle'] : []),
      ...(name !== file.name && !retyped ? ['name'] : []),
      ...(retyped ? ['type'] : []),
      ...(moved ? ['customer'] : []),
    ];
    if (!changes.length) return { revision: file.revision };
    // The visit belongs to the person it was, so it does not move with the file.
    const shared = {
      ...(retyped ? next : {}),
      ...(moved ? { customerId: moved.customer._id, visitId: undefined } : {}),
      ...(moved || retyped ? { consentId: consent?._id } : {}),
    };
    for (const row of sharing) {
      if (row._id === file._id) await ctx.db.patch(row._id, { ...shared, takenAt, angle, name, revision: row.revision + 1 });
      else if (moved || retyped) await ctx.db.patch(row._id, { ...shared, ...(retyped && kind === 'photo' ? { name: undefined } : {}), revision: row.revision + 1 });
    }
    // The typed reason could say something private, so history keeps only which fields changed.
    await history(ctx, file._id, actor, 'corrected', changes.join(', '));
    return { revision: file.revision + 1 };
  },
});

const target = v.object({ id: v.id('customers'), name: v.string(), /** Enough to tell two people apart: the end of a number, or a masked email. */ hint: v.string() });
/** Who a wrongly filed file could belong to. Only for people who may open any customer. */
export const moveTargets = customerQuery({
  permission: 'any',
  args: { customerId: v.id('customers'), query: v.string() },
  returns: v.array(target),
  handler: async (ctx, args) => {
    const { actor, customerIds } = await requireCustomerSubject(ctx, 'any', args.customerId);
    if (!actor.permissions.includes('openAll')) refuse('not_authorized', 'Not authorized');
    const raw = args.query.trim().slice(0, 200);
    if (raw.length < 2) return [];
    const found = [
      ...(await Promise.all((looksLikePhone(raw) ? phoneLookupDigits(raw) : []).map(digits =>
        ctx.db.query('customers').withIndex('by_phoneDigits_and_archivedAt', q => q.eq('phoneDigits', digits)).take(10)))).flat(),
      ...(raw.includes('@') ? await ctx.db.query('customers').withIndex('by_emailNormalized_and_archivedAt', q => q.eq('emailNormalized', raw.toLowerCase())).take(10) : []),
      ...await ctx.db.query('customers').withSearchIndex('search_name', q => q.search('name', raw)).take(10),
    ];
    return [...new Map(found.map(row => [row._id, row])).values()]
      .filter(row => !row.archivedAt && !row.mergedInto && row.erasingAt === undefined && !customerIds.includes(row._id))
      .slice(0, 10)
      .map(row => {
        const contact = maskContact(row.phone, row.email);
        return { id: row._id, name: row.name, hint: contact.kind === 'phone' ? `ends ${contact.last4}` : contact.kind === 'email' ? contact.masked : '' };
      });
  },
});

/** Who opened this customer's photos or health papers, and when last. For people who set the page up. */
export const openedBy = customerQuery({
  permission: 'setup',
  args: { fileId: v.id('customerFiles') },
  returns: v.array(v.object({ name: v.string(), at: v.number() })),
  handler: async (ctx, args) => {
    const file = await ctx.db.get(args.fileId);
    const { actor, customerIds } = await requireRowSubject(ctx, 'setup', file);
    if (file!.deletedAt !== undefined || !canSeeFile(actor, file!, !isHealthFile(file!) || !!await healthOpen(ctx, customerIds))) refuseFile();
    const what = isHealthFile(file!) ? 'health' : file!.kind === 'photo' ? 'photos' : null;
    if (!what) return [];
    const reads = (await Promise.all(customerIds.map(id => ctx.db.query('careReads').withIndex('by_customerId_and_lastAt', q => q.eq('customerId', id)).order('desc').take(100))))
      .flat().filter(row => row.what === what).sort((a, b) => b.lastAt - a.lastAt).slice(0, 10);
    const name = staffNames(ctx);
    return Promise.all(reads.map(async row => ({ name: await name(row.viewer), at: row.lastAt })));
  },
});
