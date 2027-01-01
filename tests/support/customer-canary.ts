import type { TestConvex } from 'convex-test';
import { makeFunctionReference, type SchemaDefinition } from 'convex/server';
import { convexToJson, type Value } from 'convex/values';
import type { Doc, Id } from '../../convex/_generated/dataModel';
import type { MutationCtx } from '../../convex/_generated/server';
import { remakeSource } from '../../convex/marketing/private/reportRows';
import schema from '../../convex/schema';
import type { StoredAccess } from '../../convex/shared/customerPermissions';
import { PROFIT_RULES, REPORT_RULES } from '../../convex/shared/reportSources';
import { resortTodayIso } from '../../convex/shared/time';
import { PRESET_ACTIVITIES, PRESET_FORMS } from '../../convex/shared/visitActivities';
import { voucherCodeMask } from '../../convex/shared/voucherCode';
import type { StockClock } from './stock-clock';
import { seedVisit } from './visit-seed';

/**
 * One customer who is not here today, with their data in every table that can hold any: a name, a phone
 * and an email, words about them and sums of money nobody else has. Whatever a function answers can then
 * be searched for them, however many tables lie between the question and the customer.
 */
export const CANARY = { name: 'Quill Away', phone: '+66 81 555 0199', digits: '66815550199', email: 'quill@away.example', words: 'quill words', guarded: 'quill guarded', money: 7654300 };
/** N: their name. C: a phone or email. E: only the end of it, to tell two people apart. W: words from them or about them. G: the answers only `care` opens. $: money. */
/** The code of the canary's gift voucher: whoever reads it can spend the voucher. */
export const GIFT_CODE = 'GV-QXAW-7K4M';

export type Mark = 'N' | 'C' | 'E' | 'W' | 'G' | '$';
const MARKS: readonly [Mark, RegExp][] = [['N', /Quill Away/], ['C', /555 ?0199|815550199|quill@away/], ['E', /(?<!555 ?)\b0199\b|\*@away/], ['W', /quill words/], ['G', /quill guarded/], ['$', /76[ ,.]?543|7,654,300/]];
/** Digits alone turn up by chance in ids and tokens, so for these two marks long unbroken runs and an address's token are left out first. */
const DIGITS_ONLY: readonly Mark[] = ['E', '$'];
const RANDOM_RUN = /(?<=[?&]token=)[\w.-]+|[\w-]{20,}/g;
/** Fields that hold a sum, whatever the number is. */
const SUM = /amount|price|total|spend|^due|due(Minor|Satang)?$|balance|^paid(?!At)|credit|^net|satang|revenue|refunded|collected|owed|deposit(?!PaidAt)|commission|payable|margin/i;

/** Where in an answer the canary shows, as `mark path`. `sums` also reports every other sum above zero. */
export function marksIn(value: unknown, sums = false, at = ''): string[] {
  if (Array.isArray(value)) return value.flatMap(item => marksIn(item, sums, `${at}[]`));
  if (value && typeof value === 'object') return Object.entries(value).flatMap(([key, item]) => marksIn(item, sums, `${at}.${key}`));
  const text = String(value), words = text.replace(RANDOM_RUN, ' ');
  const found = MARKS.filter(([mark, pattern]) => pattern.test(DIGITS_ONLY.includes(mark) ? words : text)).map(([mark]) => `${mark} ${at}`);
  return sums && !found.length && typeof value === 'number' && value > 0 && SUM.test(at.slice(at.lastIndexOf('.') + 1)) ? [`$ ${at}`] : found;
}

type Json = { type: string; value?: unknown; tableName?: string };
type Fields = Record<string, { fieldType: Json; optional: boolean }>;
export type Endpoint = { name: string; kind: 'query' | 'mutation' | 'action'; args: Json };
export type Ids = Record<string, string>;
type Modules = Record<string, () => Promise<unknown>>;

/** Every function a browser can call. */
export async function publicEndpoints(modules: Modules, root: string): Promise<Endpoint[]> {
  const found: Endpoint[] = [];
  for (const [path, load] of Object.entries(modules)) {
    const file = await load().catch(() => ({})) as Record<string, { isPublic?: true; isQuery?: true; isMutation?: true; exportArgs?: () => string } | undefined>;
    for (const [name, value] of Object.entries(file)) if (value?.isPublic && value.exportArgs) {
      found.push({ name: `${path.slice(root.length, -3)}:${name}`, kind: value.isQuery ? 'query' : value.isMutation ? 'mutation' : 'action', args: JSON.parse(value.exportArgs()) as Json });
    }
  }
  return found.sort((a, b) => (a.name < b.name ? -1 : 1));
}

// ---------------------------------------------------------------- rows

const STAFF_FIELD = /(by|admin|staff|owner|requester|approver|actor|operator).*(e?mail|name)|^(by|actor|operator)$|By$/i;
const WORDS = /^(notes|adminNotes|text|body|message\w*|answer\w*|question\w*|content|preferences|dietary|occasion|allergies|wording|summary|preview)$/i;
/** Left empty: a row that is erased, archived or cancelled would hide itself. */
const LEAVE = /^(mergedInto|erasingAt|archivedAt|deletedAt|revokedAt|expiredAt|cancelledAt|voidedAt|removedAt|discardedAt|undoneAt|unlinkedAt)$/;
const at = (text: string) => Date.parse(`2026-12-${text}:00+07:00`);

function text(key: string, about: boolean): string {
  if (STAFF_FIELD.test(key)) return 'staff@people.example';
  if (/checkOut/i.test(key)) return '2026-12-26';
  if (/date|day$|^checkIn$|today/i.test(key)) return '2026-12-24';
  if (/currency/i.test(key)) return 'THB';
  if (/phone.*digits/i.test(key)) return about ? CANARY.digits : '66700000000';
  if (/last4/i.test(key)) return about ? CANARY.digits.slice(-4) : '0000';
  if (/phone/i.test(key)) return about ? CANARY.phone : '+66 70 000 0000';
  if (/e?mail/i.test(key)) return about ? CANARY.email : 'thing@neutral.example';
  if (/name/i.test(key)) return about ? CANARY.name : 'Neutral thing';
  return about && WORDS.test(key) ? CANARY.words : 'other';
}

