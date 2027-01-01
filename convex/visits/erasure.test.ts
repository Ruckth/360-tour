// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import type { Id, TableNames } from '../_generated/dataModel';
import type { MutationCtx } from '../_generated/server';
import schema from '../schema';
import { NOON, visitWorld } from '../testing/customerVisit.test-support';
import { erasureWorld } from '../testing/erasure.test-support';
import { insertRow } from '../../tests/support/schema-rows';
import { ERASURE_RULES, type ErasureRule } from './private/erasure/rules';

const modules = Object.fromEntries(Object.entries(import.meta.glob('../**/*.ts')).map(([path, load]) => [path.replace(/^\.\//, '../visits/'), load]));

beforeEach(() => {
  vi.useFakeTimers({ now: NOON });
  vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true');
  vi.stubEnv('CUSTOMER_ERASE_ENABLED', 'true');
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

// Invented people. Nothing else in the data says any of these words.
const ZELDA = { name: 'Zelda Quimby', phone: '+66 81 234 9911', digits: '66812349911', email: 'zelda@quimby.example', words: 'zzsecret' };
const ALIAS = { name: 'Zed Quimby', phone: '+66 81 234 9922', digits: '66812349922', email: 'zed@quimby.example' };
const ORSON = { name: 'Orson Pike', phone: '+66 89 111 2233', digits: '66891112233', email: 'orson@pike.example', words: 'keepme' };
type Person = typeof ZELDA;
const HERS = [ZELDA.name, ZELDA.phone, ZELDA.digits, ZELDA.email, ZELDA.words, ALIAS.name, ALIAS.phone, ALIAS.digits, ALIAS.email, 'Quimby', 'ZELDA7K'];
const PAPERS: TableNames[] = ['receiptSnapshots', 'taxDocuments', 'taxDocumentCounters', 'paperGaps'];

/** What to type into a field, going by its name. */
function wordFor(path: string, person: Person) {
  const field = path.split('.').reverse()[0].replace('[]', '');
  if (/digits/i.test(field)) return person.digits;
  if (/last4/i.test(field)) return person.digits.slice(-4);
  if (/email|recipient$|^to$/i.test(field)) return person.email;
  if (/phone/i.test(field) && !/userid|account/i.test(field)) return person.phone;
  if (/name/i.test(field) && !/filename/i.test(field)) return person.name;
  return `${person.words} ${path}`;
}
// A reply's pay card is a list, so its words are planted inside one card.
const planted = (path: string, person: Person) => {
  const word = wordFor(path, person);
  return path.endsWith('payCard') ? [{ title: word, lines: [word], label: word, url: word }] : word;
};
const marks = (paths: readonly string[], person: Person) => Object.fromEntries(paths.map(path => [path, planted(path, person)]));
const said = (person: Person) => `${person.name}, ${person.phone}, ${person.email}`;

/** One row in every table a rule names, all about `person`; answers what was written. */
async function seed(ctx: MutationCtx, person: Person, customerId: Id<'customers'>) {
  const stubs = new Map<string, string>();
  const rows: { table: TableNames; id: string }[] = [];
  const add = async <T extends TableNames>(table: T, set: Record<string, unknown>) => {
    const id = await insertRow(ctx, table, set, stubs);
    rows.push({ table, id });
    return id;
  };
  const contact = (name: string, phone: string, email: string) => ({ [name]: person.name, [phone]: person.phone, [email]: person.email });
  const rule = (table: keyof typeof ERASURE_RULES) => ERASURE_RULES[table] as ErasureRule;
  const written = (table: keyof typeof ERASURE_RULES) => ({
    ...marks([...rule(table).name ?? [], ...rule(table).erase ?? [], ...rule(table).spent ?? []], person),
    ...Object.fromEntries((rule(table).text ?? []).map(path => [path, said(person)])),
    ...Object.fromEntries((rule(table).by ?? []).map(path => [path, person.email])),
  });

  const bookingId = await add('bookings', { customerId, ...written('bookings'), stayStatus: 'checked_out', ...contact('guestName', 'guestPhone', 'guestEmail'), guestPhoneDigits: person.digits, guestEmailNormalized: person.email });
  const appointmentId = await add('appointments', { attendeeId: customerId, ...written('appointments'), status: 'completed', ...contact('guestName', 'guestPhone', 'guestEmail') });
  const orderId = await add('orders', { customerId, ...written('orders'), ...Object.fromEntries(['customerSnapshot', 'amendedCustomer'].flatMap(at => Object.entries(contact(`${at}.name`, `${at}.phone`, `${at}.email`)))) });
  const sessionId = await add('conversations', { customerId, ...written('conversations'), ...contact('visitorName', 'visitorPhone', 'visitorEmail') });
  const grantId = await add('sessionGrants', { ownerId: customerId });
  const voucherId = await add('vouchers', { customerId });
  const documentId = await add('taxDocuments', { customerId, 'buyer.name': person.name });
  await add('receiptSnapshots', { customerId, 'buyer.name': person.name });
  const visitId = await add('visits', { customerId, appointmentId, date: '2026-11-10', 'startedWithout.missing[]': person.words });

  const storageId = await ctx.storage.store(new Blob([`${person.words} picture`]));
  const thumbStorageId = await ctx.storage.store(new Blob([`${person.words} thumb`]));
  await add('customerFiles', { customerId, visitId, name: said(person), storageId, thumbStorageId, deletedAt: undefined });
  await add('customerFileTickets', { customerId, 'purpose.name': said(person), 'storageIds[]': await ctx.storage.store(new Blob([`${person.words} half`])) });

  for (const table of ['healthGoals', 'healthReviews', 'healthResults', 'healthConsents', 'visitFormAnswers', 'customerWarnings', 'bodyMaps', 'careNotes', 'visitCareEdits', 'careReads', 'resultLinks'] as const) {
    await add(table, { customerId, by: said(person), ...(table === 'resultLinks' || table === 'careReads' ? { by: 'staff', tokenHash: `${person.words}-hash` } : {}), ...(table === 'resultLinks' ? { expiresAt: NOON + 86_400_000 } : {}), ...(table === 'visitFormAnswers' ? { 'wording.name': person.words } : {}), ...(table === 'healthConsents' ? { 'shown.title': person.words } : {}) });
  }
  await add('appointmentIntakeAnswers', { appointmentId, beforeServiceAnswers: { allergy: person.words } });
  await add('setAsideIntakeAnswers', { appointmentId, customerId, answered: { date: '2026-11-20', service: 'Massage', snapshot: { revision: 'one', fields: [] }, bookingAnswers: { scent: person.words } } });
  const occupantId = await add('stayingGuests', { bookingId });
  const [first, last] = person.name.split(' ');
  await add('occupantRegistrations', { occupantId, answers: { firstName: first, lastName: last, passport: person.words } });
  await add('recordChanges', { entityType: 'customer', entityId: customerId, before: { name: person.name }, after: { notes: person.words }, reason: said(person) });
  await add('recordChanges', { entityType: 'order', entityId: orderId, before: { total: 500, customerName: person.name }, after: { total: 500, note: person.words } });

  await add('receiptLinks', { orderId });
  await add('guestPayGrants', { orderId });
  await add('chatBrowserHandoffs', { sessionId, token: person.words });
  const grant = await add('tripLinkGrants', { bookingId });
  for (const table of ['tripRecoveryDeliveries', 'guestEmailDeliveries'] as const) {
    await add(table, {
      ...(table === 'tripRecoveryDeliveries' ? { bookingId, grantId: grant } : { sourceId: bookingId, grantId: grant }),
      recipient: person.email, 'envelope.to': person.email, 'envelope.subject': said(person), 'envelope.html': said(person), 'envelope.text': said(person), issue: person.words,
    });
  }
  const jobId = await add('notificationJobs', { subjectId: bookingId, person: person.phone, tripLink: `https://villa.example/trip/${person.words}` });
  await add('whatsappSends', { jobId, to: person.digits, waId: person.digits, filled: { values: { name: person.name }, suffix: person.words } });
  await add('notificationJobs', { subjectId: appointmentId, person: person.phone, 'covers[].id': appointmentId, 'covers[].who[]': person.phone, 'told[].id': appointmentId, 'told[].who[]': person.email });
  // Staff messages are about a `day` subject under the booking's, the appointment's or the chat's id.
  for (const subjectId of [bookingId, appointmentId, sessionId]) {
    const staffJob = await add('notificationJobs', { audience: 'staff', subjectType: 'day', subjectId, person: `staff:newb:${subjectId}`, tripLink: undefined });
    await add('staffSends', { jobId: staffJob, to: person.email, subject: person.name, text: person.words });
  }
  await add('lineLinks', { ownerType: 'booking', ownerId: bookingId, lineUserId: `line ${person.words}`, accountId: person.words });
  await add('lineLinkCodes', { ownerType: 'booking', ownerId: bookingId, codeHash: person.words });
  await add('paperEvents', { documentId, customerId, 'event.kind': 'sent', 'event.channel': 'email', 'event.to': person.email });
  await add('paperRequests', { 'result.documentId': documentId, request: said(person) });
  await add('spaWaiting', { customerId, ...contact('guestName', 'guestPhone', 'guestEmail'), notes: said(person) });
  await add('customerCompanies', { customerId, ...marks(['name', 'address', 'email', 'taxId'], person) });

  const tagId = await add('customerTags', { name: 'Regular', customers: 1 });
  await add('customerTagLinks', { customerId, tagId });
  await add('customerMetrics', { customerId });
  await add('customerChase', { customerId, expiringLabel: person.words });
  await add('followUps', { customerId, title: said(person) });
  await add('customerConsents', { customerId, byName: 'Desk', by: person.email });
  await add('smsConsents', { customerId, guestName: person.name, phoneE164: person.phone });
  await add('leads', { email: person.email });
  await add('guestContactChanges', { customerId, from: person.email });
  await add('guestStayPreferences', { customerId, dietary: person.words });
  await add('guestDataRequests', { customerId, tokenIdentifier: person.email });
  await add('guestAccounts', { customerId, emailNormalized: person.email, stayIdentityName: person.name });
  await add('referralLedger', { customerId, note: person.words });
  await add('referralInviters', { customerId, code: person === ZELDA ? 'ZELDA7K' : 'ORSON7K', statusReason: person.words });
  await add('affiliateCredits', { inviterCustomerId: customerId, deviceKey: person.words });

  await add('messages', { sessionId, content: said(person) });
  await add('adminReplyAttempts', { sessionId, content: said(person), error: person.words });
  await add('channelEvents', { sessionId, messageText: said(person), recipientPhone: person.phone, profileName: person.name });
  await add('providerMessages', { sessionId, errorTitle: person.words });
  await add('staffChannelInbound', { sessionId, error: person.words });
  await add('chatUnknownQuestions', { sessionId, userQuestion: said(person), normalizedQuestion: person.words });

  // Staff's own words elsewhere: only the person's name, number and address can be told apart there.
  const note = `Call ${said(person)} back`;
  const threadId = await add('staffAssistantThreads', { title: note });
  await add('staffAssistantMessages', { threadId, text: note });
  await add('staffTaskChanges', { threadId, cancelReason: note });
  await add('staffDays', { note });
  await add('staffTimeOff', { label: note });
  await add('businessFacts', { body: note });
  await add('commerceAdjustments', { reasonText: note });
  // Labels, codes and staff names are the resort's: nothing of a guest's can be in them.
  await add('paymentAttempts', { orderId, ownerDisplayName: 'Desk Staff', fingerprint: said(person), 'refusal.message': said(person) });
  await add('bookingCreateAttempts', { bookingId, actor: person.email, fingerprint: said(person) });
  await add('appointmentFeeAttempts', { orderId, fingerprint: said(person) });
  await add('retailCartAdds', { orderId, fingerprint: said(person) });
  await add('returnPayouts', { orderId, reference: said(person) });
  await add('stayGatewayEvents', { note });
  await add('stripeCaptureReviews', { reason: note });
  await add('serviceStripeCaptureReviews', { reason: note });
  await add('occupantRegistrationEvents', { bookingId, actor: person.email });
  await add('dateBlocks', { reason: note });

  await add('staffApprovalRequests', { orderId, reason: note, 'payload.note': person.words });
  await add('sessionUses', { grantId, reasonText: said(person), 'guestFact.args.name': person.name });
  await add('voucherEntries', { voucherId, reasonText: said(person), 'guestFact.args.name': person.name });
  await add('orderAudit', { orderId, customerId, note: person.name });
  await add('orderCorrections', { orderId, customerIdBefore: customerId, reason: person.words, 'customerBefore.name': person.name, 'customerBefore.phone': person.phone });
  for (const table of ['orderReturns', 'orderRefunds', 'orderLineLinks', 'onlineRefunds'] as const) await add(table, { orderId, ...written(table), ...(table === 'onlineRefunds' ? { state: 'settled' } : table === 'orderReturns' ? { status: 'completed' } : {}) });
  await add('onlinePaymentAttempts', { orderId, 'providerRequest.input.payerEmail': person.email });
  await add('orderLines', { orderId, ...written('orderLines') });
  for (const table of ['appointmentPayments', 'appointmentPaymentCorrections', 'appointmentRefunds'] as const) {
    await add(table, { appointmentId, ...written(table), ...(table === 'appointmentRefunds' ? { status: 'recorded' } : {}) });
  }
  for (const table of ['bookingPayments', 'bookingRefunds'] as const) await add(table, { bookingId, ...written(table), ...(table === 'bookingPayments' ? { 'rangeRefund.status': 'succeeded' } : {}) });
  await add('stayRefundRequests', { paymentId: rows.find(row => row.table === 'bookingPayments')!.id });
  await add('guestTransferChecks', { bookingId, 'credit.note': person.words });
  await add('guestTransferCredits', { bookingId, note: person.words });
  await add('bookingConfirmationDeliveries', {
    bookingId, 'details.guestName': person.name, 'details.guestEmail': person.email, guestPhone: person.phone, 'envelope.to': person.email, 'envelope.html': said(person),
  });
  await add('staffChannelRefs', { sessionId, refKey: person.email });
  // Every other table with free text, linked to nobody: the name stands beside the number.
  const seeded = new Set<string>(rows.map(row => row.table));
  for (const table of Object.keys(ERASURE_RULES) as (keyof typeof ERASURE_RULES)[]) {
    if (seeded.has(table) || !rule(table).text) continue;
    await add(table, Object.fromEntries(rule(table).text!.map(path => [path, note])));
  }
  return rows;
}

async function world() {
  const base = await visitWorld(modules);
  const customer = (person: { name: string; phone: string; digits: string; email: string }, more: Record<string, unknown> = {}) => base.t.run(ctx => ctx.db.insert('customers', {
    name: person.name, phone: person.phone, phoneDigits: person.digits, phoneLast4: person.digits.slice(-4), email: person.email, emailNormalized: person.email,
    createdBy: 'test', createdAt: 1, updatedAt: 1, ...more,
  }));
  const zelda = await customer(ZELDA, { notes: ZELDA.words, birthday: '03-04', anniversary: '05-06' });
  const alias = await customer(ALIAS, { mergedInto: zelda, mergedAt: 2, archivedAt: 2, mergeReason: `Same person as ${ZELDA.name}` });
  const orson = await customer(ORSON, { notes: ORSON.words });
  await base.t.run(ctx => insertRow(ctx, 'customerMergeJobs', {
    sourceId: alias, destinationId: zelda, status: 'completed', reason: ZELDA.name, 'before.source.name': ALIAS.name, 'before.source.phone': ALIAS.phone,
    'before.destination.name': ZELDA.name, 'before.destination.email': ZELDA.email, 'before.destination.notes': ZELDA.words,
  }));
  const rows = await base.t.run(ctx => seed(ctx, ZELDA, zelda));
  await base.t.run(ctx => insertRow(ctx, 'careNotes', { customerId: alias, text: `${ZELDA.words} on the alias` }));
  const theirs = await base.t.run(ctx => seed(ctx, ORSON, orson));
  const snapshot = () => base.t.run(async ctx => Object.fromEntries(await Promise.all(theirs.map(async row => [`${row.table} ${row.id}`, await ctx.db.get(row.id as Id<TableNames>)]))));
  const start = (confirmName = ZELDA.name, id = zelda) => base.owner.mutation(api.visits.erasure.erase, { customerId: id, confirmName, operationKey: 'erase-1234' });
  const job = () => base.t.run(async ctx => (await ctx.db.query('careErasureJobs').first())!);
  /** Runs the job's own steps, up to `steps` of them. */
  const run = async (steps = 2000) => {
    for (let step = 0; step < steps; step++) {
      const row = await job();
      if (row.status !== 'running') return step;
      await base.t.mutation(internal.visits.erasureJob.step, { jobId: row._id, run: row.run });
    }
    return steps;
  };
  const look = async () => { await base.owner.mutation(api.visits.erasure.look, { customerId: zelda }); await run(); };
  /** Looks, ticks the whole list, and starts. */
  const erase = async () => {
    await look();
    const lines = await base.t.run(ctx => ctx.db.query('careErasureFinds').collect());
    for (let at = 0; at < lines.length; at += 100) await base.owner.mutation(api.visits.erasure.tick, { customerId: zelda, lines: lines.slice(at, at + 100).map(line => line._id), ticked: true });
    return start();
  };
  return { ...base, zelda, alias, orson, rows, theirs, snapshot, start, look, erase, job, run };
}

/** Every row of every table outside the issued papers, and every stored file, as one text per place. */
async function everything(t: Awaited<ReturnType<typeof world>>['t']) {
  return t.run(async ctx => {
    const found: { at: string; text: string }[] = [];
    for (const table of Object.keys(schema.tables) as TableNames[]) {
      if (PAPERS.includes(table)) continue;
      for (const row of await ctx.db.query(table).collect()) found.push({ at: table, text: JSON.stringify(row, (_key, value) => typeof value === 'bigint' ? String(value) : value) });
    }
    for (const file of await ctx.db.system.query('_storage').collect()) found.push({ at: '_storage', text: await (await ctx.storage.get(file._id))!.text() });
    return found;
  });
}
const wordsLeft = (found: { at: string; text: string }[]) => found.flatMap(({ at, text }) => HERS.filter(word => text.includes(word)).map(word => `${at}: ${word}`));

describe('erasing a customer', () => {
  it('seeds every table a rule names', async () => {
    const { rows } = await world();
    const seeded = new Set<string>([...rows.map(row => row.table), 'customers', 'customerMergeJobs']);
    expect(Object.keys(ERASURE_RULES).filter(table => !seeded.has(table))).toEqual([]);
  });

  it('leaves none of their words or files anywhere, keeps the rows the resort must, and touches nobody else', async () => {
    const at = await world();
    const before = await at.snapshot();
    const papers = () => at.t.run(async ctx => [await ctx.db.query('taxDocuments').collect(), await ctx.db.query('receiptSnapshots').collect()]);
    const issued = await papers();
    // The words really are in every one of these tables first. These few hold only the link to the customer.
    const BARE = ['receiptLinks', 'guestPayGrants', 'vouchers', 'sessionGrants', 'customerTagLinks', 'customerMetrics', 'stayingGuests', 'tripLinkGrants', 'customerTags', 'taxDocuments', 'receiptSnapshots', 'careReads', 'stayRefundRequests'];
    const places = new Set(wordsLeft(await everything(at.t)).map(found => found.split(':')[0]));
    expect(Object.keys(ERASURE_RULES).filter(table => !places.has(table) && !BARE.includes(table))).toEqual([]);
    await at.erase();
    await at.run();

    expect([...new Set(wordsLeft(await everything(at.t)))]).toEqual([]);
    expect(await at.snapshot()).toEqual(before);
    expect(await papers()).toEqual(issued);
    await at.t.run(async ctx => {
      for (const id of [at.zelda, at.alias]) {
        const profile = (await ctx.db.get(id))!;
        expect(profile).toMatchObject({ name: 'Erased customer' });
        expect(profile.erasingAt).toBeUndefined();
        expect(profile.erasedAt).toBe(NOON);
        expect(profile.archivedAt).toBeDefined();
      }
      const [stay] = await ctx.db.query('bookings').withIndex('by_customerId_and_checkIn', q => q.eq('customerId', at.zelda)).collect();
      expect(stay.guestName).toBe('Erased customer');
      const [visit] = await ctx.db.query('appointments').withIndex('by_attendeeId_and_start', q => q.eq('attendeeId', at.zelda)).collect();
      expect(visit.guestName).toBe('Erased customer');
      // The money history of the bill stays, without the words.
      const bill = (await ctx.db.query('recordChanges').collect()).filter(row => row.entityType === 'order');
      expect(bill.map(row => row.before)).toContainEqual({ total: 500 });
      expect((await ctx.db.query('customerTags').collect()).map(tag => tag.customers).sort()).toEqual([0, 1]);
    });
    const job = await at.job();
    expect(job).toMatchObject({ status: 'completed' });
    expect(job.identity).toBeUndefined();
    expect(job.removed).toBeGreaterThan(50);
  });

  it('goes on after a stop at any point, and a second run changes nothing', async () => {
    const at = await world();
    const before = await at.snapshot();
    await at.erase();
    // Stop after each few steps: the old chain is dead, the job resumes from what it saved.
    while ((await at.job()).status === 'running') {
      await at.run(7);
      if ((await at.job()).status !== 'running') break;
      vi.setSystemTime(Date.now() + 11 * 60_000);
      const stopped = await at.job();
      expect(await at.t.mutation(internal.visits.erasureJob.resumeStale, {})).toBe(1);
      await at.t.mutation(internal.visits.erasureJob.step, { jobId: stopped._id, run: stopped.run });
      expect((await at.job()).stage).toBe(stopped.stage);
    }
    expect(wordsLeft(await everything(at.t))).toEqual([]);
    expect(await at.snapshot()).toEqual(before);

    const after = await everything(at.t);
    expect(await at.start('anything')).toEqual({ state: 'completed' });
    expect(await everything(at.t)).toEqual(after);
  });

  it('is closed to everyone from the moment it is asked, and needs the owner and the exact name', async () => {
    const at = await world();
    const manager = await at.person('manager', undefined, { role: 'manager' });
    const reader = await at.person('nurse', ['care', 'openAll', 'healthSee', 'setup']);
    for (const client of [manager, reader]) {
      await expect(client.mutation(api.visits.erasure.erase, { customerId: at.zelda, confirmName: ZELDA.name, operationKey: 'erase-1234' })).rejects.toThrow();
      await expect(client.mutation(api.visits.erasure.look, { customerId: at.zelda })).rejects.toThrow();
      await expect(client.mutation(api.visits.erasure.tick, { customerId: at.zelda, lines: 'numberNow', ticked: true })).rejects.toThrow();
      await expect(client.query(api.visits.erasure.status, { customerId: at.zelda })).rejects.toThrow();
      await expect(client.query(api.visits.erasure.lines, { customerId: at.zelda, paginationOpts: { numItems: 5, cursor: null } })).rejects.toThrow();
    }
    await expect(at.start()).rejects.toThrow(/Look for their records first/);
    await at.look();
    await expect(at.start('Zelda')).rejects.toThrow(/exactly as shown/);
    expect(await at.start('  zelda  QUIMBY ', at.alias)).toEqual({ state: 'running' });
    await expect(reader.query(api.visits.care.history, { customerId: at.zelda, limit: 5 })).rejects.toThrow();
    await expect(at.owner.mutation(api.visits.files.beginUpload, { customerId: at.zelda, takenAt: NOON, purpose: { kind: 'photo', area: 'massage', sensitivity: 'plain' } })).rejects.toThrow();
    await at.t.run(async ctx => {
      expect((await ctx.db.query('guestAccounts').collect()).filter(row => row.customerId === at.zelda)).toEqual([]);
      for (const link of await ctx.db.query('resultLinks').collect()) if (link.customerId === at.zelda) expect(link.revokedAt).toBeDefined();
    });
    expect(await at.owner.query(api.visits.erasure.status, { customerId: at.zelda })).toMatchObject({ state: 'running' });
  });

  it('forgets that their email came back, not that a number asked us to stop', async () => {
    const at = await world();
    await at.t.run(async ctx => {
      for (const [app, address] of [['email', ZELDA.email], ['email', ALIAS.email], ['email', ORSON.email], ['whatsapp', ZELDA.digits]] as const) await ctx.db.insert('notificationStops', { app, address, at: 1, why: app === 'email' ? 'returned' : 'asked' });
    });
    await at.look();
    expect(await at.t.run(async ctx => (await ctx.db.query('notificationStops').collect()).length)).toBe(4);
    await at.start();
    await at.run();
    expect((await at.t.run(ctx => ctx.db.query('notificationStops').collect())).map(stop => stop.address)).toEqual([ORSON.email, ZELDA.digits]);
  });

  it('leaves an erased record that can be neither restored nor edited', async () => {
    const at = await world();
    await at.erase();
    await at.run();
    const read = () => at.owner.query(api.pos.customers.getCustomer, { customerId: at.zelda });
    const profile = (await read())!;
    expect(profile).toMatchObject({ name: 'Erased customer', erased: true });
    const revision = profile.revision;
    await expect(at.owner.mutation(api.pos.customers.setCustomerArchived, { customerId: at.zelda, archived: false, expectedRevision: revision })).rejects.toThrow('can’t be restored');
    await expect(at.owner.mutation(api.pos.customers.updateCustomer, { customerId: at.zelda, expectedRevision: revision, name: 'Zelda Quimby' })).rejects.toThrow('was erased');
  });
});

describe('erasing one of two people who share something', () => {
  /** Zelda and Orson, with nothing else in the database. */
  async function pair(shared: { phone?: boolean; email?: boolean } = {}) {
    const at = await erasureWorld(modules, ZELDA);
    return { ...at, zelda: at.customerId, other: await at.customer({ ...ORSON, phone: shared.phone ? ZELDA.phone : ORSON.phone, email: shared.email ? ZELDA.email : ORSON.email }) };
  }
  const contactOf = (person: { name: string; phone: string; email: string }) => ({ guestName: person.name, guestPhone: person.phone, guestEmail: person.email });

  it('forgets the LINE id that asked us to stop, unless another guest’s booking is linked to it', async () => {
    const at = await pair();
    const link = async (customerId: typeof at.zelda, lineUserId: string) => {
      const bookingId = await at.insert('bookings', { customerId, stayStatus: 'checked_out' });
      await at.insert('lineLinks', { ownerType: 'booking', ownerId: bookingId, lineUserId, linkedAt: 1, endedAt: undefined });
    };
    await link(at.zelda, 'Uhers');
    await link(at.zelda, 'Ushared');
    await link(at.other, 'Ushared');
    await at.insert('conversations', { customerId: at.zelda, channel: 'line', channelRecipientId: 'Uchat' });
    await at.t.run(async ctx => {
      for (const address of ['Uhers', 'Ushared', 'Uchat', 'Uothers']) await ctx.db.insert('notificationStops', { app: 'line', address, at: 1, why: 'asked' });
    });
    await at.erase();
    expect((await at.t.run(ctx => ctx.db.query('notificationStops').collect())).map(stop => stop.address)).toEqual(['Ushared', 'Uothers']);
  });

  it.each([['only ticked for them', undefined, []], ['somebody else’s', 'other', ['Uticked']]] as const)('the LINE linked to a stay that is %s', async (_name, whose, left) => {
    const at = await pair();
    // Under their name, with nothing else of theirs on it.
    const bookingId = await at.insert('bookings', { customerId: whose && at.other, guestName: ZELDA.name, guestPhone: '+66810009999', guestEmail: 'someone@example.com', stayStatus: 'checked_out' });
    await at.insert('lineLinks', { ownerType: 'booking', ownerId: bookingId, lineUserId: 'Uticked', linkedAt: 1, endedAt: undefined });
    await at.erase(bookingId);
    expect((await at.t.run(ctx => ctx.db.query('lineLinks').collect())).map(link => link.lineUserId)).toEqual(left);
  });

  it('forgets a block noted for the chat a booking was made in, also when that chat names no customer', async () => {
    const at = await pair();
    const chatSessionId = await at.insert('conversations', { customerId: undefined, channel: 'line', channelRecipientId: 'Uchatonly' });
    await at.insert('bookings', { customerId: at.zelda, stayStatus: 'checked_out', source: 'line', chatSessionId });
    await at.t.run(async ctx => { await ctx.db.insert('notificationStops', { app: 'line', address: 'Uchatonly', at: 1, why: 'asked' }); });
    await at.erase();
    expect(await at.t.run(ctx => ctx.db.query('notificationStops').collect())).toEqual([]);
  });

  it('the same email on two people: that it came back still counts for the other one', async () => {
    const at = await pair({ email: true });
    const stop = await at.insert('notificationStops', { app: 'email', address: ZELDA.email, at: 1, why: 'returned' });
    await at.erase();
    expect(await at.texts([stop])).toHaveLength(1);
    expect((await at.texts([stop]))[0]).toContain(ZELDA.email);
  });

  it('a shared bill: the payer keeps their bill when the friend on a line is erased', async () => {
    const at = await pair();
    const bill = await at.insert('orders', { customerId: at.other, 'customerSnapshot.name': ORSON.name, 'customerSnapshot.phone': ORSON.phone });
    const hers = await at.insert('orderLines', { orderId: bill, 'coverage.attendeeId': at.zelda, staffNote: `${ZELDA.words} for ${ZELDA.name}`, name: 'Massage' });
    const his = await at.insert('orderLines', { orderId: bill, staffNote: 'keepme extra towel', name: 'Tea' });
    const before = await at.texts([bill, his]);
    await at.erase();
    expect(await at.texts([bill, his])).toEqual(before);
    expect((await at.get(hers))!.staffNote).toBeUndefined();
  });

  it('a party of two booked by one of them: the booker’s name and number stay on the other guest’s row, which is listed', async () => {
    const at = await pair();
    // Orson booked both; Zelda is the guest of the second.
    const own = await at.insert('appointments', { attendeeId: at.other, ...contactOf(ORSON), notes: 'keepme deep pressure' });
    const hers = await at.insert('appointments', { attendeeId: at.zelda, ...contactOf(ORSON), notes: `${ZELDA.words} sore neck`, status: 'completed' });
    const intake = await at.insert('appointmentIntakeAnswers', { appointmentId: own, beforeServiceAnswers: { allergy: 'keepme none' } });
    const before = await at.texts([own, intake]);
    await at.erase();
    expect(await at.texts([own, intake])).toEqual(before);
    expect(await at.get(hers)).toMatchObject(contactOf(ORSON));
    expect((await at.get(hers))!.notes).toBeUndefined();
    expect(await at.listed()).toEqual({ [hers]: 'anotherName' });
  });

  it('one appointment that had two guests: what each answered is theirs, and the questions stay with the booking', async () => {
    const at = await pair();
    const field = { key: 'allergy', label: 'Allergy', type: 'text', purpose: 'x', subject: 'activity', stage: 'beforeService', audience: ['desk'], visibility: 'standard', required: true };
    const visit = await at.insert('appointments', { attendeeId: at.other, ...contactOf(ORSON), status: 'arrived', intakeRevision: 'one' });
    const now = await at.insert('appointmentIntakeAnswers', { appointmentId: visit, 'snapshot.fields': [field], beforeServiceAnswers: undefined });
    const answered = (allergy: string) => ({ date: '2026-11-20', service: 'Massage', snapshot: { revision: 'one', fields: [] }, bookingAnswers: {}, beforeServiceAnswers: { allergy } });
    const his = await at.insert('setAsideIntakeAnswers', { appointmentId: visit, customerId: at.other, answered: answered('keepme none') });
    const hers = await at.insert('setAsideIntakeAnswers', { appointmentId: visit, customerId: at.zelda, answered: answered('peanut') });
    const before = await at.texts([his, now]);
    await at.erase();
    expect(await at.texts([his, now])).toEqual(before);
    // Only when: the other guest's answers count from then on.
    const { _id, _creationTime, at: when, ...left } = (await at.get(hers))!;
    expect([_id, typeof _creationTime, typeof when, left]).toEqual([hers, 'number', 'number', { appointmentId: visit }]);
  });

  it('a booking of theirs nobody closed keeps its questions without an answer; one that is over keeps nothing', async () => {
    const at = await pair();
    const field = (key: string, stage: string) => ({ key, label: key, type: 'text', purpose: 'x', subject: 'activity', stage, audience: ['desk'], visibility: 'standard', required: true });
    const [open, over] = await Promise.all((['booked', 'completed'] as const).map(async status => {
      const appointmentId = await at.insert('appointments', { attendeeId: at.zelda, ...contactOf(ZELDA), status, start: 1000, end: 2000, blockedUntil: 2000 });
      return at.insert('appointmentIntakeAnswers', { appointmentId, revision: 3, 'snapshot.fields': [field('scent', 'booking'), field('oil', 'beforeService')], bookingAnswers: { scent: 'rose' }, beforeServiceAnswers: { oil: 'peanut' } });
    }));
    await at.erase();
    expect(await at.get(open)).toMatchObject({ revision: 4, bookingAnswers: {}, snapshot: { fields: [{ key: 'scent', stage: 'beforeService' }, { key: 'oil', stage: 'beforeService' }] } });
    expect(await at.get(open)).not.toHaveProperty('beforeServiceAnswers');
    expect(await at.get(over)).toBeNull();
  });

  it('the same phone on two people: nothing of the other one changes, and the owner is told it was not searched', async () => {
    const at = await pair({ phone: true });
    const his = [
      at.other as string, await at.insert('appointments', { attendeeId: at.other, ...contactOf({ ...ORSON, phone: ZELDA.phone }) }),
      await at.insert('bookings', { guestName: ORSON.name, guestPhone: ZELDA.phone, adminNotes: `keepme ring ${ZELDA.phone}` }), await at.insert('rateLimits', { key: `chat:${ZELDA.phone}` }),
    ];
    const before = await at.texts(his);
    await at.erase();
    expect(await at.texts(his)).toEqual(before);
    expect((await at.status()).unsearched).toEqual(['shared']);
  });

  it('a family stay: hers goes, the relative’s registration and bookings on her number are listed and stay', async () => {
    const at = await pair();
    const stay = await at.insert('bookings', { customerId: at.zelda, ...contactOf(ZELDA), stayStatus: 'checked_out' });
    const [first, last] = ZELDA.name.split(' ');
    const herself = await at.insert('occupantRegistrations', { occupantId: await at.insert('stayingGuests', { bookingId: stay }), answers: { firstName: first, lastName: last } });
    const child = await at.insert('occupantRegistrations', { occupantId: await at.insert('stayingGuests', { bookingId: stay }), answers: { firstName: 'Iris', lastName: last, passport: 'keepme' } });
    const relative = await at.insert('bookings', { guestName: 'Rowan Vale', guestPhone: ZELDA.phone, adminNotes: 'keepme cot' });
    const unlinkedHers = await at.insert('bookings', { guestName: ZELDA.name, guestPhone: ZELDA.phone });
    const before = await at.texts([child, relative, unlinkedHers]);
    await at.erase();
    expect(await at.get(herself)).toBeNull();
    expect(await at.texts([child, relative, unlinkedHers])).toEqual(before);
    expect(await at.listed()).toEqual({ [child]: 'anotherName', [relative]: 'numberNow', [unlinkedHers]: 'numberNow' });
  });

  it('the waiting list: hers goes; one that was only typed is listed, and goes whole when ticked', async () => {
    const at = await pair();
    const waits = (fields: Record<string, unknown>) => at.insert('spaWaiting', { date: '2026-11-13', goneAt: undefined, booked: undefined, ...fields });
    const hers = await waits({ customerId: at.zelda, guestName: ZELDA.name, guestPhone: ZELDA.phone, notes: 'keepme' });
    const typed = await waits({ guestName: ZELDA.name, guestPhone: ZELDA.phone, notes: 'keepme' }), his = await waits({ customerId: at.other, guestName: ORSON.name, guestPhone: ORSON.phone });
    await at.look();
    expect(await at.listed()).toEqual({ [typed]: 'numberNow' });
    await at.tick(typed);
    await at.start();
    await at.finish();
    expect([await at.get(hers), await at.get(typed), (await at.get(his))?._id]).toEqual([null, null, his]);
  });

  it('a friend keeps their invitation’s discount and, when ticked, loses only her name on it', async () => {
    const at = await pair();
    const booking = await at.insert('bookings', { customerId: at.other, ...contactOf(ORSON), 'promotion.code': 'SAVE', 'promotion.invite.customerId': at.zelda, 'promotion.invite.firstName': 'Zelda', 'promotion.invite.code': 'ZELDA7K' });
    await at.insert('referralInviters', { customerId: at.zelda, code: 'ZELDA7K' });
    await at.look();
    expect(await at.listed()).toEqual({ [booking]: 'invite' });
    await at.tick(booking);
    await at.start();
    await at.finish();
    const after = (await at.get(booking))!;
    expect(after.promotion?.invite).toMatchObject({ firstName: '', code: '' });
    expect(after).toMatchObject({ ...contactOf(ORSON), promotion: { code: 'SAVE' } });
  });
});
