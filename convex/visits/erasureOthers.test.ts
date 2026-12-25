// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import { digitsOf, erasureWorld, guestOf, OONA, PAST_STAY } from '../testing/erasure.test-support';
import { NOON } from '../testing/customerVisit.test-support';

/** What the second check of erasing proved wrong, each with its own people. All of them are invented. */
const modules = Object.fromEntries(Object.entries(import.meta.glob('../**/*.ts')).map(([path, load]) => [path.replace(/^\.\//, '../visits/'), load]));

beforeEach(() => {
  vi.useFakeTimers({ now: NOON });
  vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true');
  vi.stubEnv('CUSTOMER_ERASE_ENABLED', 'true');
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

const NIRAN = { name: 'Niran Suwan', phone: '+66 86 700 1122', email: 'niran@suwan.example' };
const PIM = { name: 'Pim Lertsiri', phone: '+66 89 555 0101', email: 'pim@lertsiri.example' };
const ROSA = { name: 'Rosa Vale', phone: '+66 82 000 4455', email: 'rosa@vale.example' };
const SIV = { name: 'Siv Aune', phone: '+66 83 000 7788', email: 'siv@aune.example' };
type World = Awaited<ReturnType<typeof erasureWorld>>;

let message = 0;
/** A message as the WhatsApp webhook hands it over. */
const whatsapp = async (at: World, from: string, text: string, profileName: string, account = 'phone-id-1') => {
  await at.t.mutation(internal.messaging.ingress.accept, { channel: 'whatsapp', events: [{
    eventKey: `message:${++message}`, accountId: account, eventType: 'message', recipient: from, messageText: text, profileName, eventTimestamp: Date.now(),
  }] });
  const chats = await at.t.run(ctx => ctx.db.query('conversations').collect());
  return chats.find(chat => chat.channelRecipientId === from)!;
};

describe('a number that was only typed for her', () => {
  it('Niran, whom she booked for: his chats, his lead and his consent are not even listed', async () => {
    const at = await erasureWorld(modules);
    const stay = await at.insert('appointments', { attendeeId: at.customerId, ...guestOf(NIRAN), status: 'completed', notes: 'firm' });
    const chat = await at.insert('conversations', { channel: 'whatsapp', visitorId: `whatsapp:${digitsOf(NIRAN.phone)}`, visitorName: 'Niran', visitorPhone: NIRAN.phone });
    const sms = await at.insert('conversations', { channel: 'sms', visitorId: 'sms:+66867001122', visitorPhone: '+66867001122' });
    const his = [chat, sms, await at.insert('messages', { sessionId: chat, content: 'see you at nine' }), await at.insert('leads', { email: NIRAN.email }), await at.insert('smsConsents', { phoneE164: '+66867001122', guestName: NIRAN.name })];
    const before = await at.texts(his);
    await at.look();
    // Only the visit itself, for the owner to judge the other name on it.
    expect(await at.listed()).toEqual({ [stay]: 'anotherName' });
    await at.start();
    await at.finish();
    expect(await at.texts(his)).toEqual(before);
    expect(await at.get(stay)).toMatchObject({ guestName: NIRAN.name, guestPhone: NIRAN.phone });
    expect((await at.get(stay))!.notes).toBeUndefined();
  });

  it('Pim, whose number was typed on her profile once by mistake: listed, never touched on its own', async () => {
    const at = await erasureWorld(modules);
    await at.insert('recordChanges', { entityType: 'customer', entityId: at.customerId, before: { phone: PIM.phone }, after: { phone: OONA.phone } });
    const chat = await whatsapp(at, digitsOf(PIM.phone), 'my booking please', 'Pim');
    const booking = await at.insert('bookings', { ...guestOf(PIM), ...PAST_STAY, adminNotes: `Pim Lertsiri ${PIM.phone} late arrival` });
    const his = [chat._id as string, booking, ...(await at.t.run(ctx => ctx.db.query('messages').collect())).map(row => row._id)];
    const before = await at.texts(his);
    await at.look();
    expect(await at.listed()).toEqual({ [chat._id]: 'numberBefore', [booking]: 'numberBefore' });
    expect((await at.status()).numberNow).toBe(0);
    await at.owner.mutation(api.visits.erasure.tick, { customerId: at.customerId, lines: 'numberNow', ticked: true });
    await at.start();
    await at.finish();
    expect(await at.texts(his)).toEqual(before);
  });

  it('the reception number on her profile: nothing is searched with it, and the owner is told', async () => {
    const RECEPTION = '+66 76 555 100';
    const at = await erasureWorld(modules, { ...OONA, phone: RECEPTION });
    await at.t.run(async ctx => {
      const settings = await ctx.db.query('siteSettings').first();
      if (settings) await ctx.db.patch(settings._id, { contactPhone: RECEPTION });
    });
    if (!await at.t.run(ctx => ctx.db.query('siteSettings').first())) await at.insert('siteSettings', { contactPhone: RECEPTION });
    const fact = await at.insert('businessFacts', { title: 'Reception', body: `Call reception ${RECEPTION}` });
    const [before] = await at.texts([fact]);
    await at.erase();
    expect(await at.texts([fact])).toEqual([before]);
    expect(await at.listed()).toEqual({});
    expect(await at.status()).toMatchObject({ state: 'completed', lines: 0, unsearched: ['resort'] });
  });

  it.each([
    ['a staff member', 'staffGrants', { email: OONA.email }],
    ['a partner', 'marketingAffiliates', { contactEmail: OONA.email }],
    ['a supplier', 'suppliers', { name: 'Linen', email: OONA.email }],
    ['another customer', 'customers', { name: 'Marlow Brandvik', email: OONA.email, emailNormalized: OONA.email }],
  ] as const)('an address that is %s’s too is not searched with', async (_who, table, set) => {
    const at = await erasureWorld(modules);
    await at.insert(table, set);
    const lead = await at.insert('leads', { email: OONA.email });
    await at.look();
    expect(await at.listed()).toEqual({});
    expect((await at.status()).unsearched).toHaveLength(1);
    await at.start();
    await at.finish();
    expect(await at.get(lead)).not.toBeNull();
  });
});

describe('a second id on somebody else’s row', () => {
  it('Rosa’s visit, which finance once put under her: nothing of it changes', async () => {
    const at = await erasureWorld(modules);
    const rosa = await at.customer(ROSA);
    const visit = await at.insert('appointments', { reportCustomerId: at.customerId, attendeeId: rosa, ...guestOf(ROSA), status: 'completed', notes: 'sore neck', accessToken: 'rosa-link' });
    const hers = [visit as string, await at.insert('appointmentIntakeAnswers', { appointmentId: visit, beforeServiceAnswers: { allergy: 'none' } })];
    const before = await at.texts(hers);
    await at.erase();
    expect(await at.texts(hers)).toEqual(before);
    expect(await at.listed()).toEqual({});
  });

  it('counts only where the main link is empty and nobody else is named', async () => {
    const at = await erasureWorld(modules);
    const bare = await at.insert('appointments', { reportCustomerId: at.customerId, ...guestOf(OONA), status: 'completed' });
    const rosas = await at.insert('appointments', { reportCustomerId: at.customerId, ...guestOf(ROSA), status: 'completed' });
    const [before] = await at.texts([rosas]);
    await at.erase();
    expect((await at.get(bare))!.guestName).toBe('Erased customer');
    expect(await at.texts([rosas])).toEqual([before]);
    expect(await at.listed()).toEqual({ [rosas]: 'counted' });
  });

  it('Siv’s chat, where she was the signed-in attendee of the last message: every message stays', async () => {
    const at = await erasureWorld(modules);
    const siv = await at.customer(SIV);
    const chat = await at.insert('conversations', { customerId: siv, visitorName: SIV.name, 'lastDeliveryStatus.serviceAttendee.customerId': at.customerId });
    const event = await at.insert('channelEvents', { sessionId: chat, 'serviceAttendee.customerId': at.customerId, messageText: 'book for us both' });
    const hers = [chat as string, event, await at.insert('messages', { sessionId: chat, content: 'I would like the garden view' })];
    const before = await at.texts(hers);
    await at.erase();
    expect(await at.texts(hers)).toEqual(before);
  });
});

describe('real chats', () => {
  it('through the webhook: found by its number, emptied and closed when ticked, and a later message starts a new chat', async () => {
    const at = await erasureWorld(modules);
    const chat = await whatsapp(at, digitsOf(OONA.phone), 'my knee hurts', 'oo 🌸');
    expect(chat.visitorId).toBe(`whatsapp:phone-id-1:${digitsOf(OONA.phone)}`);
    await at.look();
    expect(await at.lines()).toMatchObject([{ kind: 'chat', reason: 'numberNow', ticked: false, name: 'oo 🌸', what: 'whatsapp', href: `/admin/chats?session=${chat._id}` }]);
    await at.tick(chat._id);
    await at.start();
    await at.finish();
    const rows = await at.all();
    for (const word of ['knee', 'oo 🌸', digitsOf(OONA.phone)]) expect(rows.filter(row => row.text.includes(word)).map(row => row.table), word).toEqual([]);
    expect(await at.get(chat._id)).toMatchObject({ adminStatus: 'resolved', aiPaused: true });
    const later = await whatsapp(at, digitsOf(OONA.phone), 'hello again', 'oo');
    expect(later._id).not.toBe(chat._id);
  });

  it('from a WhatsApp user id with no number: found by the name only, and left alone unless ticked', async () => {
    const at = await erasureWorld(modules);
    const chat = await whatsapp(at, 'US.13491208655302741918', 'hello', OONA.name);
    await at.erase();
    expect(await at.listed()).toEqual({ [chat._id]: 'sameName' });
    expect((await at.get(chat._id))!.visitorName).toBe(OONA.name);
  });

  it.each([
    ['sms', { visitorId: 'sms:+66812349911', visitorPhone: '+66812349911' }], ['email', { visitorId: `email:${OONA.email}`, visitorEmail: OONA.email }],
    ['web', { visitorId: 'web-1', visitorEmail: OONA.email }], ['line', { visitorId: 'line:acc:U1', visitorName: OONA.name }],
    ['facebook', { visitorId: 'facebook:acc:7', visitorPhone: '081-234-9911' }], ['instagram', { visitorId: 'instagram:acc:9', visitorContactHandle: OONA.phone }],
  ])('on %s', async (channel, set) => {
    const at = await erasureWorld(modules);
    const chat = await at.insert('conversations', { channel, ...set });
    const message = await at.insert('messages', { sessionId: chat, content: 'nut allergy' });
    await at.erase(chat);
    expect((await at.get(message))!.content).toBe('');
    expect(await at.get(chat)).toMatchObject({ visitorId: `erased:${chat}`, customerId: at.customerId });
  });

  it('more than a hundred linked chats all lose their number and key', async () => {
    const at = await erasureWorld(modules);
    await at.t.run(async ctx => {
      for (let n = 0; n < 230; n++) await ctx.db.insert('conversations', { channel: 'web', visitorId: `web-${n}`, visitorPhone: OONA.phone, guestTokenHash: `hash-${n}`, customerId: at.customerId, createdAt: n } as never);
    });
    await at.erase();
    const chats = await at.t.run(ctx => ctx.db.query('conversations').collect());
    expect(chats.filter(chat => chat.guestTokenHash || chat.visitorPhone || !chat.visitorId?.startsWith('erased:'))).toEqual([]);
  });
});

describe('rows that moved to somebody else', () => {
  it('a corrected payer: her details on the bill are listed, and go when ticked; Rosa and the money stay', async () => {
    const at = await erasureWorld(modules);
    const rosa = await at.customer(ROSA);
    const bill = await at.insert('orders', {
      customerId: rosa, status: 'paid', total: 1200, 'customerSnapshot.name': OONA.name, 'customerSnapshot.phone': OONA.phone, 'customerSnapshot.email': OONA.email, 'amendedCustomer.name': ROSA.name, 'amendedCustomer.phone': ROSA.phone,
    });
    const correction = await at.insert('orderCorrections', { orderId: bill, customerIdBefore: at.customerId, customerIdAfter: rosa, 'customerBefore.name': OONA.name, 'customerBefore.phone': OONA.phone, 'customerAfter.name': ROSA.name });
    await at.look();
    expect(await at.lines()).toMatchObject([{ kind: 'bill', reason: 'numberNow', owner: ROSA.name, href: `/admin/checkout?order=${bill}` }]);
    await at.tick(bill);
    await at.start();
    await at.finish();
    expect(await at.get(bill)).toMatchObject({ customerId: rosa, total: 1200, customerSnapshot: { name: 'Erased customer' }, amendedCustomer: { name: ROSA.name, phone: ROSA.phone } });
    expect((await at.get(bill))!.customerSnapshot!.phone).toBeUndefined();
    expect(await at.get(correction)).toMatchObject({ customerBefore: { name: 'Erased customer' }, customerAfter: { name: ROSA.name } });
  });

  it('a stay and a visit now linked to Rosa, and that visit’s history', async () => {
    const at = await erasureWorld(modules);
    const rosa = await at.customer(ROSA);
    const stay = await at.insert('bookings', { customerId: rosa, ...guestOf(OONA), ...PAST_STAY, accessToken: 'rosa-stay' });
    const visit = await at.insert('appointments', { attendeeId: rosa, ...guestOf(ROSA), status: 'completed' });
    const history = await at.insert('recordChanges', { entityType: 'appointment', entityId: visit, appointmentId: visit, before: { guestName: OONA.name, price: 900 }, after: { guestName: ROSA.name, price: 900 } });
    await at.look();
    expect(await at.listed()).toEqual({ [stay]: 'numberNow', [visit]: 'sameName' });
    await at.tick(stay, visit);
    await at.start();
    await at.finish();
    expect(await at.get(stay)).toMatchObject({ customerId: rosa, guestName: 'Erased customer', guestPhone: '', accessToken: 'rosa-stay' });
    expect(await at.get(visit)).toMatchObject(guestOf(ROSA));
    expect(await at.get(history)).toMatchObject({ before: { guestName: 'Erased customer', price: 900 }, after: { guestName: ROSA.name } });
  });
});
