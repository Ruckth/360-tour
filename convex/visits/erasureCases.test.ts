// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { NOON } from '../testing/customerVisit.test-support';
import { insertRow } from '../../tests/support/schema-rows';
import { erasureWorld, guestOf, PAST_STAY, profileOf, type Person } from '../testing/erasure.test-support';
import { addWords, emptyIdentity, finder } from './private/erasure/identity';
import { MAX_TRIES } from './private/erasure/restart';
import { heldRecords } from './private/held';
import { prepareCareMerge } from './private/merge';

// Invented people and an invented shop.
const modules = Object.fromEntries(Object.entries(import.meta.glob('../**/*.ts')).map(([path, load]) => [path.replace(/^\.\//, '../visits/'), load]));

beforeEach(() => {
  vi.useFakeTimers({ now: NOON });
  vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true');
  vi.stubEnv('CUSTOMER_ERASE_ENABLED', 'true');
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

const NAME = 'Zelda Quimby';
const PHONE = '+66 81 234 9911';
const DIGITS = '66812349911';
const EMAIL = 'zelda@quimby.example';
const PAST = '2026-10-01';
const DAY = 86_400_000;

const person = (name: string, phone: string, email: string): Person => ({ name, phone, email });
const guest = (name: string, phone: string, email: string) => guestOf({ name, phone, email });
const HER = guest(NAME, PHONE, EMAIL);
const pastStay = PAST_STAY;
const world = async (her: Person = { name: NAME, phone: PHONE, email: EMAIL }) => { const at = await erasureWorld(modules, her); return { ...at, zelda: at.customerId }; };

describe('other people who share her name', () => {
  it('a stranger, another customer, a therapist and a service are left byte for byte', async () => {
    const at = await world();
    const stranger = guest(NAME, '+66 89 000 0001', 'other@example.com');
    const namesake = await at.customer(person('Zelda M Quimby', '+66 89 000 0002', 'namesake@example.com'));
    const staff = await at.insert('staff', { name: NAME });
    const theirs = [
      namesake as string,
      staff as string,
      await at.insert('bookings', { ...stranger, ...pastStay, adminNotes: `${NAME} likes the corner villa` }),
      await at.insert('appointments', { ...stranger, staffNameSnapshot: NAME, serviceNameSnapshot: 'Massage' }),
      await at.insert('conversations', { visitorName: NAME, visitorPhone: stranger.guestPhone, visitorId: 'whatsapp:66890000001', channel: 'whatsapp' }),
      await at.insert('bookings', { customerId: namesake, ...guest(NAME, '+66 89 000 0002', 'namesake@example.com'), ...pastStay }),
      await at.insert('orders', { customerId: namesake, 'customerSnapshot.name': NAME }),
      await at.insert('businessFacts', { title: 'Team', body: `${NAME} leads the massage team` }),
      await at.insert('commissionEntries', { label: NAME }),
    ];
    const before = await at.texts(theirs);
    await at.erase();
    expect(await at.texts(theirs)).toEqual(before);
    // What says her name is listed for the owner, with a way to look; the namesake's own rows are not.
    expect(await at.listed()).toEqual({ [theirs[2]]: 'sameName', [theirs[3]]: 'sameName', [theirs[4]]: 'sameName', [theirs[7]]: 'sameName' });
    expect((await at.lines()).find(line => line.kind === 'stay')).toMatchObject({ href: `/admin/hotel?booking=${theirs[2]}`, name: null, around: null });
    expect(JSON.stringify([await at.status(), await at.lines(), await at.job()])).not.toContain('Quimby');
  });

  it('a customer called Rose: service and therapist names stay, her own notes lose her name', async () => {
    const at = await world({ name: 'Rose', phone: PHONE, email: EMAIL });
    const therapist = await at.insert('staff', { name: 'Rose' });
    const bill = await at.insert('orders', { customerId: at.zelda, 'customerSnapshot.name': 'Rose' });
    const line = await at.insert('orderLines', { orderId: bill, name: 'Rose bath', staffName: 'Rose', staffNote: 'Rose wants it warm' });
    const history = await at.insert('recordChanges', { entityType: 'order', entityId: bill, before: { name: 'Rose bath', staffName: 'Rose', guestName: 'Rose', note: 'for Rose' }, after: { name: 'Rose bath', total: 900 } });
    const points = await at.insert('pointsEntries', { customerId: at.zelda, label: 'Rose bath' });
    const before = await at.texts([therapist, points]);
    await at.erase();
    expect(await at.texts([therapist, points])).toEqual(before);
    expect(await at.get(line)).toMatchObject({ name: 'Rose bath', staffName: 'Rose' });
    expect((await at.get(bill))!.customerSnapshot!.name).toBe('Erased customer');
    expect((await at.get(history))!.before).toEqual({ name: 'Rose bath', staffName: 'Rose' });
    expect((await at.get(history))!.after).toEqual({ name: 'Rose bath', total: 900 });
  });
});

describe('her own details, former ones too', () => {
  it('takes her former name and number off older linked rows, and her own WhatsApp chat', async () => {
    const at = await world();
    const old = { name: 'Zed Marsh', phone: '+66 87 555 1200', email: 'zed@marsh.example' };
    await at.insert('recordChanges', { entityType: 'customer', entityId: at.zelda, before: old, after: { name: NAME, phone: PHONE, email: EMAIL } });
    const stay = await at.insert('bookings', { customerId: at.zelda, ...guest(old.name, old.phone, old.email), ...pastStay, adminNotes: `${old.name} rang from ${old.phone}` });
    const visit = await at.insert('appointments', { attendeeId: at.zelda, ...guest(old.name, old.phone, old.email), status: 'completed' });
    const note = await at.insert('businessFacts', { body: `Old number ${old.phone}` });
    const chat = await at.insert('conversations', { channel: 'whatsapp', visitorId: `whatsapp:${DIGITS}`, visitorName: 'zq 🌸', channelRecipientId: DIGITS });
    const message = await at.insert('messages', { sessionId: chat, content: 'my knee hurts' });
    const oldChat = await at.insert('conversations', { channel: 'whatsapp', visitorId: 'whatsapp:66875551200', visitorName: 'zq' });
    await at.look();
    expect(await at.listed()).toEqual({ [note]: 'numberBefore', [chat]: 'numberNow', [oldChat]: 'numberBefore' });
    await at.tick(note, chat, oldChat);
    await at.start();
    await at.finish();
    expect(await at.get(stay)).toMatchObject({ guestName: 'Erased customer', guestPhone: '' });
    expect((await at.get(stay))!.adminNotes).toBeUndefined();
    expect(await at.get(visit)).toMatchObject({ guestName: 'Erased customer', guestPhone: '' });
    expect((await at.get(note))!.body).toBe('Old number Erased customer');
    for (const id of [chat, oldChat]) expect((await at.get(id))!.visitorName).toBe('Erased customer');
    expect((await at.get(message))!.content).toBe('');
    const rows = await at.all();
    for (const word of ['Zed Marsh', '87 555 1200', 'zed@marsh', 'zq', 'knee', DIGITS]) expect(rows.filter(row => row.text.includes(word)).map(row => row.table), word).toEqual([]);
  });

  it('a chat from a number somebody else has too is not taken for hers', async () => {
    const at = await world();
    await at.customer(person('Marlow Quimby', PHONE, 'marlow@example.com'));
    const chat = await at.insert('conversations', { channel: 'whatsapp', visitorId: `whatsapp:${DIGITS}`, visitorName: 'Marlow' });
    const before = await at.get(chat);
    await at.erase();
    expect(await at.get(chat)).toEqual(before);
  });

  it('removes every spelling of her number and name', () => {
    const identity = emptyIdentity();
    addWords(identity, { name: NAME, phone: PHONE, email: EMAIL });
    addWords(identity, { name: 'สมชาย ใจดี', phone: '081 234 9911' });
    addWords(identity, { name: '李明' });
    const { without } = finder(identity);
    const left = [
      '0812349911 10:00', 'call 0812349911 0899999999', 'tel0812349911', '081/234/9911', '๐๘๑-๒๓๔-๙๙๑๑', '+66 (0)81 234 9911', '+66812349911', '081.234.9911',
      '081–234–9911', '081\u2011234\u20119911', '081\u00a0234\u00a09911', '081 — 234 — 9911',
      'Quimby, Zelda', 'คุณสมชาย ใจดี', 'โทรหาคุณสมชายใจดีด้วย', 'คุณZelda Quimby', '李明さん', `mail ${EMAIL}.`,
    ].map(text => [text, without(text)] as const)
      .filter(([, out]) => /2349911|234.9911|๒๓๔|Zelda|Quimby|สมชาย|李明|zelda@/.test(out));
    expect(left).toEqual([]);
    expect(without('0812349911 0899999999')).toBe('Erased customer 0899999999');
    // Not her number: more digits on either side.
    expect(without('ref 108123499112')).toBe('ref 108123499112');
  });

  it('finds a number written with long dashes or no-break spaces in somebody’s note', async () => {
    const at = await world();
    const notes = [await at.insert('businessFacts', { body: 'Ring 081–234–9911 first' }), await at.insert('staffDays', { note: 'Ring 081\u00a0234\u00a09911 first' })];
    await at.erase(...notes);
    expect((await at.get(notes[0]) as { body: string }).body).toBe('Ring Erased customer first');
    expect((await at.get(notes[1]) as { note: string }).note).toBe('Ring Erased customer first');
  });

  it('a registration goes only by the stay’s link and the name on the document', async () => {
    const at = await world();
    const stay = await at.insert('bookings', { customerId: at.zelda, ...HER, ...pastStay });
    const own = await at.insert('occupantRegistrations', { occupantId: await at.insert('stayingGuests', { bookingId: stay }), answers: { legalName: 'QUIMBY Zelda May', passport: 'AA000111' } });
    const unclear = await at.insert('occupantRegistrations', { occupantId: await at.insert('stayingGuests', { bookingId: stay }), answers: { legalName: 'เซลด้า ควิมบี้', passport: 'BB000222' } });
    // On a friend's stay, with her number in the answers: the friend's paperwork.
    const friends = await at.insert('occupantRegistrations', { occupantId: await at.insert('stayingGuests', { bookingId: await at.insert('bookings', { ...guest('Orson Pike', '+66 89 111 2233', 'orson@example.com'), ...pastStay }) }), answers: { legalName: 'Orson Pike', emergencyPhone: PHONE } });
    await at.look();
    expect(await at.lines()).toMatchObject([{ kind: 'registration', reason: 'numberNow' }, { kind: 'registration', reason: 'anotherName', name: 'เซลด้า ควิมบี้ BB000222', href: `/admin/hotel?booking=${stay}` }]);
    await at.tick(unclear);
    await at.start();
    await at.finish();
    expect(await at.get(own)).toBeNull();
    expect(await at.get(unclear)).toBeNull();
    expect(await at.get(friends)).not.toBeNull();
  });

  it('copies of typed requests on her rows go, and the same request sent again is refused', async () => {
    const at = await world();
    const stay = await at.insert('bookings', { customerId: at.zelda, ...HER, ...pastStay, propertyId: at.propertyId, status: 'cancelled', total: 1000, amountPaid: 1000, paymentStatus: 'paid', currency: 'THB' });
    await at.insert('bookingPayments', { bookingId: stay, amount: 1000, refunded: 0, currency: 'THB', status: 'recorded', effectiveAt: NOON - DAY, recordedAt: NOON - DAY });
    const visit = await at.insert('appointments', { attendeeId: at.zelda, ...HER, status: 'completed' });
    const words = `${NAME} asked, ${PHONE}`;
    const rows = [
      await at.insert('appointmentPaymentCorrections', { appointmentId: visit, requestFingerprint: words, reason: words }),
      await at.insert('bookingCreateAttempts', { bookingId: stay, fingerprint: 'Zelda|1' }), await at.insert('guestTransferCredits', { bookingId: stay, reference: `FROM ${NAME}` }), await at.insert('branches', { stateReason: 'closed' }),
    ];
    const refund = { bookingId: stay, amount: 100, currency: 'THB', method: 'cash' as const, reason: words, idempotencyKey: 'refund-refund-refund', expectedRevision: 0 };
    expect(await at.owner.mutation(api.bookings.commands.recordRefund.recordRefund, refund)).toMatchObject({ replayed: false });
    expect(await at.owner.mutation(api.bookings.commands.recordRefund.recordRefund, refund)).toMatchObject({ replayed: true });
    await at.erase();
    const after = await at.texts(rows);
    for (const text of after) expect(text).not.toMatch(/Zelda|234 9911/);
    expect(after[0]).toContain('"requestFingerprint":"erased"');
    expect(after[1]).toContain('"fingerprint":"erased"');
    await expect(at.owner.mutation(api.bookings.commands.recordRefund.recordRefund, refund)).rejects.toThrow('already used for a different refund');
    const refunds = await at.t.run(ctx => ctx.db.query('bookingRefunds').collect());
    expect(refunds).toMatchObject([{ amount: 100, reason: '', requestFingerprint: 'erased' }]);
  });

  it('stops her old booking links, and says once that something about her changed', async () => {
    const at = await world();
    const stay = await at.insert('bookings', { customerId: at.zelda, ...HER, ...pastStay, accessToken: 'old-link', revision: 4 });
    const visit = await at.insert('appointments', { attendeeId: at.zelda, ...HER, status: 'completed', accessToken: 'old-visit' });
    const audit = { appointmentId: visit, at: NOON, actor: 'desk@example.com', kind: 'details', currencyBefore: 'THB', currencyAfter: 'THB' };
    const history = await at.insert('recordChanges', { entityType: 'appointment', entityId: visit, appointmentId: visit, appointmentAudit: { ...audit, changes: [
      { field: 'guestName', from: 'Zed', to: NAME }, { field: 'guestPhone', from: '1', to: PHONE }, { field: 'price', from: 900, to: 950 },
    ] } });
    await at.erase();
    expect((await at.get(stay))!.accessToken).not.toBe('old-link');
    expect((await at.get(visit))!.accessToken).not.toBe('old-visit');
    // A form opened before can't save over the erasing.
    expect((await at.get(stay))!.revision).toBeGreaterThan(4);
    expect((await at.get(history))!.appointmentAudit!.changes).toEqual([{ field: 'price', from: 900, to: 950 }, { field: 'guest details', from: null, to: null }]);
  });
});

type World = Awaited<ReturnType<typeof world>>;
const past = (at: World) => at.insert('bookings', { customerId: at.zelda, ...HER, ...pastStay });

describe('before, during and after', () => {
  it('refuses while a stay, a visit or a bill is still open, and names each with what to do and its page', async () => {
    const at = await world();
    const stay = await at.insert('bookings', { customerId: at.zelda, ...HER, checkIn: '2026-11-20', checkOut: '2026-11-22', status: 'confirmed' });
    const bill = await at.insert('orders', { customerId: at.zelda, status: 'draft', hasItems: true });
    // Since yesterday, never finished.
    const visit = await at.insert('appointments', { attendeeId: at.zelda, ...HER, status: 'in_service', start: NOON - DAY, end: NOON - DAY + 1 });
    await at.insert('pointsAccounts', { customerId: at.zelda, balance: 120 });
    const preview = await at.owner.query(api.visits.erasure.preview, { customerId: at.zelda });
    expect(preview.points).toBe(120);
    expect(preview.blockers.map(item => [item.todo, item.href])).toEqual([
      ['Wait until it is over, or cancel it.', `/admin/hotel?booking=${stay}`], ['Finish the service.', `/admin/staff/calendar?date=2026-11-09&appointment=${visit}`], ['Take payment, or discard the bill.', `/admin/checkout?order=${bill}`],
    ]);
    // Looking changes nothing, so it may go first.
    await at.look();
    await expect(at.start()).rejects.toThrow(/Finish these first/);
    expect((await at.get(at.zelda))!.name).toBe(NAME);
  });

  it.each([
    ['a bank transfer waiting for staff', async (at: World) => { await at.insert('guestTransferChecks', { bookingId: await past(at), state: 'submitted', reference: 'R1' }); }, 'Bank transfer R1', '/admin/transfers'],
    ['a transfer for her bill', async (at: World) => { await at.insert('guestTransferChecks', { orderId: await at.insert('orders', { customerId: at.zelda, status: 'paid' }), state: 'submitted', reference: 'R2' }); }, 'Bank transfer R2', '/admin/transfers'],
    ['a stay refund on its way', async (at: World) => { const paymentId = await at.insert('bookingPayments', { bookingId: await past(at), 'rangeRefund.status': 'pending' }); await at.t.run(ctx => ctx.db.insert('stayRefundRequests', { paymentId: paymentId as Id<'bookingPayments'>, requestedAt: NOON })); }, 'Refund for', '/admin/hotel?booking='],
    ['a refund Stripe is still sending', async (at: World) => { await at.insert('stayGatewayEvents', { bookingId: await past(at), kind: 'refund_pending', state: 'waiting', eventCreated: NOON / 1000, nextCheckAt: NOON + DAY }); }, 'Refund for', '/admin/hotel?booking='],
    ['an open card page for a visit', async (at: World) => { await at.insert('appointments', { attendeeId: at.zelda, ...HER, status: 'completed', stripeCheckoutExpiresAt: NOON + 60_000 }); }, 'Card payment page for', '/admin/staff/calendar?'],
    ['an open card page for a stay', async (at: World) => { await at.insert('bookings', { customerId: at.zelda, ...HER, ...pastStay, stripeCheckoutExpiresAt: NOON + 60_000 }); }, 'Card payment page for', '/admin/hotel?booking='],
    ['an online refund under way', async (at: World) => { await at.insert('onlineRefunds', { orderId: await at.insert('orders', { customerId: at.zelda, status: 'paid' }), state: 'accepted_by_provider' }); }, 'Online refund on', '/admin/checkout?order='],
    ['a return that was started', async (at: World) => { await at.insert('orderReturns', { orderId: await at.insert('orders', { customerId: at.zelda, status: 'paid', hasItems: true }), status: 'authorized' }); }, 'Return on', '/admin/checkout?order='],
    ['a payment on a bill', async (at: World) => { const order = await at.insert('orders', { customerId: at.zelda, status: 'draft' }); await at.t.run(async ctx => { await ctx.db.patch(order, { activeAttemptId: await insertRow(ctx, 'paymentAttempts', { orderId: order }) }); }); }, 'Payment on', '/admin/checkout?order='],
  ] as const)('%s stops the start, also when it comes after the look', async (_what, arrange, label, href) => {
    const at = await world();
    await at.look();
    await arrange(at);
    const { blockers } = await at.owner.query(api.visits.erasure.preview, { customerId: at.zelda });
    expect(blockers).toHaveLength(1);
    expect(blockers[0].label).toContain(label);
    expect(blockers[0].href).toContain(href);
    expect(blockers[0].todo).not.toBe('');
    await expect(at.start()).rejects.toThrow(/Finish these first/);
  });

  it('the same of somebody else, or long over, stops nobody', async () => {
    const at = await world();
    const other = await at.customer(person('Orson Pike', '+66 89 111 2233', 'orson@example.com'));
    const theirs = await at.insert('bookings', { customerId: other, ...pastStay });
    await at.insert('guestTransferChecks', { bookingId: theirs, state: 'submitted' });
    await at.insert('onlineRefunds', { orderId: await at.insert('orders', { customerId: other }), state: 'requested' });
    await at.insert('onlineRefunds', { orderId: await at.insert('orders', { customerId: at.zelda, status: 'paid' }), state: 'manual_required' });
    await at.insert('stayGatewayEvents', { bookingId: await past(at), kind: 'refund_pending', state: 'waiting', nextCheckAt: NOON - DAY });
    expect((await at.owner.query(api.visits.erasure.preview, { customerId: at.zelda })).blockers).toEqual([]);
    await at.erase();
  });

  it('asks about a stay and a visit to come under her number that aren’t linked, without stopping', async () => {
    const at = await world();
    const stay = await at.insert('bookings', { ...HER, checkIn: '2026-11-20', checkOut: '2026-11-22', status: 'confirmed' });
    const visit = await at.insert('appointments', { ...guest('Zed', PHONE, 'zed@example.com'), status: 'booked', start: NOON + DAY });
    expect(await at.owner.query(api.visits.erasure.preview, { customerId: at.zelda })).toMatchObject({ blockers: [], questions: [
      { label: 'Stay from 20 Nov 2026', href: `/admin/hotel?booking=${stay}` }, { label: 'Appointment on 11 Nov 2026', href: `/admin/staff/calendar?date=2026-11-11&appointment=${visit}` },
    ] });
    await at.erase();
    expect((await at.get(stay))!.guestName).toBe(NAME);
  });

  it('is blank and closed from the first moment, and nothing that arrives on the way brings her back', async () => {
    const at = await world();
    const stay = await at.insert('bookings', { customerId: at.zelda, ...HER, ...pastStay, revision: 1 });
    const bill = await at.insert('orders', { customerId: at.zelda, status: 'paid', 'customerSnapshot.name': NAME, 'customerSnapshot.phone': PHONE });
    await at.insert('orderLines', { orderId: bill, staffNote: `${NAME} extra towel` });
    const web = await at.t.mutation(api.messaging.chat.createSession, { channel: 'web' });
    await at.t.run(ctx => ctx.db.patch(web.sessionId, { customerId: at.zelda, customerLink: { source: 'staff', at: 1, by: 'desk@example.com' }, visitorName: NAME, visitorEmail: EMAIL }));
    const signIn = at.t.withIdentity({ subject: 'zelda', tokenIdentifier: 'issuer|zelda', email: EMAIL, emailVerified: true });
    const profile = (await at.get(at.zelda))!;

    await at.look();
    await at.start();
    expect(await at.get(at.zelda)).toMatchObject({ name: 'Erased customer' });
    expect((await at.get(at.zelda))!.email).toBeUndefined();
    expect((await at.get(web.sessionId))!.guestTokenHash).toBeUndefined();

    const arrivals: [string, () => Promise<unknown>][] = [
      ['edit', () => at.owner.mutation(api.pos.customers.updateCustomer, { customerId: at.zelda, expectedRevision: profile.revision ?? 0, name: NAME, phone: PHONE })],
      ['restore', () => at.owner.mutation(api.pos.customers.setCustomerArchived, { customerId: at.zelda, archived: false, expectedRevision: profile.revision ?? 0 })],
      ['a bill', () => at.owner.mutation(api.pos.commands.linkCustomer.linkCustomer, { customerId: at.zelda })],
      ['an upload', () => at.owner.mutation(api.visits.files.beginUpload, { customerId: at.zelda, takenAt: NOON, purpose: { kind: 'photo', area: 'massage', sensitivity: 'plain' } })],
      ['who I am, in chat', () => at.t.mutation(api.messaging.chat.identifyVisitor, { sessionId: web.sessionId, guestToken: web.guestToken, name: NAME, email: EMAIL })],
      ['a chat message', () => at.t.mutation(api.messaging.chat.sendMessage, { sessionId: web.sessionId, guestToken: web.guestToken, clientMessageId: 'message-0000000001', content: `I am ${NAME}, allergic to nuts` })],
      ['a payment form', () => at.owner.mutation(api.bookings.commands.editBooking.editBooking, { bookingId: stay, propertyId: at.propertyId, checkIn: PAST, checkOut: '2026-10-03', guests: 1, guestName: NAME, guestPhone: PHONE, expectedRevision: 1 })],
    ];
    let steps = 0;
    do {
      // Every way in at the start, then one after each step in turn, so each meets many stages.
      const due = steps ? [arrivals[steps % arrivals.length]] : arrivals;
      for (const [what, arrive] of due) await expect(arrive(), `${what} at step ${steps}`).rejects.toThrow();
      // A sign-in with her address finds no record to claim.
      if (steps % 10 === 0) await signIn.mutation(api.pos.guestAccount.claim, {});
      steps++;
    } while (await at.stepOnce());
    expect((await at.job()).status).toBe('completed');
    const rows = await at.all();
    for (const word of ['Zelda', 'Quimby', '81 234 9911', DIGITS, EMAIL, 'nuts']) expect(rows.filter(row => row.text.includes(word)).map(row => row.table), word).toEqual([]);
  }, 120_000);

  it('looking again after the erasing takes what was linked since, and keeps the list', async () => {
    const at = await world();
    const fact = await at.insert('businessFacts', { body: `${NAME} leads the team` });
    const booking = await at.insert('bookings', { ...HER, ...pastStay });
    const chat = await at.insert('conversations', { channel: 'web', visitorId: 'web-1', visitorPhone: PHONE });
    const message = await at.insert('messages', { sessionId: chat, content: 'my knee hurts' });
    await at.erase();
    const left = { [fact]: 'sameName', [booking]: 'numberNow', [chat]: 'numberNow' };
    expect(await at.listed()).toEqual(left);
    const note = await at.insert('careNotes', { customerId: at.zelda, text: 'arrived later' });
    // The same key again starts nothing.
    expect(await at.start()).toEqual({ state: 'completed' });
    expect(await at.get(note)).not.toBeNull();
    await at.look();
    expect(await at.get(note)).toBeNull();
    expect(await at.listed()).toEqual(left);
    expect(await at.status()).toMatchObject({ state: 'completed', changed: 1, lines: 3 });

    // A chat can still go; a booking and a note are opened and changed by hand.
    await expect(at.tick(booking)).rejects.toThrow(/change it by hand/);
    await expect(at.tick(fact)).rejects.toThrow(/change it by hand/);
    await at.tick(chat);
    // Looking again is not erasing.
    await at.look();
    expect((await at.get(message))!.content).toBe('my knee hurts');
    await at.start('erase-later');
    await at.finish();
    expect((await at.get(message))!.content).toBe('');

    // By hand: it is not known to be clean, so it stays until the owner takes it off.
    await at.t.run(ctx => ctx.db.patch(fact, { body: 'The team is ready' }));
    const line = (await at.lines()).find(item => item.kind === 'note')!;
    await expect(at.owner.mutation(api.visits.erasure.dismiss, { customerId: at.zelda, line: line.id })).rejects.toThrow(/still says the same/);
    await at.look();
    expect((await at.lines()).find(item => item.id === line.id)).toMatchObject({ changed: true });
    await at.owner.mutation(api.visits.erasure.dismiss, { customerId: at.zelda, line: line.id });
    expect(await at.listed()).toEqual({ [booking]: 'numberNow' });
  });

  it('a ticked row that changed since the look is not touched, and says so', async () => {
    const at = await world();
    const booking = await at.insert('bookings', { ...HER, ...pastStay });
    const chat = await at.insert('conversations', { channel: 'web', visitorId: 'web-1', visitorPhone: PHONE, messageCount: 1 });
    await at.look();
    await at.tick(booking, chat);
    await at.t.run(async ctx => { await ctx.db.patch(booking, { adminNotes: 'now for her sister' }); await ctx.db.patch(chat, { messageCount: 2 }); });
    const before = await at.texts([booking, chat]);
    await at.start();
    await at.finish();
    expect(await at.texts([booking, chat])).toEqual(before);
    expect((await at.lines()).map(line => [line.kind, line.changed])).toEqual([['chat', true], ['stay', true]]);
  });

  it('another look first: after a day, after the profile changed, and with a tick whose row changed', async () => {
    const at = await world();
    const [first, second] = [await at.insert('bookings', { ...HER, ...pastStay }), await at.insert('bookings', { ...HER, ...pastStay })];
    await at.look();
    await at.tick(first, second);
    await at.t.run(ctx => ctx.db.patch(at.zelda, { notes: 'edited', revision: 1 }));
    expect(await at.status()).toMatchObject({ state: 'ready', old: true });
    await expect(at.start()).rejects.toThrow(/profile changed/);
    await at.t.run(ctx => ctx.db.patch(first, { adminNotes: 'changed' }));
    await at.look();
    // A tick stays where the row did; the other one has to be decided again.
    expect((await at.lines()).map(line => [line.ticked, line.changed]).sort()).toEqual([[false, true], [true, false]]);

    vi.setSystemTime(Date.now() + DAY + 1);
    await expect(at.start()).rejects.toThrow(/more than a day old/);
    await at.t.mutation(internal.visits.erasureJob.resumeStale, {});
    // Her words are gone; the list is not.
    expect(await at.job()).toMatchObject({ status: 'expired' });
    expect((await at.job()).identity).toBeUndefined();
    expect(await at.status()).toMatchObject({ state: 'expired', old: true, lines: 2 });
    await expect(at.start()).rejects.toThrow(/Look for their records first/);
    await at.look();
    await at.start();
    await at.finish();
  });

  it('what arrives after the start and names her is added to the list, not changed', async () => {
    const at = await world();
    await at.look();
    await at.start();
    const chat = await at.insert('conversations', { channel: 'whatsapp', visitorId: `whatsapp:acc:${DIGITS}`, visitorPhone: PHONE });
    const lead = await at.insert('leads', { email: EMAIL });
    await at.finish();
    expect((await at.get(chat))!.visitorPhone).toBe(PHONE);
    expect((await at.lines()).map(line => [line.kind, line.reason, line.late, line.canTick])).toEqual([['chat', 'numberNow', true, true], ['lead', 'numberNow', true, true]]);
    await at.tick(chat, lead);
    await at.start('later');
    await at.finish();
    expect(await at.get(lead)).toBeNull();
    expect((await at.get(chat))!.visitorPhone).toBeUndefined();
  });

  it('says when the list is cut short', async () => {
    const at = await world();
    await at.t.run(async ctx => { for (let n = 0; n < 520; n++) await ctx.db.insert('dateBlocks', { ...(await ctx.db.get(await insertRow(ctx, 'dateBlocks', { reason: `${NAME} ${n}` })))!, _id: undefined, _creationTime: undefined } as never); });
    await at.look();
    expect(await at.status()).toMatchObject({ cut: true, lines: 500 });
    await at.start();
    await at.finish();
    expect((await at.status()).cut).toBe(true);
    // Five hundred rows gone through twice: a few seconds, more beside other test files.
  }, 30_000);

  it('stops loudly after five failed steps, says where without anybody’s words, and goes on when asked', async () => {
    const at = await world();
    await at.look();
    await at.start();
    const { _id } = await at.job();
    const stage = (await at.job()).stage;
    await at.t.run(ctx => ctx.db.patch(_id, { stage: 'no-such-table' }));
    for (let tries = 0; tries < MAX_TRIES; tries++) await at.stepOnce();
    expect(await at.job()).toMatchObject({ status: 'failed', tries: MAX_TRIES, error: 'no-such-table' });
    expect(await at.stepOnce()).toBe(false);
    expect(await at.status()).toMatchObject({ state: 'failed', stoppedAt: 'no-such-table' });
    expect((await at.owner.query(api.visits.erasure.unfinished, {})).map(item => item.customerId)).toEqual([at.zelda]);

    await at.t.run(ctx => ctx.db.patch(_id, { stage }));
    await at.start('try-again');
    expect(await at.job()).toMatchObject({ status: 'running', tries: 0 });
    await at.finish();
    expect(await at.status()).toMatchObject({ state: 'completed', stoppedAt: null });
    expect(await at.owner.query(api.visits.erasure.unfinished, {})).toEqual([]);
  });

  it('a job that keeps losing its schedule fails too', async () => {
    const at = await world();
    await at.look();
    await at.start();
    for (let n = 0; n < MAX_TRIES; n++) {
      vi.setSystemTime(Date.now() + 11 * 60_000);
      await at.t.mutation(internal.visits.erasureJob.resumeStale, {});
    }
    expect((await at.job()).status).toBe('failed');
  });

  it('a look that stops goes on where it was, and is nobody’s unfinished erasing', async () => {
    const at = await world();
    const booking = await at.insert('bookings', { ...HER, ...pastStay });
    await at.owner.mutation(api.visits.erasure.look, { customerId: at.zelda });
    for (let n = 0; n < 12; n++) await at.stepOnce();
    const { _id, stage } = await at.job();
    await at.t.run(ctx => ctx.db.patch(_id, { status: 'failed', error: stage }));
    expect(await at.owner.query(api.visits.erasure.unfinished, {})).toEqual([]);
    await at.owner.mutation(api.visits.erasure.look, { customerId: at.zelda });
    expect(await at.job()).toMatchObject({ status: 'running', stage });
    await at.finish();
    expect(await at.listed()).toEqual({ [booking]: 'numberNow' });
    expect((await at.get(at.zelda))!.name).toBe(NAME);
  });
});

describe('a made-up shop', () => {
  it('erasing one person leaves everyone else and every figure as they were', async () => {
    const at = await world();
    const customer = (name: string, phone: string, email: string) => at.customer(person(name, phone, email));
    // Family on one number, a namesake, and a friend who shares bills and a chat.
    const husband = await customer('Marlow Quimby', '+66 81 000 7001', 'marlow@example.com');
    const daughter = await customer('Iris Quimby', PHONE, 'iris@example.com');
    const namesake = await customer('Zelda Vale', '+66 81 000 7003', 'vale@example.com');
    const people = [
      { id: husband, name: 'Marlow Quimby', phone: '+66 81 000 7001', email: 'marlow@example.com' },
      { id: daughter, name: 'Iris Quimby', phone: PHONE, email: 'iris@example.com' },
      { id: namesake, name: 'Zelda Vale', phone: '+66 81 000 7003', email: 'vale@example.com' },
      { id: at.zelda, name: NAME, phone: PHONE, email: EMAIL },
    ];
    const hers: string[] = [];
    const others: string[] = [husband, daughter, namesake];
    for (const [index, p] of people.entries()) {
      const mine = p.id === at.zelda ? hers : others;
      const stay = await at.insert('bookings', { customerId: p.id, ...guest(p.name, p.phone, p.email), ...pastStay, totalPrice: 4000 + index, adminNotes: `${p.name} late arrival` });
      const visit = await at.insert('appointments', { attendeeId: p.id, ...guest(p.name, p.phone, p.email), status: 'completed', price: 900 + index, notes: `${p.name} firm` });
      const bill = await at.insert('orders', { customerId: p.id, status: 'paid', total: 1200 + index, 'customerSnapshot.name': p.name, 'customerSnapshot.phone': p.phone });
      const line = await at.insert('orderLines', { orderId: bill, name: 'Massage', staffName: 'Mali', staffNote: `for ${p.name}` });
      const chat = await at.insert('conversations', { customerId: p.id, visitorName: p.name, visitorId: `web-${index}`, channel: 'web' });
      mine.push(stay, visit, bill, line, chat);
      await at.insert('commissionEntries', { label: 'Massage', amount: 90 + index });
      await at.insert('stockMovements', { reason: `Used for ${p.name}`, quantity: -1 });
    }
    // The friend's bill with a line for her, and her bill with a line for the friend.
    others.push(await at.insert('orders', { customerId: namesake, 'customerSnapshot.name': 'Zelda Vale', total: 500 }));
    const money = async () => {
      const figures: Record<string, unknown[]> = {};
      for (const table of ['orders', 'orderLines', 'bookings', 'appointments', 'commissionEntries', 'stockMovements', 'taxDocuments', 'receiptSnapshots', 'pointsAccounts'] as const) {
        figures[table] = (await at.t.run(ctx => ctx.db.query(table).collect())).map(row => Object.fromEntries(Object.entries(row)
          .filter(([key, value]) => (typeof value === 'number' || key === 'status' || key === 'paymentStatus') && !['revision', 'updatedAt', '_creationTime'].includes(key))));
      }
      return figures;
    };
    const before = { others: await at.texts(others), money: await money() };
    await at.erase();
    expect(await at.texts(others)).toEqual(before.others);
    expect(await money()).toEqual(before.money);
    for (const row of await at.texts(hers)) expect(JSON.stringify(row)).not.toMatch(/Zelda|81 234 9911|66812349911|zelda@/);
  });
});

describe('the guest’s own download and merging', () => {
  it('names our notes as one group without a number, and counts openings', async () => {
    const at = await world();
    await at.insert('customerWarnings', { customerId: at.zelda, text: 'Gentle only', rule: 'gentle' });
    await at.insert('careReads', { customerId: at.zelda, times: 7 });
    const held = await at.t.run(ctx => heldRecords(ctx, [at.zelda]));
    expect(held).toEqual([{ category: 'notes', more: false }, { category: 'openings', count: 7, more: false }]);
  });

  it('with the page off and nothing of it anywhere, merging has no limit of its own', async () => {
    const at = await world();
    vi.stubEnv('CUSTOMER_VISIT_ENABLED', '');
    const other = await at.t.run(async ctx => {
      const id = await ctx.db.insert('customers', profileOf(person('Orson Pike', '+66 89 111 2233', 'orson@example.com')));
      for (let n = 0; n < 101; n++) await ctx.db.insert('customers', { name: `Old ${n}`, mergedInto: id, mergedAt: 1, createdBy: 'test', createdAt: 1, updatedAt: 1 });
      return id;
    });
    await at.t.run(ctx => prepareCareMerge(ctx, at.zelda, other));
  });
});