/** A value this validator accepts. `pick` chooses the member of each union; `about`: a table that is about a customer. */
function fill(type: Json, ids: Ids, key: string, pick: number, about: boolean): unknown {
  switch (type.type) {
    case 'object': return Object.fromEntries(Object.entries(type.value as Fields).flatMap(([name, field]) => {
      if (field.optional && LEAVE.test(name)) return [];
      try { return [[name, fill(field.fieldType, ids, name, pick, about)]]; } catch (error) { if (field.optional) return []; throw error; }
    }));
    case 'id': if (!ids[type.tableName!]) throw new Error(`No ${type.tableName} yet`); return ids[type.tableName!];
    case 'string': return text(key, about);
    case 'number':
      if (about && SUM.test(key)) return CANARY.money;
      return /at$|start|time|effective/i.test(key) ? at('23T08:00') : /end|expires|until/i.test(key) ? at('24T12:00') : 1;
    case 'bigint': return 1n;
    case 'boolean': return !/archived|deleted|erased|hidden|cancel|void/i.test(key);
    case 'literal': return type.value;
    case 'array': { const item = type.value as Json; if (item.type === 'array') return []; try { return [fill(item, ids, key, pick, about)]; } catch { return []; } }
    case 'record': return { answer: fill((type as unknown as { values: { fieldType: Json } }).values.fieldType, ids, /answers/i.test(key) ? 'answer' : 'entry', pick, about) };
    case 'union': { const members = (type.value as Json[]).filter(({ type: member }) => member !== 'null'); return fill(members[pick % members.length], ids, key, pick, about); }
    case 'bytes': return new ArrayBuffer(1);
    default: return null;
  }
}

type AnyDb = { insert: (table: string, row: unknown) => Promise<string>; query: (table: string) => { take: (n: number) => Promise<Record<string, unknown>[]> } };
const tableJson = (table: string) => (schema.tables as unknown as Record<string, { validator: { json: Json } }>)[table].validator.json;
const TABLES = Object.keys(schema.tables);
/** Tables never about a guest, whatever they point at: shared catalogues, staff, campaigns, and the stock with its suppliers. */
const SHARED = /^(stock\w*|purchase\w*|supplier\w*|staff|staffGrants|coupons|couponVersions|marketing(Links|Campaigns|Affiliates)|productVariants|products|properties|services|branches|tills|siteSettings|commerceSettings)$/;

/** Every table that holds a customer, a stay, a visit, a bill or a chat of one, at any distance. */
function tablesAboutCustomers(): ReadonlySet<string> {
  const references = (type: Json): string[] => type.type === 'object' ? Object.entries(type.value as Fields).flatMap(([name, field]) => [name, ...references(field.fieldType)])
    : type.type === 'union' ? (type.value as Json[]).flatMap(references) : type.type === 'array' ? references(type.value as Json) : type.type === 'id' ? [`id:${type.tableName}`] : [];
  const all = TABLES.map(table => [table, references(tableJson(table))] as const);
  const about = new Set(['customers', 'bookings', 'appointments', 'orders', 'orderLines', 'conversations', 'leads']);
  for (let before = 0; before !== about.size;) {
    before = about.size;
    for (const [table, names] of all) if (!SHARED.test(table) && names.some(name => name.startsWith('id:') && about.has(name.slice(3)) || /guest(Name|Email|Phone)|visitor(Name|Phone|Email)|recipientPhone|payerEmail/.test(name))) about.add(table);
  }
  return about;
}

/** A copy of a row the day's fixture has, with the canary's details in the fields its table has. */
async function copyOf(ctx: MutationCtx, table: 'bookings' | 'appointments' | 'orders' | 'orderLines', find: (row: Record<string, unknown>) => boolean, change: Record<string, unknown>) {
  const db = ctx.db as unknown as AnyDb;
  const row = { ...(await db.query(table).take(300)).find(find)! }, fields = tableJson(table).value as Fields;
  delete row._id; delete row._creationTime;
  return await db.insert(table, { ...row, ...Object.fromEntries(Object.entries(change).filter(([key]) => key in fields)) });
}

/** Another villa like this one, with free nights. */
async function copyVilla(ctx: MutationCtx, id: Id<'properties'>, slug = 'spare-villa') {
  const villa: Record<string, unknown> = { ...(await ctx.db.get(id))! };
  delete villa._id; delete villa._creationTime;
  return await (ctx.db as unknown as AnyDb).insert('properties', { ...villa, slug, status: 'active' });
}

