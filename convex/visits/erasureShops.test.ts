// @vitest-environment edge-runtime
/// <reference types="vite/client" />
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Id, TableNames } from '../_generated/dataModel';
import { NOON } from '../testing/customerVisit.test-support';
import { erasureWorld, guestOf, OONA, PAST_STAY, type Person } from '../testing/erasure.test-support';

/**
 * Many made-up shops, each filled at random with the ways people get mixed up: a number two customers share, a
 * number typed on the wrong profile, a friend's visit booked under her, rows moved to somebody else, people of
 * one name. Whose a row is, is worked out here from how it was made, apart from the code that erases.
 */
const modules = Object.fromEntries(Object.entries(import.meta.glob('../**/*.ts')).map(([path, load]) => [path.replace(/^\.\//, '../visits/'), load]));

beforeEach(() => {
  vi.useFakeTimers({ now: NOON });
  vi.stubEnv('CUSTOMER_VISIT_ENABLED', 'true');
  vi.stubEnv('CUSTOMER_ERASE_ENABLED', 'true');
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

const FORMER = { name: OONA.name, phone: '+66 84 777 3131', email: 'oona.b@old.example' };
const NAMESAKE = { name: OONA.name, phone: '+66 85 646 2020', email: 'the-other@oona.example' };
const PETRA = { name: 'Petra Lindqvist', phone: '+66 86 700 1122', email: 'petra@lindqvist.example' };
/** Nobody's customer. */
const TOVE = { name: 'Tove Sandnes', phone: '+66 89 555 0101', email: 'tove@sandnes.example' };

function dice(seed: number) {
  let state = seed * 0x9e3779b1;
  const next = () => {
    state = state + 0x6d2b79f5 | 0;
    let mixed = Math.imul(state ^ state >>> 15, 1 | state);
    mixed = mixed + Math.imul(mixed ^ mixed >>> 7, 61 | mixed) ^ mixed;
    return ((mixed ^ mixed >>> 14) >>> 0) / 4294967296;
  };
  const one = <T,>(...from: T[]) => from[Math.floor(next() * from.length)];
  return { one, chance: (share: number) => next() < share };
}

/** How a number is typed: as on the profile, digits only, at home, with dashes. */
const spelled = (phone: string) => { const local = `0${phone.replace(/\D/g, '').slice(2)}`; return [phone, phone.replace(/\D/g, ''), local, `${local.slice(0, 3)}-${local.slice(3, 6)}-${local.slice(6)}`]; };

type Owner = 'her' | 'petra' | 'namesake' | null;
type Made = { id: string; table: TableNames; owner: Owner; on?: Made; /** Somebody else's name on a visit that was only counted for her. */ keeps?: string };

async function shop(seed: number) {
  const { one, chance } = dice(seed);
  // What is wrong in this shop.
  const shared = chance(0.25), wrongNumber = !shared && chance(0.3), wrongBefore = chance(0.4);
  const her: Person = wrongNumber ? { ...OONA, phone: TOVE.phone } : OONA;
  const at = await erasureWorld(modules, her);
  const petra = shared ? { ...PETRA, phone: her.phone } : PETRA;
  const ids = { her: at.customerId, petra: await at.customer(petra), namesake: await at.customer(NAMESAKE) };
  const people: Person[] = [her, FORMER, NAMESAKE, petra, TOVE, { ...petra, phone: her.phone }, { ...her, phone: TOVE.phone, email: TOVE.email }];
  const rows: Made[] = [];
  await at.insert('recordChanges', { entityType: 'customer', entityId: ids.her, before: { phone: FORMER.phone, email: FORMER.email }, after: { phone: her.phone } });
  if (wrongBefore) await at.insert('recordChanges', { entityType: 'customer', entityId: ids.her, before: { phone: one(PETRA, TOVE).phone }, after: { phone: her.phone } });

  const who = (): Owner => one<Owner>('her', 'her', 'petra', 'namesake', null, null);
  const idOf = (owner: Owner) => owner ? ids[owner] : undefined;
  const words = () => { const person = one(...people); return one('window seat', person.name, `call ${person.name} on ${one(...spelled(person.phone!))}`, `mail ${person.email}`, `ring ${one(...spelled(person.phone!))} after six`); };
  /** Hers, whatever else is said there: her name, with a number or address of hers or none. */
  const isHers = (person: Person | null) => !person || person === her || person === FORMER;
  const add = async (table: TableNames, owner: Owner, set: Record<string, unknown>, on?: Made) => { const made: Made = { id: await at.insert(table, set) as string, table, owner, ...(on ? { on } : {}) }; rows.push(made); return made; };
  const pick = (table: TableNames) => { const found = rows.filter(row => row.table === table); return found.length ? one(...found) : undefined; };
  /** The row's own link; without one, the row it hangs on, then another id of hers: both only with nobody else's contact. */
  const ownerOf = (link: Owner, on: Made | undefined, second: boolean, contact: Person | null): Owner => {
    if (link) return link;
    const found = on?.owner ?? (second ? 'her' : null);
    return found === 'her' && !isHers(contact) ? null : found;
  };

  const make: (() => Promise<unknown>)[] = [
    async () => {
      const link = who(), contact = one(...people), friend = link !== 'her' && chance(0.3);
      await add('bookings', link, {
        ...(link ? { customerId: idOf(link) } : {}), ...guestOf(contact), ...PAST_STAY, totalPrice: 4000 + rows.length, adminNotes: words(), createdBy: 'web',
        ...(friend ? { 'promotion.invite.customerId': ids.her, 'promotion.invite.firstName': 'Oona', 'promotion.invite.code': 'OONA7K' } : {}),
      });
    },
    async () => {
      const link = who(), contact = one(...people), on = chance(0.5) ? pick('bookings') : undefined, second = chance(0.2);
      const visit = await add('appointments', ownerOf(link, on, second, contact), {
        ...(link ? { attendeeId: idOf(link) } : {}), ...(on ? { bookingId: on.id } : {}), ...(second ? { reportCustomerId: ids.her } : {}), ...guestOf(contact), status: 'completed', price: 900 + rows.length, notes: words(),
      }, on);
      if (!link && second && !isHers(contact) && contact.name !== OONA.name) visit.keeps = contact.name;
    },
    async () => {
      const link = who(), contact = chance(0.7) ? one(...people) : null, on = chance(0.5) ? pick(one('bookings', 'appointments')) : undefined;
      await add('orders', ownerOf(link, on, false, contact), {
        ...(link ? { customerId: idOf(link) } : {}), ...(on ? { [on.table === 'bookings' ? 'bookingId' : 'appointmentId']: on.id } : {}), status: 'paid', total: 1200 + rows.length,
        ...(contact ? { 'customerSnapshot.name': contact.name, 'customerSnapshot.phone': contact.phone, 'customerSnapshot.email': contact.email } : {}),
      }, on);
    },
    async () => {
      const on = pick('orders'), link = chance(0.3) ? one<Owner>('her', 'petra') : null;
      if (on) await add('orderLines', link ?? on.owner, { orderId: on.id, ...(link ? { 'coverage.attendeeId': idOf(link) } : {}), ...one({ kind: 'service', name: 'Massage' }, { kind: 'extra', name: words() }), unitPrice: 700, staffNote: words(), flight: words() }, on);
    },
    async () => {
      const on = pick('orders'), side = one<Exclude<Owner, null>>('her', 'petra');
      if (on) await add('orderCorrections', on.owner, { orderId: on.id, reason: words(), customerIdBefore: ids[side], 'customerBefore.name': side === 'her' ? her.name : petra.name, 'customerBefore.phone': side === 'her' ? her.phone : petra.phone }, on);
    },
    async () => { const on = pick('orders'); if (on) await add('orderRefunds', on.owner, { orderId: on.id, amount: 100, reason: words() }, on); },
    async () => { const on = pick('bookings'); if (on) await add('bookingPayments', on.owner, { bookingId: on.id, amount: 500, status: 'recorded', note: words() }, on); },
    async () => {
      const link = who(), contact = chance(0.7) ? one(...people) : null;
      await add('conversations', link, { ...(link ? { customerId: idOf(link) } : {}), channel: one('web', 'whatsapp', 'sms', 'facebook'), channelAccountId: 'desk-1', channelRecipientId: `scoped-${rows.length}`, visitorId: `v-${rows.length}`, ...(contact ? { visitorName: contact.name, visitorPhone: contact.phone } : {}), 'lastMessagePreview.content': words(), messageCount: 2 });
    },
    async () => {
      // A reply from Meta's own app: it names the chat's recipient, never the chat.
      const on = pick('conversations'), chat = on && await at.get(on.id as Id<'conversations'>);
      if (on && (chat?.channel === 'facebook' || chat?.channel === 'whatsapp')) await add('channelEvents', on.owner, { channel: chat.channel, accountId: 'desk-1', recipient: chat.channelRecipientId, eventType: 'echo', messageText: words(), 'attachments[].url': 'https://cdn.example/photo' }, on);
    },
    async () => { const on = pick('conversations'); if (on) await add('messages', on.owner, { sessionId: on.id, content: words() }, on); },
    async () => { const link = who(), contact = one(...people); await add('smsConsents', link, { ...(link ? { customerId: idOf(link) } : {}), guestName: contact.name, phoneE164: contact.phone!.replace(/\s/g, '') }); },
    async () => { await add('leads', null, { email: one(...people).email }); },
    async () => {
      const on = pick('bookings');
      if (!on) return;
      const guest = await add('stayingGuests', on.owner, { bookingId: on.id }, on), [firstName, lastName] = one(her, petra, TOVE).name.split(' ');
      await add('occupantRegistrations', on.owner === 'her' && firstName !== 'Oona' ? null : on.owner, { occupantId: guest.id, answers: { firstName, lastName, passport: 'AA1234567' } });
    },
    async () => {
      const on = pick(one('bookings', 'appointments', 'orders'));
      if (on) await add('recordChanges', on.owner, { entityType: { bookings: 'booking', appointments: 'appointment', orders: 'order' }[on.table as 'bookings'], entityId: on.id, before: { customerId: ids.her, note: words() }, after: { total: 5 }, reason: words() }, on);
    },
    ...([['staffDays', 'note'], ['staffTimeOff', 'label'], ['businessFacts', 'body'], ['stockMovements', 'reason'], ['dateBlocks', 'reason']] as const).map(([table, path]) => () => add(table, null, { [path]: words() })),
    async () => { const owner = who(); if (owner) await add('customerWarnings', owner, { customerId: idOf(owner), text: words() }); },
    async () => { const owner = who(); if (owner) await add('receiptSnapshots', null, { customerId: idOf(owner), 'buyer.name': one(...people).name, total: 900 }); },
    async () => { const owner = who(); if (owner) await add('pointsEntries', null, { customerId: idOf(owner), points: 40 }); },
    async () => { await add('commissionEntries', null, { label: 'Massage', amount: 90 }); },
  ];
  // Stays, visits, bills and chats first, so the rest has something to hang on.
  for (let row = 0; row < 12; row++) await make[one(0, 0, 1, 2, 7)]();
  for (let row = 0; row < 38; row++) await one(...make)();

  const numbers = [...shared ? [] : [her.phone!], FORMER.phone].flatMap(spelled);
  /** Her words as a look can find them on other people's rows. */
  const names = (text: string, own: Owner) => (own !== 'namesake' && text.includes(OONA.name)) || numbers.some(number => text.includes(number)) || text.includes(OONA.email) || text.includes(FORMER.email);
  return { at, rows, shared, names, one, chance };
}

type Shop = Awaited<ReturnType<typeof shop>>;
const PAPERS: TableNames[] = ['receiptSnapshots', 'pointsEntries', 'commissionEntries'];
const MONEY: TableNames[] = ['bookings', 'appointments', 'orders', 'orderLines', 'orderRefunds', 'bookingPayments', 'stockMovements', ...PAPERS];

/** Every figure in a row, but the counters of its own edits. */
const figures = (text: string) => { const found: [string, number][] = []; JSON.parse(text, (key, value: unknown) => { if (typeof value === 'number' && !['revision', 'updatedAt'].includes(key)) found.push([key, value]); return value; }); return found; };
const under = (row: Made | undefined, ids: ReadonlySet<string>): boolean => row !== undefined && (ids.has(row.id) || under(row.on, ids));

async function check({ at, rows, shared, names }: Shop, ticked: readonly string[]) {
  const before = new Map((await at.all()).map(row => [row.id, row.text]));
  await at.start();
  await at.finish();
  expect((await at.job()).status).toBe('completed');
  const after = new Map((await at.all()).map(row => [row.id, row.text]));
  const listed = new Set(Object.keys(await at.listed())), chosen = new Set(ticked);
  for (const row of rows) {
    const was = before.get(row.id)!, is = after.get(row.id), about = `${row.table} of ${row.owner ?? 'nobody'}: ${was}`;
    // 1. Only her own rows and the ticked ones change; papers, points and commission never.
    if (row.owner !== 'her' && !under(row, chosen) || PAPERS.includes(row.table)) expect(is, about).toBe(was);
    // 2. No row with money in it goes, and no figure in one changes.
    if (MONEY.includes(row.table)) expect(figures(is ?? '{}'), about).toEqual(figures(was));
    // 3. What still names her is on the list, or a paper.
    // 4. A visit that names somebody else stays theirs, ticked or not; replies in her own chats lose who they went to.
    if (row.keeps) expect(is, about).toContain(row.keeps);
    if (row.table === 'channelEvents' && row.owner === 'her') expect(is, about).not.toMatch(/scoped-|cdn\.example/);
    if (is && !PAPERS.includes(row.table) && names(is, row.owner)) expect(under(row, listed), `not listed, ${about}`).toBe(true);
  }
  if (shared) expect((await at.status()).unsearched).toContain('shared');
}

const SHOPS = Number(process.env.ERASURE_SHOPS ?? 24), FIRST = Number(process.env.ERASURE_FIRST ?? 1), PARTS = 4;
for (let part = 0; part < PARTS; part++) {
  const seeds = Array.from({ length: SHOPS }, (_, index) => FIRST + index).filter(seed => seed % PARTS === part);
  it(`nothing ticked: only what is linked to her changes (${seeds.length} shops, ${part + 1})`, async () => {
    for (const seed of seeds) {
      const made = await shop(seed);
      await made.at.look();
      await check(made, []).catch(error => { throw new Error(`Shop ${seed}: ${(error as Error).message}`); });
    }
  }, 120_000);
  it(`some ticked: those change too, and nothing else (${seeds.length} shops, ${part + 1})`, async () => {
    for (const seed of seeds) {
      const made = await shop(seed);
      await made.at.look();
      const ticked = Object.keys(await made.at.listed()).filter(() => made.chance(0.4));
      if (ticked.length) await made.at.tick(...ticked);
      await check(made, ticked).catch(error => { throw new Error(`Shop ${seed}: ${(error as Error).message}`); });
    }
  }, 120_000);
}
