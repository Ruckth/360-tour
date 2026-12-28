// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import type { Id, TableNames } from '../_generated/dataModel';
import { requestStayStripeRefund } from '../bookings/private/rangeRefunds';
import { erasureWorld, guestOf, OONA, PAST_STAY } from '../testing/erasure.test-support';
import { NOON } from '../testing/customerVisit.test-support';

/** What the third check of erasing proved wrong, each with its own people. All of them are invented. */
const modules = Object.fromEntries(Object.entries(import.meta.glob('../**/*.ts')).map(([path, load]) => [path.replace(/^\.\//, '../visits/'), load]));

beforeEach(() => {
  vi.useFakeTimers({ now: NOON });
  vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true');
  vi.stubEnv('CUSTOMER_ERASE_ENABLED', 'true');
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

const ROSA = { name: 'Rosa Vale', phone: '+66 82 000 4455', email: 'rosa@vale.example' };
const DAY = 86_400_000;
type World = Awaited<ReturnType<typeof erasureWorld>>;

/** The tables that still say one of these words. */
const saying = async (at: World, ...words: string[]) => {
  const rows = await at.all();
  return words.flatMap(word => rows.filter(row => row.table !== 'careErasureFinds' && row.text.includes(word)).map(row => `${row.table}: ${word}`));
};
const linkTo = (at: World, chat: Id<'conversations'>, customerId = at.customerId) => at.t.run(ctx => ctx.db.patch(chat, { customerId, customerLink: { source: 'staff', at: 1, by: 'desk@example.com' } }));

type Channel = 'facebook' | 'instagram' | 'whatsapp';
let key = 0;
const photo = (url: string) => [{ type: 'image' as const, url, mediaId: `media-${url.slice(-6)}` }];
/** Events as the webhook hands them over. */
const receive = async (at: World, channel: Channel, event: { eventType: 'message' | 'echo' | 'user_id_change'; recipient: string; accountId?: string; [field: string]: unknown }) => {
  vi.setSystemTime(Date.now() + 60_000);
  const before = new Set((await at.t.run(ctx => ctx.db.query('channelEvents').collect())).map(row => row._id));
  await at.t.mutation(internal.messaging.ingress.accept, { channel, events: [{ eventKey: `message:${++key}`, accountId: 'desk-1', eventTimestamp: Date.now(), ...event }] as never });
  const row = (await at.t.run(ctx => ctx.db.query('channelEvents').collect())).find(item => !before.has(item._id))!;
  const chats = await at.t.run(ctx => ctx.db.query('conversations').collect());
  return { event: row, chat: chats.find(item => item.channelRecipientId === event.recipient)! };
};

describe('replies staff sent from Meta’s own app', () => {
  const GUEST = 'scoped-user-77001';
  const channels = ['facebook', 'instagram', 'whatsapp'] as const;

  it.each(channels.flatMap(channel => (['linked', 'ticked'] as const).map(how => [channel, how] as const)))('%s, %s chat: they go with it, with and without a photo', async (channel, how) => {
    const at = await erasureWorld(modules);
    const { chat } = await receive(at, channel, { eventType: 'message', recipient: GUEST, messageText: 'hello there', profileName: how === 'ticked' ? OONA.name : 'oo' });
    if (how === 'linked') await linkTo(at, chat._id);
    const said = await receive(at, channel, { eventType: 'echo', recipient: GUEST, messageText: 'your knee scan is ready' });
    const sent = await receive(at, channel, { eventType: 'echo', recipient: GUEST, attachments: photo('https://cdn.example/knee-scan') });
    const named = await receive(at, channel, { eventType: 'echo', recipient: GUEST, messageText: `Dear ${OONA.name}`, attachments: photo('https://cdn.example/second') });
    expect([said, sent, named].map(item => item.event.sessionId)).toEqual([undefined, undefined, undefined]);
    await at.look();
    // Part of the chat, not lines of their own.
    expect(await at.listed()).toEqual(how === 'ticked' ? { [chat._id]: 'sameName' } : {});
    if (how === 'ticked') await at.tick(chat._id);
    await at.start();
    await at.finish();
    expect(await saying(at, GUEST, 'knee', 'cdn.example', OONA.name)).toEqual([]);
    expect(await at.status()).toMatchObject({ state: 'completed', lines: 0, cut: false, unsearched: [] });
    expect(JSON.stringify(await at.job())).not.toContain(GUEST);
  });

  it('a chat linked or ticked only after the erasing takes them along too', async () => {
    const at = await erasureWorld(modules);
    const { chat } = await receive(at, 'facebook', { eventType: 'message', recipient: GUEST, messageText: 'hello', profileName: OONA.name });
    await receive(at, 'facebook', { eventType: 'echo', recipient: GUEST, messageText: 'your knee scan' });
    await at.erase();
    expect(await at.listed()).toEqual({ [chat._id]: 'sameName' });
    await at.tick(chat._id);
    await at.owner.mutation(api.visits.erasure.erase, { customerId: at.customerId, confirmName: '', operationKey: 'again-123' });
    await at.finish();
    expect(await saying(at, GUEST, 'knee')).toEqual([]);
    expect(await at.status()).toMatchObject({ state: 'completed', lines: 0 });
  });

  it('under the WhatsApp id she had before, and to her number when the chat goes by an id', async () => {
    const at = await erasureWorld(modules);
    const { chat } = await receive(at, 'whatsapp', { eventType: 'message', recipient: 'TH.old', recipientPhone: '66865550199', messageText: 'hello' });
    await linkTo(at, chat._id);
    await receive(at, 'whatsapp', { eventType: 'echo', recipient: 'TH.old', messageText: 'your knee scan' });
    await receive(at, 'whatsapp', { eventType: 'user_id_change', recipient: 'TH.new', previousRecipient: 'TH.old' });
    await receive(at, 'whatsapp', { eventType: 'echo', recipient: 'TH.new', messageText: 'your knee again' });
    await receive(at, 'whatsapp', { eventType: 'echo', recipient: '66865550199', recipientPhone: '66865550199', messageText: 'knee by number' });
    await at.erase();
    expect(await saying(at, 'TH.old', 'TH.new', '66865550199', 'knee')).toEqual([]);
    expect((await at.status()).lines).toBe(0);
  });

  it('the same person’s id at another account, another guest’s replies and a new chat afterwards stay', async () => {
    const at = await erasureWorld(modules);
    const rosa = await at.customer(ROSA);
    const hers = await receive(at, 'instagram', { eventType: 'message', recipient: GUEST, messageText: 'hello' });
    await linkTo(at, hers.chat._id);
    const others = [
      (await receive(at, 'instagram', { eventType: 'echo', recipient: GUEST, accountId: 'desk-2', messageText: 'from the other desk' })).event._id as string,
      (await receive(at, 'facebook', { eventType: 'echo', recipient: GUEST, messageText: 'another channel' })).event._id,
    ];
    const hello = await receive(at, 'instagram', { eventType: 'message', recipient: 'rosa-id-1', messageText: 'hi' });
    await linkTo(at, hello.chat._id, rosa);
    others.push((await receive(at, 'instagram', { eventType: 'echo', recipient: 'rosa-id-1', messageText: 'Dear Rosa' })).event._id);
    const before = await at.texts(others);
    await at.look();
    await at.start();
    const later = await receive(at, 'instagram', { eventType: 'message', recipient: GUEST, messageText: 'me again' });
    expect(later.chat._id).not.toBe(hers.chat._id);
    others.push((await receive(at, 'instagram', { eventType: 'echo', recipient: GUEST, messageText: 'welcome back' })).event._id);
    before.push(...await at.texts(others.slice(-1)));
    await at.finish();
    expect(await at.texts(others)).toEqual(before);
  });
});

describe('a name typed as a custom item', () => {
  const CAKE = `Cake for ${OONA.name} ${OONA.phone}`;
  /** A bill made with the real checkout. */
  const bill = async (at: World, name: string, customerId?: Id<'customers'>) => {
    const { orderId, lineId } = await at.owner.mutation(api.pos.commands.addItem.addItem, { item: { kind: 'extra', name, price: 900 } }) as { orderId: Id<'orders'>; lineId: Id<'orderLines'> };
    if (customerId) await at.owner.mutation(api.pos.commands.linkCustomer.linkCustomer, { orderId, customerId });
    await at.t.run(ctx => ctx.db.patch(orderId, { status: 'paid', paidAt: NOON - DAY, total: 900 }));
    return { orderId, lineId };
  };

  it('on her own bill and its history her words go; the item, the figures and issued papers stay', async () => {
    const at = await erasureWorld(modules);
    const { orderId, lineId } = await bill(at, CAKE, at.customerId);
    const plan = await at.insert('orderLines', { orderId, kind: 'extra', name: `Membership · ${OONA.name}`, membershipPlanId: await at.insert('membershipPlans', { name: OONA.name }) });
    const paper = await at.insert('receiptSnapshots', { orderId, customerId: at.customerId, 'lines[].name': CAKE });
    const [issued, membership] = await at.texts([paper, plan]);
    const before = (await at.get(lineId))!;
    await at.erase();
    expect(await at.get(lineId)).toEqual({ ...before, name: 'Cake for Erased customer Erased customer' });
    const history = await at.t.run(async ctx => (await ctx.db.query('recordChanges').collect()).filter(row => row.entityId === orderId));
    expect(history.length).toBeGreaterThan(0);
    expect(JSON.stringify(history)).toContain('Cake for');
    expect(JSON.stringify(history)).not.toMatch(/Oona|234 9911/);
    expect(await at.texts([paper, plan])).toEqual([issued, membership]);
  });

  it('on Rosa’s bill it is listed, and goes when ticked', async () => {
    const at = await erasureWorld(modules);
    const { orderId, lineId } = await bill(at, `Shared with ${OONA.name}`, await at.customer(ROSA));
    // Without the history, as for a bill whose log says nothing.
    await at.t.run(async ctx => { for (const row of await ctx.db.query('recordChanges').collect()) if (row.entityId === orderId) await ctx.db.delete(row._id); });
    const before = (await at.get(lineId))!;
    await at.look();
    expect(await at.lines()).toMatchObject([{ kind: 'bill', reason: 'sameName', owner: ROSA.name }]);
    await at.tick(orderId);
    await at.start();
    await at.finish();
    expect(await at.get(lineId)).toEqual({ ...before, name: 'Shared with Erased customer' });
    expect((await at.status()).lines).toBe(0);
  });

  it('a service, product or fee that is called like her stays as it is', async () => {
    const at = await erasureWorld(modules, { ...OONA, name: 'Rose' });
    const order = await at.insert('orders', { customerId: at.customerId, status: 'paid' });
    const lines = [await at.insert('orderLines', { orderId: order, kind: 'service', name: 'Rose bath' }), await at.insert('orderLines', { orderId: order, kind: 'product', name: 'Rose oil' })];
    const before = await at.texts(lines);
    await at.erase();
    expect(await at.texts(lines)).toEqual(before);
  });
});

describe('how they agreed to a change of a package, or to its return', () => {
  it('goes with whoever said it and with whoever has the package, and nobody else\'s does', async () => {
    const at = await erasureWorld(modules);
    const rosa = await at.customer(ROSA);
    const grant = (ownerId: Id<'customers'>) => at.insert('sessionGrants', { ownerId });
    const change = async (targetId: Id<'sessionGrants'>, customerId: Id<'customers'>) => at.insert('commerceAdjustments', {
      targetType: 'grant', targetId, reasonText: 'Moved at the desk', 'consent.evidence': 'Signed the paper slip', 'consent.customerId': customerId,
    });
    const back = async (customerId: Id<'customers'>, consentFrom: Id<'customers'>) => at.insert('orderReturns', {
      orderId: await at.insert('orders', { customerId, status: 'paid' }), status: 'completed', consent: 'Said yes on the phone', 'consentFrom[]': consentFrom,
    });
    const passedOn = await change(await grant(rosa), at.customerId), own = await change(await grant(at.customerId), rosa);
    const returned = await back(rosa, at.customerId), others = [await change(await grant(rosa), rosa), await back(rosa, rosa)];
    const kept = await at.texts(others);
    await at.erase();
    for (const id of [passedOn, own]) expect((await at.get(id))!.consent).toMatchObject({ evidence: '' });
    expect(await at.get(passedOn)).toMatchObject({ reasonText: 'Moved at the desk' });
    expect(await at.get(returned)).not.toHaveProperty('consent');
    expect(await at.texts(others)).toEqual(kept);
  });
});

describe('a ticked record that became somebody else’s after the look', () => {
  const ticked = async (at: World, row: Id<TableNames>, change: () => Promise<unknown>, moved: string[] = [row]) => {
    await at.look();
    await at.tick(row);
    await change();
    const before = await at.texts(moved);
    await at.start();
    await at.finish();
    expect(await at.texts(moved)).toEqual(before);
    expect((await at.lines()).filter(line => line.changed)).toHaveLength(1);
  };

  it('Rosa’s registration, whose stay was linked to her with the real command', async () => {
    const at = await erasureWorld(modules);
    const rosa = await at.customer(ROSA);
    const stay = await at.insert('bookings', { customerId: at.customerId, ...guestOf(ROSA), ...PAST_STAY, propertyId: at.propertyId });
    const paper = await at.insert('occupantRegistrations', { occupantId: await at.insert('stayingGuests', { bookingId: stay }), answers: { legalName: ROSA.name, passport: 'RV000111' } });
    await ticked(at, paper, () => at.owner.mutation(api.bookings.guestLinks.linkGuestCustomer, { bookingId: stay, customerId: rosa, expected: { customerId: at.customerId, source: null, review: false } }));
  });

  it('a bill that gets its customer from a visit', async () => {
    const at = await erasureWorld(modules);
    const rosa = await at.customer(ROSA);
    const visit = await at.insert('appointments', { ...guestOf(ROSA), status: 'completed' });
    const order = await at.insert('orders', { appointmentId: visit, status: 'paid', 'customerSnapshot.name': OONA.name });
    await ticked(at, order, () => at.t.run(ctx => ctx.db.patch(visit, { attendeeId: rosa })));
  });

  it.each([
    ['consent', 'smsConsents', { guestName: OONA.name, phoneE164: '+66812349911' }],
    ['chat', 'conversations', { channel: 'web', visitorId: 'web-1', visitorName: OONA.name }],
  ] as const)('a %s linked to Rosa', async (_kind, table, set) => {
    const at = await erasureWorld(modules);
    const rosa = await at.customer(ROSA);
    const row = await at.insert(table, set);
    await ticked(at, row, () => at.t.run(ctx => ctx.db.patch(row as Id<'smsConsents'>, { customerId: rosa })));
  });

  it('a lead that is now for another address', async () => {
    const at = await erasureWorld(modules);
    const row = await at.insert('leads', { email: OONA.email });
    await ticked(at, row, () => at.t.run(ctx => ctx.db.patch(row, { email: ROSA.email })));
  });
});

describe('a visit that names Rosa and was only counted for her', () => {
  it('a tick takes her id and words off; Rosa’s name, note, answers and visit record stay, also when looked at again', async () => {
    const at = await erasureWorld(modules);
    const visit = await at.insert('appointments', { ...guestOf(ROSA), status: 'completed', notes: `sore neck, came with ${OONA.name}`, accessToken: 'rosa-link', price: 1200 });
    await at.owner.mutation(api.marketing.profitability.identifyCustomer, { appointmentId: visit, expected: null, customerId: at.customerId });
    const answers = await at.insert('appointmentIntakeAnswers', { appointmentId: visit, beforeServiceAnswers: { allergy: 'peanut' } });
    const record = await at.insert('visits', { appointmentId: visit, customerId: undefined });
    const kept = await at.texts([answers, record]);
    await at.look();
    expect(await at.listed()).toEqual({ [visit]: 'counted' });
    await at.tick(visit);
    await at.start();
    await at.finish();
    const theirs = { ...guestOf(ROSA), notes: 'sore neck, came with Erased customer', accessToken: 'rosa-link', price: 1200 };
    expect(await at.get(visit)).toMatchObject(theirs);
    expect((await at.get(visit))!.reportCustomerId).toBeUndefined();
    expect(await at.texts([answers, record])).toEqual(kept);
    await at.owner.mutation(api.visits.erasure.look, { customerId: at.customerId });
    await at.finish();
    expect(await at.get(visit)).toMatchObject(theirs);
    expect(await at.texts([answers, record])).toEqual(kept);
    expect(await at.listed()).toEqual({});
  });

  it('the same for a chat that names Rosa, where she was only signed in for the last message', async () => {
    const at = await erasureWorld(modules);
    const chat = await at.insert('conversations', { channel: 'web', visitorId: 'web-rosa', visitorName: ROSA.name, 'lastDeliveryStatus.serviceAttendee.customerId': at.customerId, 'lastDeliveryStatus.serviceAttendee.email': OONA.email });
    const event = await at.insert('channelEvents', { channel: 'web', sessionId: chat, profileName: ROSA.name, 'serviceAttendee.customerId': at.customerId, 'serviceAttendee.email': OONA.email, messageText: 'garden view please' });
    const message = await at.insert('messages', { sessionId: chat, content: 'garden view please' });
    await at.look();
    await at.tick(chat);
    await at.start();
    await at.finish();
    expect(await at.get(chat)).toMatchObject({ visitorName: ROSA.name, visitorId: 'web-rosa' });
    expect((await at.get(chat))!.customerId).toBeUndefined();
    expect((await at.get(message))!.content).toBe('garden view please');
    expect(await at.get(event)).toMatchObject({ profileName: ROSA.name, messageText: 'garden view please' });
    expect(await saying(at, OONA.email)).toEqual([]);
    for (const row of [chat, event]) expect((await at.texts([row]))[0]).not.toContain(at.customerId);
  });
});

describe('a stay refund', () => {
  const REQUESTED = { amount: 5000, reason: 'Rain', refundedBefore: 0, status: 'pending' as const };
  const paid = async (at: World, requestedAt?: number) => {
    const stay = await at.insert('bookings', { customerId: at.customerId, ...guestOf(OONA), ...PAST_STAY, propertyId: at.propertyId, currency: 'THB' });
    const payment = await at.insert('bookingPayments', { bookingId: stay, origin: 'online', method: 'stripe', tender: 'promptpay', amount: 5000, refunded: 0, currency: 'THB', status: 'recorded', recordedAt: NOON - 30 * DAY, effectiveAt: NOON - 30 * DAY, providerPaymentIntentId: 'pi_qr' });
    await at.t.run(async ctx => {
      await ctx.db.patch(payment, { rangeRefund: REQUESTED });
      if (requestedAt !== undefined) await ctx.db.insert('stayRefundRequests', { paymentId: payment, requestedAt, refundId: 're_qr' });
    });
    return payment;
  };
  let event = 0;
  /** What Stripe reports about the refund, through its webhook's own function. */
  const stripe = (at: World, status: string, refundId = 're_qr', amount = 5000) => at.t.mutation(internal.bookings.payments.stripe.recordRefundState, {
    event: { eventId: `evt_erase${++event}`, type: 'refund.updated', created: Math.floor(Date.now() / 1000) }, refundId, paymentIntentId: 'pi_qr', chargeId: 'py_qr', amount, currency: 'thb', status,
  });
  const stops = async (at: World) => (await at.owner.query(api.visits.erasure.preview, { customerId: at.customerId })).blockers;

  it('stops while Stripe’s newest word is that it is under way, and not after it gave up', async () => {
    const at = await erasureWorld(modules);
    await paid(at, NOON);
    expect(await stops(at)).toMatchObject([{ label: 'Refund for stay from 1 Oct 2026' }]);
    await stripe(at, 'requires_action');
    expect(await stops(at)).toHaveLength(1);
    expect((await stops(at))[0].todo).toContain('24 Nov 2026');
    vi.setSystemTime(NOON + 3 * DAY);
    await stripe(at, 'failed');
    expect(await stops(at)).toEqual([]);
    await at.look();
    await at.start();
    expect((await at.job()).phase).toBe('erase');
  });

  it('never longer than two weeks, with or without a word from Stripe', async () => {
    const at = await erasureWorld(modules);
    await paid(at, NOON);
    vi.setSystemTime(NOON + 15 * DAY);
    expect(await stops(at)).toEqual([]);
    const quiet = await erasureWorld(modules);
    vi.setSystemTime(NOON);
    await paid(quiet, NOON);
    await stripe(quiet, 'requires_action');
    vi.setSystemTime(NOON + 15 * DAY);
    expect(await stops(quiet)).toEqual([]);
  });

  it.each(['failed', 'succeeded'])('another refund of the same payment that %s says nothing about this one', async word => {
    const at = await erasureWorld(modules);
    const payment = await paid(at);
    await at.t.run(ctx => ctx.db.patch(payment, { rangeRefund: undefined }));
    await stripe(at, 'pending', 're_other', 500);
    vi.setSystemTime(NOON + 10_000);
    await at.t.run(async ctx => requestStayStripeRefund(ctx, (await ctx.db.get(payment))!, 1000, 'Shorter stay'));
    vi.setSystemTime(NOON + 20_000);
    await stripe(at, word, 're_other', 1500);
    // Before Stripe's name for it is known, and with it.
    expect(await stops(at)).toHaveLength(1);
    await at.t.run(async ctx => ctx.db.patch((await ctx.db.query('stayRefundRequests').first())!._id, { refundId: 're_qr' }));
    expect(await stops(at)).toHaveLength(1);
    await stripe(at, 'pending');
    expect(await stops(at)).toHaveLength(1);
    vi.setSystemTime(NOON + 30_000);
    await stripe(at, 'succeeded', 're_qr', 1000);
    expect(await stops(at)).toEqual([]);
  });

  it('keeps the name Stripe gives it, and a new request starts without one', async () => {
    const at = await erasureWorld(modules);
    const payment = await paid(at);
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_example');
    const named = vi.fn(async () => new Response(JSON.stringify({ id: 're_one', status: 'pending' })));
    vi.stubGlobal('fetch', named);
    const ask = async () => {
      await at.t.run(async ctx => { await ctx.db.patch(payment, { rangeRefund: undefined }); await requestStayStripeRefund(ctx, (await ctx.db.get(payment))!, 1000, 'Rain'); });
    };
    const request = () => at.t.run(ctx => ctx.db.query('stayRefundRequests').unique());
    await ask();
    expect(await request()).not.toHaveProperty('refundId');
    await at.t.action(internal.bookings.payments.stripe.refundRangedPayment, { paymentId: payment, attempt: 0 });
    expect(await request()).toMatchObject({ refundId: 're_one' });
    // Asked again: the id of the one before is gone, and an answer that comes late for it changes nothing.
    await at.t.run(ctx => ctx.db.patch(payment, { refunded: 1000 }));
    await ask();
    expect(await request()).not.toHaveProperty('refundId');
    await at.t.mutation(internal.bookings.payments.stripe.noteRangedRefund, { paymentId: payment, sequence: 0, refundId: 're_one' });
    expect(await request()).not.toHaveProperty('refundId');
    vi.unstubAllGlobals();
  });

  it('a refund Stripe took stays under way when its name can’t be kept, and isn’t sent again', async () => {
    const at = await erasureWorld(modules);
    const payment = await paid(at);
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_example');
    const sent = vi.fn(async () => new Response(JSON.stringify({ id: 're_one', status: 'pending' })));
    vi.stubGlobal('fetch', sent);
    // Two requests on record for one payment, which never happens: the note refuses.
    for (const requestedAt of [NOON, NOON]) await at.insert('stayRefundRequests', { paymentId: payment, requestedAt, refundId: undefined });
    await expect(at.t.mutation(internal.bookings.payments.stripe.noteRangedRefund, { paymentId: payment, sequence: 0, refundId: 're_one' })).rejects.toThrow();
    const waiting = () => at.t.run(ctx => ctx.db.system.query('_scheduled_functions').collect());
    const before = (await waiting()).length;
    for (const attempt of [0, 3]) await at.t.action(internal.bookings.payments.stripe.refundRangedPayment, { paymentId: payment, attempt });
    expect(sent).toHaveBeenCalledTimes(2);
    expect(await waiting()).toHaveLength(before);
    expect((await at.get(payment))!.rangeRefund).toMatchObject({ status: 'pending' });
    vi.unstubAllGlobals();
  });

  it('is waited for also when it was asked for while erasing was switched off', async () => {
    const at = await erasureWorld(modules);
    const payment = await paid(at);
    await at.t.run(ctx => ctx.db.patch(payment, { rangeRefund: undefined }));
    vi.stubEnv('CUSTOMER_ERASE_ENABLED', '');
    await at.t.run(async ctx => requestStayStripeRefund(ctx, (await ctx.db.get(payment))!, 1000, 'Rain'));
    vi.stubEnv('CUSTOMER_ERASE_ENABLED', 'true');
    expect(await stops(at)).toMatchObject([{ label: 'Refund for stay from 1 Oct 2026' }]);
  });

  it('a mark from before that says nothing about when stops nobody', async () => {
    const at = await erasureWorld(modules);
    await paid(at);
    expect(await stops(at)).toEqual([]);
  });
});

describe('who did it', () => {
  it.each([['Rose', 'rose@resort.example'], ['May', 'may@resort.example'], ['Guest', 'guest'], ['Desk', 'desk@resort.example']])('a customer called %s changes no address and no word of who acted', async (name, actor) => {
    const at = await erasureWorld(modules, { ...OONA, name });
    const visit = await at.insert('appointments', { attendeeId: at.customerId, ...guestOf({ ...OONA, name }), status: 'cancelled', createdBy: actor, cancelledBy: actor });
    const stay = await at.insert('bookings', { customerId: at.customerId, ...guestOf({ ...OONA, name }), ...PAST_STAY, createdBy: actor, cancelledBy: actor, 'cancellationException.by': actor, 'stayStatusTransition.actor': actor });
    const audit = { appointmentId: visit, at: NOON, actor, kind: 'details', currencyBefore: 'THB', currencyAfter: 'THB', changes: [] };
    const rows = [
      await at.insert('orders', { customerId: at.customerId, status: 'paid', createdBy: actor }), await at.insert('customerConsents', { customerId: at.customerId, by: actor, byName: name }),
      await at.insert('bookingCreateAttempts', { bookingId: stay, actor }), await at.insert('occupantRegistrationEvents', { bookingId: stay, actor }),
      await at.insert('recordChanges', { entityType: 'appointment', entityId: visit, appointmentId: visit, actor, appointmentAudit: audit }),
    ];
    await at.erase();
    expect(await at.get(visit)).toMatchObject({ createdBy: actor, cancelledBy: actor });
    expect(await at.get(stay)).toMatchObject({ createdBy: actor, cancelledBy: actor, cancellationException: { by: actor }, stayStatusTransition: { actor } });
    const [order, consent, attempt, registration, change] = await at.texts(rows);
    expect(order).toContain(`"createdBy":"${actor}"`);
    expect(consent).toContain(`"byName":"${name}"`);
    for (const text of [attempt, registration, change]) expect(text).toContain(`"actor":"${actor}"`);
    expect(JSON.parse(change!).appointmentAudit.actor).toBe(actor);
  });

  it('her own address goes from there, on her rows and on a ticked one', async () => {
    const at = await erasureWorld(modules);
    const own = await at.insert('bookings', { customerId: at.customerId, ...guestOf(OONA), ...PAST_STAY, createdBy: `guest:${OONA.email}`, cancelledBy: 'guest' });
    const rosas = await at.insert('orders', { customerId: await at.customer(ROSA), status: 'paid', createdBy: OONA.email });
    await at.look();
    expect(await at.listed()).toEqual({ [rosas]: 'numberNow' });
    await at.tick(rosas);
    await at.start();
    await at.finish();
    expect(await at.get(own)).toMatchObject({ createdBy: 'guest:Erased customer', cancelledBy: 'guest' });
    expect((await at.get(rosas))!.createdBy).toBe('Erased customer');
  });
});

describe('the hash of a record’s words', () => {
  const marks = (at: World) => at.t.run(async ctx => Object.fromEntries((await ctx.db.query('careErasureFinds').collect()).map(line => [line.rowId, line.mark])));

  it('is blank once the line is done, and once its record is gone or says something else', async () => {
    const at = await erasureWorld(modules);
    const [lead, note, gone, changed] = [
      await at.insert('leads', { email: OONA.email }), await at.insert('businessFacts', { body: `Ring ${OONA.phone}` }), await at.insert('suppliers', { note: `Ask ${OONA.name}` }), await at.insert('smsConsents', { guestName: OONA.name, phoneE164: '+66812349911' }),
    ];
    await at.erase(lead);
    await at.tick(changed);
    const after = await marks(at);
    expect(after[lead]).toBe('');
    for (const row of [note, gone, changed]) expect(after[row]).toMatch(/^[0-9a-f]{64}$/);
    await at.t.run(async ctx => { await ctx.db.delete(gone); await ctx.db.patch(changed, { guestName: 'Nobody', phoneE164: '+66800000000' }); });
    for (let cursor: string | null = null, page = 0; page < 5; page++) {
      cursor = await at.t.mutation(internal.visits.erasureJob.forgetMarks, { cursor });
      if (cursor === null) break;
    }
    // A tick from before the change doesn't count for what the record says now.
    expect((await at.lines()).filter(line => line.ticked)).toEqual([]);
    expect(await marks(at)).toEqual({ [lead]: '', [note]: after[note], [gone]: '', [changed]: '' });
    // The owner can take both off the list.
    const left = (await at.lines()).filter(line => line.gone || line.changed);
    expect(left).toHaveLength(2);
    for (const line of left) await at.owner.mutation(api.visits.erasure.dismiss, { customerId: at.customerId, line: line.id });
    expect(await at.listed()).toEqual({ [note]: 'numberNow' });
  });
});

describe('smaller things', () => {
  it('a line whose record has no page says what it is', async () => {
    const at = await erasureWorld(modules);
    await receive(at, 'facebook', { eventType: 'echo', recipient: 'nobody-known-1', messageText: `Dear ${OONA.name}` });
    await at.erase();
    expect(await at.lines()).toMatchObject([{ kind: 'note', what: 'Message log entry', href: null, canTick: false }]);
  });

  it('ticking all with their number leaves out what is still to come; one by one it can be ticked', async () => {
    const at = await erasureWorld(modules);
    const past = await at.insert('bookings', { ...guestOf(OONA), ...PAST_STAY });
    const coming = await at.insert('bookings', { ...guestOf(OONA), checkIn: '2026-11-17', checkOut: '2026-11-19', status: 'confirmed' });
    const visit = await at.insert('appointments', { ...guestOf(OONA), status: 'booked', start: NOON + DAY, end: NOON + DAY + 1 });
    await at.look();
    expect((await at.status()).numberNow).toBe(1);
    await at.owner.mutation(api.visits.erasure.tick, { customerId: at.customerId, lines: 'numberNow', ticked: true });
    const ticks = async () => (await at.lines()).filter(line => line.ticked).map(line => line.href);
    expect(await ticks()).toEqual([`/admin/hotel?booking=${past}`]);
    await at.tick(coming, visit);
    expect(await ticks()).toHaveLength(3);
  });

  it('the device key goes from the copies too', async () => {
    const at = await erasureWorld(modules);
    const DEVICE = 'device-of-hers-1';
    const stay = await at.insert('bookings', { customerId: at.customerId, ...guestOf(OONA), ...PAST_STAY, 'affiliateSnapshot.deviceKey': DEVICE });
    await at.insert('orders', { customerId: at.customerId, status: 'paid', 'affiliateSnapshot.deviceKey': DEVICE });
    await at.insert('affiliateCredits', { bookingId: stay, deviceKey: DEVICE, 'snapshot.deviceKey': DEVICE });
    await at.erase();
    expect(await saying(at, DEVICE)).toEqual([]);
  });

  it('a name is found with and without its accents, and the text around it keeps its place', async () => {
    const at = await erasureWorld(modules, { ...OONA, name: 'José Díaz' });
    const notes = [['Señor Jose Diaz, façade villa', 'Señor Erased customer, façade villa'], ['JOSÉ DÍAZ at 9', 'Erased customer at 9'], ['Diáz, José or Josefa', 'Erased customer or Josefa']];
    const rows = [];
    for (const [body] of notes) rows.push(await at.insert('businessFacts', { body }));
    await at.erase(...rows);
    expect((await Promise.all(rows.map(row => at.get(row)))).map(row => row!.body)).toEqual(notes.map(([, after]) => after));
  });

  it('says when a number is too short to search with', async () => {
    const at = await erasureWorld(modules, { ...OONA, phone: '555 101' });
    await at.look();
    expect((await at.status()).unsearched).toEqual(['short']);
    await at.start();
    await at.finish();
    expect((await at.status()).unsearched).toEqual(['short']);
  });

  it('too many records to start in one go: a clear answer in the dialog and at the start, and nothing half done', async () => {
    const at = await erasureWorld(modules, OONA, true);
    /** Profiles merged into hers, each with this many stays, visits, chats and bills. */
    const merge = async (profiles: number, each: number) => {
      for (let n = 0; n < profiles; n++) {
        const id = await at.customer({ name: OONA.name }, { mergedInto: at.customerId, archivedAt: 1 });
        for (const [table, set] of [
          ['bookings', { customerId: id, ...guestOf(OONA), ...PAST_STAY }], ['appointments', { attendeeId: id, ...guestOf(OONA), status: 'completed' }], ['conversations', { customerId: id }], ['orders', { customerId: id, status: 'paid' }],
        ] as [TableNames, Record<string, unknown>][]) {
          const row = { ...(await at.get(await at.insert(table, set)))!, _id: undefined, _creationTime: undefined };
          for (let from = 1; from < each; from += 100) await at.t.run(async ctx => { for (let m = from; m < Math.min(each, from + 100); m++) await ctx.db.insert(table, row as never); });
        }
      }
    };
    await merge(5, 110);
    await at.look();
    expect((await at.owner.query(api.visits.erasure.preview, { customerId: at.customerId })).blockers).toEqual([]);
    await merge(5, 110);
    await at.look();
    const [stop] = (await at.owner.query(api.visits.erasure.preview, { customerId: at.customerId })).blockers;
    expect(stop).toEqual({ label: 'Too many records', todo: 'This customer has more records than can be erased in one go. Ask support to do it.', href: `/admin/customers/${at.customerId}` });
    const before = await at.get(at.customerId);
    await expect(at.start()).rejects.toThrow('more records than can be erased in one go');
    expect(await at.get(at.customerId)).toEqual(before);
    expect((await at.job()).phase).toBe('look');
  }, 60_000);

  it('a look that failed is not carried on once erasing is switched off; an erasing already begun is', async () => {
    const at = await erasureWorld(modules);
    await at.owner.mutation(api.visits.erasure.look, { customerId: at.customerId });
    const { _id } = await at.job();
    await at.t.run(ctx => ctx.db.patch(_id, { status: 'failed' }));
    vi.stubEnv('CUSTOMER_ERASE_ENABLED', 'false');
    await expect(at.owner.mutation(api.visits.erasure.look, { customerId: at.customerId })).rejects.toThrow('switched off');
    expect((await at.job()).status).toBe('failed');
    await at.t.run(ctx => ctx.db.patch(_id, { phase: 'erase', stage: 'own' }));
    await at.owner.mutation(api.visits.erasure.look, { customerId: at.customerId });
    expect((await at.job()).status).toBe('running');
  });
});

describe('answers left on an appointment when its guest changed while the page was off', () => {
  const FIELDS = [{ key: 'pickup', label: 'Pickup', type: 'text', purpose: 'x', subject: 'activity', stage: 'beforeService', audience: ['desk'], visibility: 'standard', required: true }];
  const world = async () => {
    const at = await erasureWorld(modules);
    const visit = await at.appointment({ status: 'arrived', customerId: at.customerId });
    await at.t.run(ctx => ctx.db.patch(visit, { intakeRevision: 'one' }));
    const row = await at.insert('appointmentIntakeAnswers', { appointmentId: visit, subject: 'activity', revision: 3, bookingAnswers: {}, beforeServiceAnswers: { pickup: 'Garden suite 41' }, snapshot: { revision: 'one', fields: FIELDS } });
    const later = () => vi.setSystemTime(Date.now() + 1000);
    const link = async (customerId: Id<'customers'> | null) => {
      later();
      await at.owner.mutation(api.services.commands.setAppointmentAttendee.setAppointmentAttendee, { appointmentId: visit, customerId, expectedRevision: (await at.get(visit))!.revision ?? 0, reason: 'Different guest' });
      later();
    };
    const off = async (work: () => Promise<unknown>) => { vi.stubEnv('CUSTOMER_VISIT_ENABLED', ''); await work(); vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true'); };
    const said = async (pickup: string) => {
      const { revision, appointmentRevision } = (await at.owner.query(api.services.intake.appointmentDetails, { appointmentId: visit }))!;
      await at.owner.mutation(api.services.intake.saveBeforeServiceAnswers, { appointmentId: visit, expectedRevision: revision, ...(appointmentRevision === undefined ? {} : { expectedAppointmentRevision: appointmentRevision }), answers: { pickup } });
    };
    const asked = { appointmentId: visit, bookingAnswers: {}, snapshot: { revision: 'one', fields: FIELDS } };
    return { at, visit, row, link, off, said, asked, other: await at.customer(ROSA), third: await at.customer({ name: 'Third Example', phone: '+66 82 000 7788', email: 'third@example.com' }) };
  };

  it.each(['somebody else', 'nobody', 'somebody else, then a third'])('given to %s: emptied, and the questions stay', async way => {
    const { at, row, link, off, asked, other, third } = await world();
    await off(async () => { await link(way === 'nobody' ? null : other); if (way.endsWith('third')) await link(third); });
    await at.erase();
    expect(await at.get(row)).toMatchObject(asked);
    expect(await at.get(row)).not.toHaveProperty('beforeServiceAnswers');
    expect(await saying(at, 'Garden suite')).toEqual([]);
    // The page off again: nothing of theirs comes back.
    vi.stubEnv('CUSTOMER_VISIT_ENABLED', '');
    expect((await at.owner.query(api.services.intake.appointmentDetails, { appointmentId: (await at.get(row))!.appointmentId }))?.beforeServiceAnswers).toBeUndefined();
  });

  it('they count among the records the erasing changed', async () => {
    const changed = async (left: boolean) => {
      vi.setSystemTime(NOON);
      const { at, row, link, off, other } = await world();
      await off(() => link(other));
      if (!left) await at.t.run(ctx => ctx.db.patch(row, { beforeServiceAnswers: undefined }));
      await at.erase();
      return (await at.job()).removed;
    };
    expect(await changed(true)).toEqual(await changed(false) + 1);
  });

  it('answered anew since, they are the next guest’s and stay', async () => {
    const { at, row, link, off, said, other } = await world();
    await off(() => link(other));
    await said('Main gate');
    const before = await at.texts([row]);
    await at.erase();
    expect(await at.texts([row])).toEqual(before);
  });

  it('so do those of a guest who changed while the page was on, and of a booking that was never theirs', async () => {
    const { at, row, link, said, other } = await world();
    await link(other);
    await said('Main gate');
    const elsewhere = await at.appointment({ status: 'arrived', customerId: other });
    const answers = await at.insert('appointmentIntakeAnswers', { appointmentId: elsewhere, subject: 'activity', revision: 1, bookingAnswers: { pickup: 'Pier' }, snapshot: { revision: 'one', fields: FIELDS } });
    const before = await at.texts([row, answers]);
    await at.erase();
    expect(await at.texts([row, answers])).toEqual(before);
    expect(await saying(at, 'Garden suite')).toEqual([]);
  });

  it('with more changes than are looked at, they are emptied rather than guessed', async () => {
    const { at, visit, row, link, off, asked, other } = await world();
    await off(() => link(other));
    await at.t.run(async ctx => {
      const [{ _id, _creationTime, ...change }] = await ctx.db.query('recordChanges').withIndex('by_appointmentId_and_at', q => q.eq('appointmentId', visit)).order('desc').take(1);
      for (let i = 0; i <= 100; i++) await ctx.db.insert('recordChanges', { ...change, at: Date.now(), appointmentAudit: { ...change.appointmentAudit!, changes: [{ field: 'notes', from: null, to: 'x' }] } });
      return [_id, _creationTime];
    });
    await at.erase();
    expect(await at.get(row)).toMatchObject(asked);
    expect(await at.get(row)).not.toHaveProperty('beforeServiceAnswers');
  });
});