/** The day's fixture (tests/support/visit-seed), and the canary's rows in every table. `pick` varies the shape of the rows. */
export async function canaryWorld(t: TestConvex<SchemaDefinition<typeof schema.tables, true>>, clock: StockClock, pick: number) {
  const seeded = await seedVisit(t, clock, 'day');
  const about = tablesAboutCustomers();
  const ids: Ids = {}, unfilled: string[] = [];
  await t.run(async ctx => {
    const db = ctx.db as unknown as AnyDb;
    for (const table of TABLES) { const [row] = await db.query(table).take(1); if (row) ids[table] = row._id as string; }
    ids.branches = seeded.branchId;
    ids.today = seeded.customers.somchai;
    ids.customers = await db.insert('customers', { name: CANARY.name, phone: CANARY.phone, phoneDigits: CANARY.digits, phoneLast4: '0199', email: CANARY.email, emailNormalized: CANARY.email, notes: CANARY.words, createdBy: 'x', createdAt: 1, updatedAt: 1 });
    const guest = { guestName: CANARY.name, guestPhone: CANARY.phone, guestEmail: CANARY.email, guestPhoneDigits: CANARY.digits, guestEmailNormalized: CANARY.email, adminNotes: CANARY.words, notes: CANARY.words };
    const stay = { ...guest, customerId: ids.customers, total: CANARY.money, paymentStatus: 'pending', amountPaid: 0, revision: 1 };
    ids.bookings = await copyOf(ctx, 'bookings', row => row.status === 'confirmed', { ...stay, guestEmailsOff: undefined, checkIn: '2026-12-28', checkOut: '2026-12-30', confirmationCode: 'QUILL-1' });
    ids.properties = (await ctx.db.get(ids.bookings as Id<'bookings'>))!.propertyId;
    ids.pastStay = await copyOf(ctx, 'bookings', row => row.status === 'confirmed', { ...stay, checkIn: '2026-11-20', checkOut: '2026-11-22', confirmationCode: 'QUILL-0' });
    const visit = { ...guest, attendeeId: ids.customers, status: 'booked', paymentStatus: 'unpaid', amountPaid: 0, price: CANARY.money, bookingId: undefined, coverage: undefined, restoredCoverageAt: undefined, revision: 1 };
    const model = (await ctx.db.query('appointments').take(300)).find(row => row.attendeeId === seeded.customers.somchai)!;
    [ids.visitService, ids.visitStaff] = [model.serviceId, model.staffId];
    ids.appointments = await copyOf(ctx, 'appointments', row => row.attendeeId === seeded.customers.somchai, { ...visit, start: at('24T10:00'), end: at('24T11:00'), blockedUntil: at('24T11:00'), confirmationCode: 'QUILL-2' });
    ids.orders = await copyOf(ctx, 'orders', row => row.status === 'draft' && row.hasItems === true, { customerId: ids.customers, bookingId: undefined });
    ids.paidOrder = await copyOf(ctx, 'orders', row => row.status === 'paid' && Boolean(row.appointmentId), { customerId: ids.customers, customerSnapshot: { name: CANARY.name, phone: CANARY.phone, email: CANARY.email }, appointmentId: ids.appointments, total: CANARY.money });
    await copyOf(ctx, 'orderLines', () => true, { orderId: ids.orders, unitPrice: CANARY.money, name: CANARY.name });
    ids.orderLines = await copyOf(ctx, 'orderLines', () => true, { orderId: ids.paidOrder, name: 'A row' });
    ids._storage = await (ctx.storage as unknown as { store: (blob: Blob) => Promise<string> }).store(new Blob(['x']));
    ids.conversations = await db.insert('conversations', { channel: 'web', visitorName: CANARY.name, visitorEmail: CANARY.email, visitorPhone: CANARY.phone, adminSearchText: `${CANARY.name} ${CANARY.phone}`, lastSeenAt: Date.now(), latestMessageAt: Date.now(), adminSortAt: Date.now(), messageCount: 2, inboxState: 'needs_staff', createdAt: Date.now() });
    // Rows point at each other, so what fails for a row that isn't there yet is tried again.
    let open = TABLES.filter(table => !/^(staffGrants|conversations|customers|bookings|appointments|orders|orderLines|branches|properties|siteSettings|commerceSettings|notificationSettings|reportSales|commissionGaps|profitLines|customerSpaHistory|reportState)$/.test(table));
    for (let pass = 0; pass < 6 && open.length; pass++) {
      const later: string[] = [];
      for (const table of open) {
        try { ids[table] = await db.insert(table, fill(tableJson(table), ids, '', pick, about.has(table))); } catch { later.push(table); }
      }
      open = later;
    }
    unfilled.push(...open);
    // Someone on the register of the stay, with a document.
    ids.stayingGuests = await db.insert('stayingGuests', { bookingId: ids.bookings, propertyId: ids.properties, number: 9, revision: 1, status: 'registered', hasDocumentNumber: true, addRequestId: 'x' });
    await db.insert('occupantRegistrations', { occupantId: ids.stayingGuests, profileRevision: 'x', purgeAt: at('31T10:00'), answers: { legalName: CANARY.name, documentType: 'passport', documentNumber: CANARY.words } });
    // Their gift voucher, with a code somebody could type: it was sold on the paid bill.
    const gift = await ctx.db.get(ids.vouchers as Id<'vouchers'>);
    if (gift && gift.source.kind !== 'credit' && gift.source.kind !== 'referral') {
      await ctx.db.patch(ids.voucherCodes as Id<'voucherCodes'>, { code: GIFT_CODE, mask: voucherCodeMask(GIFT_CODE), voucherId: gift._id, status: 'active' });
      await ctx.db.patch(gift._id, { activeCodeId: ids.voucherCodes as Id<'voucherCodes'>, status: 'active', effectiveExpiresAt: at('31T00:00'), pause: undefined, pendingReturnId: undefined });
    }
    // A voucher product on sale.
    await ctx.db.patch(ids.voucherTemplates as Id<'voucherTemplates'>, { status: 'active' });
    /** One more row of a table, with these fields its own (undefined leaves one out). */
    const more = (table: string, change: Record<string, unknown>) => db.insert(table, { ...fill(tableJson(table), ids, '', pick, true) as object, ...change });
    // Rows the plain ones don't lead to: a bill's corrected customer, a failed mail, histories, fees, unlinked stays, visits and chats.
    const [before, after] = [{ name: CANARY.name, phone: CANARY.phone }, { name: CANARY.name, email: CANARY.email }];
    await more('orderCorrections', { orderId: ids.paidOrder, sellerAfter: undefined, customerBefore: before, customerAfter: after, customerIdBefore: ids.customers, customerIdAfter: ids.customers });
    // No message job behind it: an email of a message staff already told the guest about is not listed.
    await more('guestEmailDeliveries', { state: 'failed', sourceId: ids.bookings, jobId: undefined });
    await more('notificationJobs', { key: 'arrive:stay:canary', message: 'arrive', audience: 'guest', subjectType: 'stay', subjectId: ids.bookings, version: '2026-12-28', state: 'failed', due: at('27T09:00'), last: at('28T14:00'), nextAt: at('28T14:00'), contactAt: at('27T10:00'), contacted: undefined });
    // In every shape a transfer the guest says is sent, so the list of the waiting ones has something to say.
    await more('guestTransferChecks', { state: 'submitted', attemptKey: 'waiting', bookingId: ids.bookings });
    // Still waiting for a massage on a day somebody has time; and their therapist is away while they are booked.
    ids.spaWaiting = await more('spaWaiting', { serviceId: ids.visitService, durationMin: 60, people: 1, date: '2026-12-29', time: undefined, staffId: undefined, bookingId: undefined, goneAt: undefined, booked: undefined });
    ids.otherStaff = (await ctx.db.query('staff').take(50)).find(row => row._id !== ids.visitStaff && row.status === 'active')!._id;
    await more('staffTimeOff', { staffId: ids.visitStaff, start: at('24T09:30'), end: at('24T11:30'), label: 'Sick' });
    const details = { guestName: CANARY.name, guestPhone: CANARY.phone, adminNotes: CANARY.words, total: CANARY.money };
    const profile = { name: CANARY.name, phone: CANARY.phone, notes: CANARY.words };
    for (const [entityType, entityId, was] of [['booking', ids.bookings, details], ['customer', ids.customers, profile], ['bookingCustomer', ids.bookings, profile], ['customerOccasions', ids.customers, profile]] as const) {
      await more('recordChanges', { entityType, entityId, appointmentId: undefined, appointmentAudit: undefined, before: was, after: { ...was, email: CANARY.email } });
    }
    const changes = [{ field: 'guestName', from: 'Guest', to: CANARY.name }, { field: 'guestPhone', from: '-', to: CANARY.phone }, { field: 'notes', from: '-', to: CANARY.words }];
    await more('recordChanges', { entityType: 'appointment', entityId: ids.appointments, appointmentId: ids.appointments, appointmentAudit: { ...fill((tableJson('recordChanges').value as Fields).appointmentAudit.fieldType, ids, '', pick, true) as object, changes } });
    await copyOf(ctx, 'orderLines', () => true, { orderId: ids.paidOrder, unitPrice: CANARY.money, feeAppointmentId: ids.appointments, fee: { kind: 'no_show', by: 'staff@people.example', at: 1 } });
    ids.serviceLine = await copyOf(ctx, 'orderLines', () => true, { kind: 'service', orderId: ids.paidOrder, unitPrice: CANARY.money, appointmentId: undefined, bookingId: undefined, name: 'A service' });
    const unlinked = { ...stay, customerId: undefined, customerLink: undefined, customerLinkReview: 'pending' };
    await copyOf(ctx, 'bookings', row => row.status === 'confirmed', { ...unlinked, checkIn: '2027-01-10', checkOut: '2027-01-12', confirmationCode: 'QUILL-3' });
    await copyOf(ctx, 'bookings', row => row.status === 'confirmed', { ...stay, status: 'pending', createdAt: 1, checkIn: '2027-02-10', checkOut: '2027-02-12', confirmationCode: 'QUILL-4' });
    ids.unlinkedVisit = await copyOf(ctx, 'appointments', row => row.attendeeId === seeded.customers.somchai, { ...visit, attendeeId: undefined, status: 'completed', start: at('20T10:00'), end: at('20T11:00'), blockedUntil: at('20T11:00'), confirmationCode: 'QUILL-5' });
    // What the desk could bring to today: a stay and a visit that were cancelled, and one of last evening not started yet.
    const [now, evening] = [Date.now(), at('22T22:30')], free = { status: 'cancelled', confirmationCode: 'QUILL-6' };
    ids.spareVilla = await copyVilla(ctx, ids.properties as Id<'properties'>);
    ids.cancelledStay = await copyOf(ctx, 'bookings', row => row.status === 'confirmed', { ...stay, ...free, propertyId: ids.spareVilla, checkIn: '2026-12-23', checkOut: '2026-12-24' });
    ids.cancelledVisit = await copyOf(ctx, 'appointments', row => row.attendeeId === seeded.customers.somchai, { ...visit, ...free, start: at('23T08:00'), end: at('23T08:30'), blockedUntil: at('23T08:30') });
    ids.eveningVisit = await copyOf(ctx, 'appointments', row => row.attendeeId === seeded.customers.somchai, { ...visit, confirmationCode: 'QUILL-7', start: evening, end: evening + 1_800_000, blockedUntil: evening + 1_800_000 });
    // A stay somebody booked online for today with the canary's phone, unpaid. What they typed is left out here, so whatever shows comes from the profile.
    ids.onlineStay = await copyOf(ctx, 'bookings', row => row.status === 'confirmed', {
      customerId: ids.customers, customerLink: { source: 'auto', at: 1, by: 'system:web' }, source: 'web', createdBy: 'system:web', status: 'pending', paymentStatus: 'pending', amountPaid: 0, stayStatus: undefined, revision: 1,
      guestName: 'Walk In', guestPhone: '+66 70 000 0001', guestPhoneDigits: '66700000001', guestEmail: undefined, guestEmailNormalized: undefined, adminNotes: undefined,
      propertyId: await copyVilla(ctx, ids.properties as Id<'properties'>, 'online-villa'), checkIn: '2026-12-23', checkOut: '2026-12-24', confirmationCode: 'ONLINE-1', unpaidHoldExpiresAt: Date.now() + 3_600_000,
    });
    // Someone who is here today has a visit without a customer on it, and a stay.
    ids.openVisit = await copyOf(ctx, 'appointments', row => row.attendeeId === seeded.customers.somchai, { attendeeId: undefined, bookingId: undefined, coverage: undefined, restoredCoverageAt: undefined, status: 'booked', revision: 1, guestName: 'Guest', guestPhone: '', guestEmail: undefined, notes: undefined, start: at('23T08:00'), end: at('23T08:30'), blockedUntil: at('23T08:30'), confirmationCode: 'OPEN-1' });
    ids.openStay = await copyOf(ctx, 'bookings', row => row.status === 'confirmed', { customerId: undefined, customerLink: undefined, guestName: 'Guest', guestPhone: '+66 70 000 0000', guestEmail: undefined, checkIn: '2026-12-22', checkOut: '2026-12-23', confirmationCode: 'OPEN-2', createdAt: now });
    // Someone of the team with today's rules, whose switches the owner can save.
    ids.teamGrant = await ctx.db.insert('staffGrants', { email: 'team@example.com', tokenIdentifier: 'issuer|team', role: 'cashier', branchIds: [seeded.branchId], displayName: null, createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com' });
    const chat = { channel: 'whatsapp', visitorName: CANARY.name, visitorPhone: CANARY.digits, lastSeenAt: Date.now(), latestMessageAt: Date.now(), adminSortAt: Date.now(), messageCount: 1, adminSearchText: `${CANARY.name} ${CANARY.phone}`, createdAt: Date.now() };
    ids.strangerChat = await db.insert('conversations', { ...chat, visitorId: `whatsapp:${CANARY.digits}` });
    ids.knownChat = await db.insert('conversations', { ...chat, visitorId: 'web:1', customerId: ids.customers });
    // The customer page's own records, each in the shape its functions read: the generic rows above may not get that far.
    const by = { customerId: ids.customers, by: 'staff@people.example', at: Date.now() };
    const consentId = await db.insert('healthConsents', { ...by, state: 'agreed', wordingVersion: '1', language: 'en', how: 'signed', operationKey: 'canary-consent' });
    ids.customerFiles = await db.insert('customerFiles', {
      customerId: ids.customers, area: 'massage', kind: 'photo', sensitivity: 'plain', name: `${CANARY.name} ${CANARY.words}`, storageId: ids._storage, contentType: 'image/jpeg', size: 1,
      takenAt: Date.now(), takenBy: 'staff@people.example', uploadedAt: Date.now(), marks: [{ tool: 'text', color: 'red', points: [{ x: 0.5, y: 0.5 }], text: CANARY.words }], revision: 1,
    });
    // What was asked when booking and before the service: two standard answers, one only `care` opens, and one still to ask.
    const asks = (key: string, stage: 'booking' | 'beforeService', visibility: 'standard' | 'restricted' = 'standard') =>
      ({ key, label: `Question ${key}`, type: 'text' as const, purpose: 'x', subject: 'activity' as const, stage, audience: ['desk' as const], visibility, required: false });
    await ctx.db.patch(ids.appointments as Id<'appointments'>, { intakeRevision: 'canary' });
    await ctx.db.patch(ids.appointmentIntakeAnswers as Id<'appointmentIntakeAnswers'>, {
      appointmentId: ids.appointments as Id<'appointments'>, revision: 1,
      snapshot: { revision: 'canary', fields: [asks('scent', 'booking'), asks('pressure', 'beforeService'), asks('reason', 'beforeService', 'restricted'), asks('open', 'beforeService')] },
      bookingAnswers: { scent: CANARY.words }, beforeServiceAnswers: { pressure: CANARY.words, reason: CANARY.guarded },
    });
    // The same of a booking that is another guest's by now.
    await ctx.db.patch(ids.setAsideIntakeAnswers as Id<'setAsideIntakeAnswers'>, {
      customerId: ids.customers as Id<'customers'>, at: Date.now(),
      answered: {
        date: '2026-12-18', service: 'Massage', snapshot: { revision: 'canary', fields: [asks('scent', 'booking'), asks('reason', 'beforeService', 'restricted')] },
        bookingAnswers: { scent: CANARY.words }, beforeServiceAnswers: { reason: CANARY.guarded },
      },
    });
    // Last visits: a finished visit, and the open one the page is asked about, each with a body map and a note.
    const done = await copyOf(ctx, 'appointments', row => row.attendeeId === seeded.customers.somchai, { ...visit, status: 'completed', start: at('18T10:00'), end: at('18T11:00'), blockedUntil: at('18T11:00'), confirmationCode: 'QUILL-6' }) as Id<'appointments'>;
    for (const [appointmentId, date] of [[done, '2026-12-18'], [ids.appointments as Id<'appointments'>, '2026-12-24']] as const) {
      const booked = (await ctx.db.get(appointmentId))!;
      const own = await ctx.db.query('visits').withIndex('by_appointmentId_and_supersededAt', q => q.eq('appointmentId', appointmentId).eq('supersededAt', undefined)).first();
      const customerId = ids.customers as Id<'customers'>;
      const fields = { appointmentId, customerId, date, serviceId: booked.serviceId };
      if (own) await ctx.db.patch(own._id, fields);
      const visitId = own?._id ?? await ctx.db.insert('visits', { ...fields, activityKey: 'massage', activityRevision: 1, forms: [], steps: [], revision: 1, createdAt: by.at, createdBy: by.by, updatedAt: by.at });
      const written = { customerId, visitId, date, revision: 1, operationKey: 'canary-care', by: by.by, at: by.at };
      await ctx.db.insert('bodyMaps', { ...written, spots: [], scent: CANARY.words, note: CANARY.words });
      await ctx.db.insert('careNotes', { ...written, quick: [CANARY.words], text: CANARY.words });
    }
    ids.visitFormAnswers = await db.insert('visitFormAnswers', {
      ...by, formKey: 'massageq', version: 1, date: '2026-12-20', complete: true, answers: { pressure: CANARY.words, scent: CANARY.words, new: true, care: false }, details: { new: CANARY.guarded }, language: 'en', operationKey: 'canary-answer',
    });
    // Not read yet on the open visit, so its page says the words typed after that Yes to who may read health answers.
    const live = await ctx.db.query('visits').withIndex('by_appointmentId_and_supersededAt', q => q.eq('appointmentId', ids.appointments as Id<'appointments'>).eq('supersededAt', undefined)).first();
    await ctx.db.patch(live!._id, { unread: [{ formKey: 'massageq', questionKey: 'new', answerId: ids.visitFormAnswers as Id<'visitFormAnswers'>, warningId: ids.customerWarnings as Id<'customerWarnings'> }] });
    ids.healthResults = await db.insert('healthResults', {
      ...by, kind: 'vitals', date: '2026-12-20', values: [{ key: 'sys', label: CANARY.words, value: CANARY.words, unit: 'mmHg' }], source: 'typed', consentId, operationKey: 'canary-result',
    });
    ids.healthReviews = await db.insert('healthReviews', { ...by, date: '2026-12-20', summary: CANARY.words, massageRule: 'gentle', consentId, operationKey: 'canary-review' });
    ids.ruleWarning = ids.customerWarnings;
    ids.customerWarnings = await db.insert('customerWarnings', { ...by, text: CANARY.words, detail: CANARY.words, sensitivity: 'care', source: { kind: 'manual' }, from: '2026-12-01', open: true, operationKey: 'canary-warning', revision: 1 });
  });
  // The rows the reports read are only ever made from the records above, so they are made here in the same way.
  await t.run(async ctx => {
    await ctx.db.insert('reportState', { rules: REPORT_RULES, profitRules: PROFIT_RULES, filledAt: 0 });
    for (const table of ['orders', 'bookings', 'appointments'] as const) for (const { _id } of await ctx.db.query(table).collect()) await remakeSource(ctx, _id);
  });
  let count = 0;
  /** Someone with a list of their own, who also holds every Stock role and a Marketing role: what a list closes stays closed. */
  const person = async (role: 'owner' | 'manager' | 'cashier' | null, access?: StoredAccess[number][], marketing?: Doc<'marketingGrants'>['role']) => {
    const name = `person${++count}`, identity = { email: `${name}@example.com`, tokenIdentifier: `issuer|${name}`, emailVerified: true };
    if (role) await t.run(async ctx => {
      const now = { createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com' };
      const staffGrantId = await ctx.db.insert('staffGrants', { ...identity, role, branchIds: role === 'owner' ? [] : [seeded.branchId], displayName: null, registrationPropertyIds: [ids.properties as Id<'properties'>], ...(access ? { customerAccess: access } : {}), ...now, emailVerified: undefined } as never);
      await ctx.db.insert('stockGrants', { branchId: seeded.branchId, staffGrantId, roles: { requester: true, approver: true, buyer: true, receiver: true, lead: true }, revision: 1, changedBy: 'x', changedAt: 1 });
      if (marketing) await ctx.db.insert('marketingGrants', { email: identity.email, tokenIdentifier: identity.tokenIdentifier, role: marketing, ...now });
    });
    // They have opened the customer's health results and photos today, so a list that answers only after that is asked too.
    if (role) await t.run(async ctx => {
      for (const what of ['health', 'photos'] as const) await ctx.db.insert('careReads', { customerId: ids.customers as Id<'customers'>, viewer: identity.email, day: resortTodayIso(), what, times: 1, firstAt: 1, lastAt: 1 });
    });
    return t.withIdentity(identity);
  };
  /** The canary's next visit is today from now on, so everyone at the branch may open them. */
  const arrive = () => t.run(async ctx => { ids.visitDay = '2026-12-23'; await ctx.db.patch(ids.appointments as Id<'appointments'>, { start: at('23T15:00'), end: at('23T16:00'), blockedUntil: at('23T16:00') }); });
  /** The canary is being erased from now on, and every stay, visit and chat with their name is linked to them. */
  const erase = () => t.run(async ctx => {
    const customerId = ids.customers as Id<'customers'>;
    await ctx.db.patch(customerId, { erasingAt: 1 });
    for (const row of await ctx.db.query('bookings').collect()) if (row.guestName === CANARY.name) await ctx.db.patch(row._id, { customerId, customerLinkReview: undefined });
    for (const row of await ctx.db.query('appointments').collect()) if (row.guestName === CANARY.name) await ctx.db.patch(row._id, { attendeeId: customerId });
    for (const row of await ctx.db.query('conversations').collect()) if (row.visitorName === CANARY.name) await ctx.db.patch(row._id, { customerId });
  });
  return { ids, unfilled, person, arrive, erase };
}
export type Client = Awaited<ReturnType<Awaited<ReturnType<typeof canaryWorld>>['person']>>;

// ---------------------------------------------------------------- questions

function answerFor(type: Json, name: string, ids: Ids, pick = 0): unknown {
  switch (type.type) {
    case 'object': return Object.fromEntries(Object.entries(type.value as Fields).filter(([, field]) => !field.optional).map(([key, field]) => [key, answerFor(field.fieldType, key, ids)]));
    case 'union': { if (name === 'cursor') return null; const members = (type.value as Json[]).filter(({ type: member }) => member !== 'null'); return answerFor(members[pick % members.length], name, ids); }
    case 'literal': return type.value;
    case 'array': return ['id', 'union'].includes((type.value as Json).type) ? [answerFor(type.value as Json, name, ids, pick)] : [];
    case 'record': return {};
    case 'boolean': return pick === 1;
    case 'number': return name === 'numItems' ? 10 : /from|start|since/i.test(name) ? at('20T00:00') : /^to$|end|until/i.test(name) ? at('27T00:00') : name === 'limit' ? 20 : 1;
    case 'id': return ids[type.tableName!] ?? `10099;${type.tableName}`;
    case 'bytes': return new ArrayBuffer(1);
    case 'string':
      // A tap nobody made yet, so a change runs instead of saying it was already used.
      if (/^operation(Key|Id)$/.test(name)) return 'canary-fresh-tap';
      for (const [pattern, id] of [[/customerId/, ids.customers], [/orderId/, ids.orders], [/bookingId/, ids.bookings], [/appointmentId/, ids.appointments]] as const) if (pattern.test(name)) return id;
      if (name === 'visit') return ids.visitKey ?? `a_${ids.appointments}`;
      // The day and service the page showed (bookingOf): the visit's, before it is moved to today.
      if (name === 'booking') return ids.visitKey ? '2026-12-23' : `${ids.visitDay ?? '2026-12-24'} ${ids.visitService}`;
      if (name === 'requestId') return '00000000-0000-4000-8000-000000009999';
      if (/month/i.test(name)) return '2026-12';
      if (/checkOut|^to$|end/i.test(name)) return '2026-12-31';
      if (/date|day|today|checkIn|from|start/i.test(name)) return '2026-12-23';
      if (/phone/i.test(name)) return CANARY.phone;
      if (/email/i.test(name)) return CANARY.email;
      return /query|search|text|^name$/i.test(name) ? CANARY.name : 'other';
    default: return null;
  }
}

/** Calls that ask for the canary in every way the arguments allow: each option of each field, and every way to search. */
export function questions({ name, kind, args }: Endpoint, ids: Ids): Record<string, unknown>[] {
  const fields = Object.entries((args.value ?? {}) as Fields), asked: Record<string, unknown>[] = [];
  const about = (with_: Ids) => {
    const base = answerFor(args, '', with_) as Record<string, unknown>;
    asked.push(base);
    for (const [key, { fieldType, optional }] of fields) {
      const options = key === 'cursor' ? 1 : fieldType.type === 'union' ? Math.min(8, (fieldType.value as Json[]).filter(({ type }) => type !== 'null').length) : fieldType.type === 'boolean' ? 2 : 1;
      for (let pick = optional ? 0 : 1; pick < options; pick++) asked.push({ ...base, [key]: answerFor(fieldType, key, with_, pick) });
      if (fieldType.type === 'string' && /query|search|text/i.test(key)) for (const typed of [CANARY.phone, CANARY.email, 'Quill', '0199']) asked.push({ ...base, [key]: typed });
      if (fieldType.type === 'object' && optional) for (const [inner, field] of Object.entries(fieldType.value as Fields)) for (let pick = 0; pick < 4; pick++) {
        asked.push({ ...base, [key]: { ...answerFor(fieldType, key, with_) as object, [inner]: answerFor(field.fieldType, inner, with_, pick) } });
      }
    }
  };
  about(ids);
  if (fields.some(([key]) => key === 'orderId')) about({ ...ids, orders: ids.paidOrder });
  if (fields.some(([key]) => key === 'bookingId')) about({ ...ids, bookings: ids.pastStay });
  // Whatever takes a stay or a visit is asked about the one somebody booked online, too.
  const online = fields.some(([key]) => key === 'bookingId' || key === 'visit') ? [answerFor(args, '', { ...ids, bookings: ids.onlineStay, visitKey: `b_${ids.onlineStay}_2026-12-23` }) as Record<string, unknown>] : [];
  const all = [...(EXTRA[name]?.(ids) ?? []), ...online, ...asked.slice(0, kind === 'query' ? 40 : 6)];
  // The same question twice has the same answer: a query reads, a change is undone. An action isn't, so it is asked each time.
  return kind === 'action' ? all : [...new Map(all.map(one => [JSON.stringify(convexToJson(one as Value)), one])).values()];
}

const without = (value: object, ...keys: string[]) => Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));

/** Questions the arguments' types alone don't lead to. */
const page = { numItems: 20, cursor: null };
const EXTRA: Record<string, (ids: Ids) => Record<string, unknown>[]> = {
  // Every save that changes when a stay or a visit is, or who it is for, in a way that would be accepted.
  ...({
    'bookings/commands/createBooking:createBooking': () => [CANARY.phone, CANARY.email, '+66 70 000 0000'].map((typed, i) => ({ propertySlug: 'spare-villa', guestName: CANARY.name, guestPhone: typed.includes('@') ? '+66 70 000 0000' : typed, ...(typed.includes('@') ? { guestEmail: typed } : {}), checkIn: '2026-12-23', checkOut: '2026-12-24', guests: 1, idempotencyKey: `canary-attempt-${i}` })),
    'bookings/commands/editBooking:editBooking': ids => [
      { bookingId: ids.pastStay, checkIn: '2026-12-23', checkOut: '2026-12-24', guestName: CANARY.name }, { bookingId: ids.pastStay, checkIn: '2026-12-21', checkOut: '2026-12-23', guestName: CANARY.name },
    ].flatMap(dates => ['', CANARY.phone].map(guestPhone => ({ ...dates, propertyId: ids.spareVilla, guests: 1, guestPhone, expectedRevision: 1, priceOverride: null }))),
    'bookings/commands/reopenBooking:reopenBooking': ids => [{ bookingId: ids.cancelledStay, expectedRevision: 1, confirmed: true, reason: 'Cancelled by mistake' }],
    'bookings/commands/updateBooking:updateBooking': ids => [{ bookingId: ids.onlineStay, action: 'confirm', expectedRevision: 1 }],
    'bookings/commands/updateBooking:recordStayStatus': ids => [{ bookingId: ids.onlineStay, expectedRevision: 1, status: 'checked_in' }],
    'bookings/guestLinks:linkGuestCustomer': ids => [{ bookingId: ids.openStay, customerId: ids.customers, expected: { customerId: null, source: null, review: false } }],
    'services/commands/createAppointment:createAppointment': ids => [{ serviceId: ids.visitService, staffId: ids.visitStaff, start: at('23T07:00'), guestName: CANARY.name, guestPhone: CANARY.phone, guestEmail: CANARY.email, historicalReason: 'Entered later' }],
    'services/commands/bookTogether:bookTogether': ids => [ids.customers, ids.today, undefined].map((customerId, i) => ({
      key: `canary-visits-${i}`, start: at('23T18:00'), people: [{ serviceId: ids.visitService, staffId: ids.visitStaff, guestName: CANARY.name, guestPhone: CANARY.phone, guestEmail: CANARY.email, ...(customerId ? { customerId } : {}) }],
    })),
    'services/commands/moveTogether:moveTogether': ids => [{ key: 'canary-move', start: at('23T18:00'), tellGuest: false, people: [{ appointmentId: ids.appointments, expectedRevision: 1, staffId: ids.visitStaff }] }],
    'services/commands/giveToOthers:giveToOthers': ids => [{ key: 'canary-give', people: [{ appointmentId: ids.appointments, expectedRevision: 1, staffId: ids.otherStaff }] }],
    'services/commands/setAskedFor:setAskedFor': ids => [ids.visitStaff, null].map(staffId => ({ appointmentId: ids.appointments, expectedRevision: 1, staffId })),
    'services/waiting:keepOnList': ids => [ids.customers, undefined].map((customerId, i) => ({ key: `canary-wait-${i}`, guestName: CANARY.name, guestPhone: CANARY.phone, serviceId: ids.visitService, durationMin: 60, people: 1, date: '2026-12-29', ...(customerId ? { customerId } : {}) })),
    'services/commands/correctAppointmentStatus:correctAppointmentStatus': ids => [{ appointmentId: ids.cancelledVisit, expectedRevision: 1, status: 'arrived', reason: 'Cancelled by mistake', effectiveAt: at('23T08:00') }],
    'services/commands/rescheduleAppointment:rescheduleAppointment': ids => [{ appointmentId: ids.appointments, expectedRevision: 1, start: at('23T07:00'), staffId: ids.visitStaff, historicalReason: 'Came today' }],
    'services/commands/setAppointmentAttendee:setAppointmentAttendee': ids => [
      { appointmentId: ids.openVisit, customerId: ids.customers }, { appointmentId: ids.appointments, customerId: ids.today }, { appointmentId: ids.appointments, customerId: null },
    ].map(link => ({ ...link, expectedRevision: 1, reason: 'Seen at the desk' })),
    'services/commands/updateAppointmentStatus:updateAppointmentStatus': ids => [{ appointmentId: ids.eveningVisit, status: 'in_service' }],
  } satisfies Record<string, (ids: Ids) => Record<string, unknown>[]>),
  'visits/access:setPerson': ids => [{ grantId: ids.teamGrant, expectedRevision: 0, access: ['book', 'care'] }],
  'visits/access:invite': ids => [{ email: 'new@example.com', branchIds: [ids.branches], access: ['care'], registrationPropertyIds: [], staffId: null }],
  // The customer page: a form that exists, and also the past visit that has no customer linked.
  'visits/answers:last': ids => [{ customerId: ids.customers, formKey: 'massageq' }],
  'visits/answers:compare': ids => [{ customerId: ids.customers, formKey: 'massageq', limit: 10 }],
  'visits/answers:prepare': ids => [ids.appointments, ids.unlinkedVisit].map(id => ({ visit: `a_${id}`, formKey: 'massageq' })),
  'visits/visit:open': ids => [{ visit: `a_${ids.appointments}` }, { visit: `a_${ids.unlinkedVisit}` }],
  // Saves that answer only with ids: asked with arguments their own checks accept.
  'visits/activities:save': () => [{ key: PRESET_ACTIVITIES[0].key, expectedRevision: 0, activity: without(PRESET_ACTIVITIES[0], 'key', 'archived', 'revision', 'saved') }],
  'visits/forms:save': () => [{ key: null, expectedRevision: 0, form: { ...without(PRESET_FORMS[0], 'key', 'questions', 'version', 'archived', 'revision', 'saved', 'locked'), name: 'Another form', staffOnly: false }, questions: PRESET_FORMS[0].questions }],
  'visits/answers:save': ids => [0, 1].map(revision => ({
    visit: `a_${ids.appointments}`, seen: { customerId: ids.customers, booking: `${ids.visitDay ?? '2026-12-24'} ${ids.visitService}`, revision }, formKey: 'massageq', version: 1, answers: { pressure: 'Gentle', scent: 'Unscented', new: false, care: false },
    language: 'en', carried: [], confirmed: [], details: {}, seenAnswer: ids.visitFormAnswers, operationKey: 'canary-fresh-tap',
  })),
  'visits/files:beginUpload': ids => [{ customerId: ids.customers, purpose: { kind: 'photo', area: 'massage', sensitivity: 'plain' }, takenAt: Date.now() }],
  'visits/health:saveResult': ids => [{ customerId: ids.customers, kind: 'vitals', date: '2026-12-23', values: [{ key: 'sys', label: 'Upper', value: 120, unit: 'mmHg' }, { key: 'dia', label: 'Lower', value: 80, unit: 'mmHg' }], source: 'typed', operationKey: 'canary-fresh-tap' }],
  'visits/health:saveReview': ids => [[], [{ id: ids.ruleWarning, revision: 1 }]].map(rules => ({
    customerId: ids.customers, summary: 'All well', nextCheckMonths: null, massageRule: 'any', seen: { reviewId: ids.healthReviews, rules }, operationKey: 'canary-fresh-tap',
  })),
  'visits/health:setGoal': ids => [{ customerId: ids.customers, metric: 'weight', target: 75, unit: 'kg', operationKey: 'canary-fresh-tap' }],
  'pos/vouchers:enterCode': ids => [{ orderId: ids.orders, code: GIFT_CODE }],
  'pos/vouchers:find': () => [{ code: GIFT_CODE }],
  'pos/taxDocuments:get': ids => [{ paper: { snapshotId: ids.receiptSnapshots } }, { paper: { documentId: ids.taxDocuments } }],
  'pos/taxDocuments:saveSettings': ids => [{ branchId: ids.branches, expectedRevision: 0, size: 'a4', language: 'en', invoiceDays: 7, footer: '', payNote: '', operationKey: 'canary-fresh-tap' }],
  'bookings/admin:searchAttachableStays': () => [{ query: 'Quill', date: '2026-12-29' }, { query: CANARY.email, date: '2026-12-29' }],
  'services/guests:guestsToBook': () => ['', 'Quill', CANARY.email].map(query => ({ query, date: '2026-12-29' })),
  // A day whose therapist is away, one with a booking on it, and time that came free on the day somebody waits for.
  'services/cover:coverPlan': () => [{ from: '2026-12-24', to: '2026-12-24' }],
  'services/admin:dayForMove': ids => [{ appointmentId: ids.openVisit, staffId: ids.visitStaff, date: '2026-12-24' }],
  'services/places:waysOut': ids => [{ people: [{ serviceId: ids.visitService }], date: '2026-12-24', from: at('24T09:00'), to: at('24T20:00'), near: at('24T10:00'), all: true }, { people: [{ appointmentId: ids.appointments }], date: '2026-12-24', from: at('24T09:00'), to: at('24T20:00'), all: true }],
  'services/waiting:fitsNow': ids => [{ freed: [{ staffId: ids.visitStaff, from: at('29T09:00'), to: at('29T20:00') }] }],
  'bookings/admin:listCleanupCandidates': () => [{ olderThanDays: 2 }],
  'bookings/guestLinks:linkReviewQueue': () => [{ today: '2026-12-23', paginationOpts: page }],
  'notifications/admin:forSubject': ids => [{ subjectType: 'stay', subjectId: ids.bookings }],
  'bookings/bookings:getById': ids => [{ id: ids.bookings }, { id: ids.pastStay }],
  'marketing/queries:getCoupon': ids => [{ couponId: ids.coupons }],
  'marketing/profitability:report': () => ([undefined, 'revenue', 'ltv'] as const).map(metric => ({ from: '2026-12-01', to: '2026-12-31', overview: { join: 'and', rules: [] }, additional: { join: 'and', rules: [] }, search: '', category: '', descending: true, page: 0, ...(metric ? { metric } : {}) })),
  'marketing/profitability:suggestCustomers': ids => [{ appointmentId: ids.unlinkedVisit }],
  'pos/customerHistory:customerTransactionPayments': ids => [['stay', ids.bookings], ['stay', ids.pastStay], ['visit', ids.appointments], ['receipt', ids.paidOrder], ['bill', ids.orders]].map(([kind, id]) => ({ customerId: ids.customers, kind, id })),
  'pos/customerMoney:payments': ids => [['stay', ids.bookings], ['stay', ids.pastStay], ['visit', ids.appointments], ['receipt', ids.paidOrder], ['bill', ids.orders]].map(([kind, id]) => ({ customerId: ids.customers, kind, id })),
  'pos/customerMoney:refundTargets': ids => [{ orderId: ids.paidOrder }, { bookingId: ids.bookings }, { appointmentId: ids.appointments }].map(source => ({ customerId: ids.customers, source })),
  'pos/customerLinks:conversationCustomer': ids => [{ conversationId: ids.knownChat }, { conversationId: ids.strangerChat }],
  'pos/sourceReads:linkCandidates': ids => [undefined, 'Quill', CANARY.phone].map(query => ({ orderId: ids.paidOrder, lineId: ids.serviceLine, ...(query ? { query } : {}) })),
  'settings/recordHistory:list': ids => [['booking', ids.bookings], ['appointment', ids.appointments], ['customer', ids.customers], ['bookingCustomer', ids.bookings], ['customerOccasions', ids.customers]]
    .flatMap(([entityType, entityId]) => [{ entityType, entityId, paginationOpts: page }, { entityType, paginationOpts: page }]),
};

/**
 * The answer, or the refusal's message. What a mutation writes is undone, so every call meets the same data;
 * `after` reads what is there right after it was saved.
 */
export async function ask(client: Client, { name, kind }: Endpoint, args: Record<string, unknown>, after?: (ctx: MutationCtx) => Promise<void>): Promise<{ value: unknown } | { refused: string }> {
  try {
    if (kind === 'query') return { value: await client.query(makeFunctionReference<'query'>(name), args) };
    if (kind === 'action') return { value: await client.action(makeFunctionReference<'action'>(name), args) };
    const undo = new Error('undo');
    let value: unknown;
    try {
      await client.run(async run => {
        const ctx = run as unknown as MutationCtx;
        value = await ctx.runMutation(makeFunctionReference<'mutation'>(name) as never, args as never);
        await after?.(ctx);
        throw undo;
      });
    } catch (error) { if (error !== undo) throw error; }
    return { value };
  } catch (error) { return { refused: error instanceof Error ? error.message : String(error) }; }
}

/** What someone sees of the canary right after a save: their profile, and the contact and words on the stays and visits they had. */
export async function secondRead(ctx: MutationCtx, ids: Ids): Promise<string[]> {
  const read = async (name: string, args: Record<string, unknown>) => { try { return await ctx.runQuery(makeFunctionReference<'query'>(name) as never, args as never) as unknown; } catch { return null; } };
  const stays = await read('bookings/admin:listForAdmin', { from: '2026-12-20', to: '2026-12-31' }) as { bookings: { _id: string }[] } | null;
  const visits = await read('services/admin:listSchedule', { from: at('20T00:00'), to: at('27T00:00'), appointmentsOnly: true }) as { appointments: { _id: string }[] } | null;
  const theirs = new Set([ids.bookings, ids.pastStay, ids.cancelledStay, ids.appointments, ids.cancelledVisit, ids.eveningVisit]);
  const hotel = [
    ...[...stays?.bookings ?? [], ...visits?.appointments ?? []].filter(row => theirs.has(row._id)),
    await read('bookings/admin:getForAdmin', { bookingId: ids.bookings }), await read('services/intake:appointmentDetails', { appointmentId: ids.appointments }),
  ];
  // Names, dates and amounts of the hotel's records are the branch's work; the profile is not.
  return [...marksIn(await read('pos/customers:getCustomer', { customerId: ids.customers })).map(mark => `profile ${mark}`), ...marksIn(hotel).filter(mark => /^[CEW]/.test(mark)).map(mark => `hotel ${mark}`)];
}

/** Every switch that opens functions, so none is left out because it is off. */
export const VISIT_SWITCHES = ['CUSTOMER_VISIT_ENABLED', 'HEALTH_RECORDS_ENABLED', 'TAX_DOCUMENTS_ENABLED'];
export const SWITCHES = [
  ...VISIT_SWITCHES, 'CUSTOMER_ERASE_ENABLED', 'GUEST_TRIP_VIEW_ENABLED', 'GUEST_RECEIPT_LINKS_ENABLED',
  'AFFILIATE_PROGRAMME_ENABLED', 'PARTNER_PORTAL_ENABLED', 'GUEST_INVITES_ENABLED', 'AFFILIATE_WITHHOLDING_ENABLED', 'STAFF_PAY_ENABLED',
];
