// @vitest-environment node
/// <reference types="vite/client" />
import { convexTest } from 'convex-test';
import { makeFunctionReference } from 'convex/server';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { Id } from '../../convex/_generated/dataModel';
import schema from '../../convex/schema';
import { CUSTOMER_PERMISSIONS, type CustomerPermission } from '../../convex/shared/customerPermissions';
import { onClock, type StockClock } from '../support/stock-clock';
import { seedVisit } from '../support/visit-seed';
import './convex-components';

/**
 * Who may do what, measured: every public query and mutation of the whole app is called as a person with
 * one switch each, and as everyone else who matters. An endpoint "opens" for a person when it answers
 * them anything else than it answers a stranger who only signed in, so a new endpoint can't slip past.
 * The database holds the fixture's invented customers on a day with visits.
 */
const EVERY = [...CUSTOMER_PERMISSIONS];
const without = (...keys: CustomerPermission[]) => EVERY.filter(key => !keys.includes(key));

/** What one switch alone opens, for a customer who is here today. `any`: each of the fifteen opens it. */
const OPENS: Record<'any' | CustomerPermission, string[]> = {
  any: [
    'pos/customers:customerLens', 'pos/customers:getCustomer', 'pos/customers:listCustomers', 'pos/customerSearch:customerSuggest', 'pos/customerTags:customerTags', 'pos/customerTags:listTags',
    'bookings/guestLinks:customerStays',
    'visits/access:mine', 'visits/access:until', 'visits/activities:list', 'visits/forms:list', 'visits/answers:compare', 'visits/answers:last', 'visits/answers:save', 'visits/care:packages', 'visits/day:list', 'visits/day:next', 'visits/pageLink:target', 'visits/pageLink:today', 'visits/pageLink:erased',
    'visits/files:list', 'visits/files:correct', 'visits/files:mark', 'visits/warnings:close', 'visits/stay:details', 'visits/stay:registrationState', 'visits/visit:open', 'visits/visit:pastForms', 'visits/visit:pastBookings', 'visits/visit:completeStep', 'visits/visit:skipStep', 'visits/visit:undoStep',
  ],
  care: ['visits/answers:prepare', 'visits/care:current', 'visits/care:history', 'visits/warnings:list', 'pos/guestProfileOptions:forCustomer'],
  treat: ['visits/answers:prepare', 'visits/care:current', 'visits/care:history', 'visits/care:saveMap', 'visits/care:savePreferences', 'visits/visit:start', 'visits/visit:finish', 'visits/visit:confirmRead', 'visits/warnings:rules'],
  note: ['visits/care:current', 'visits/care:saveNote', 'visits/warnings:open'],
  healthSee: ['visits/health:open', 'visits/health:results', 'visits/health:standing', 'visits/health:status'],
  healthAdd: ['visits/answers:prepare', 'visits/health:consent', 'visits/health:saveResult', 'visits/health:saveReview', 'visits/health:setGoal', 'visits/health:standing', 'visits/health:status', 'visits/health:stopShare', 'visits/day:stopSharing'],
  photoSee: ['visits/files:open'],
  photoAdd: ['visits/files:beginUpload'],
  forms: ['visits/answers:prepare'],
  ids: [
    'bookings/occupantRegistration:roster', 'bookings/occupantRegistration:addGuest', 'bookings/occupantRegistration:openForEdit', 'bookings/occupantRegistration:confirmRegistration',
    'bookings/occupantRegistration:removeGuest', 'bookings/occupantRegistration:revealDocumentNumber', 'settings/guestDocumentScanStats:record',
  ],
  del: ['visits/files:remove', 'visits/files:restore'],
  book: [
    'pos/guestProfileOptions:forCustomer',
    'pos/customers:contactMatches', 'pos/customers:createCustomer', 'pos/customers:updateCustomer', 'pos/customers:customerHistory', 'pos/customerHistory:customerTimeline',
    'pos/customerConsent:customerConsent', 'pos/customerConsent:customerOccasions', 'pos/customerConsent:recordConsent', 'pos/customerConsent:setOccasions', 'pos/customerConsent:withdrawConsent',
    'pos/customerTags:addTag', 'pos/customerTags:removeTag', 'pos/customerTags:addTagToCustomers', 'pos/customerTags:removeTagFromCustomers',
    'visits/day:bookNext', 'visits/day:bookOptions', 'visits/day:cancelNext', 'visits/day:contact', 'visits/day:createCustomer', 'visits/day:freeTimes', 'visits/day:linkCustomer', 'visits/day:moveNext', 'visits/day:updateContact',
    'visits/stay:handKey', 'visits/visit:arrive',
    'notifications/admin:beforeCustomerVisitChange',
  ],
  // The till itself is measured against a cashier's below.
  money: [
    'pos/customers:createCustomer', 'pos/customers:customerMoney', 'pos/customers:customerOpenBills', 'pos/customers:listCustomerOrders', 'pos/customerHistory:customerBalances',
    'pos/customerHistory:customerTransactionPayments', 'pos/customerHistory:customerTransactions', 'pos/customerHistory:customerUnpaid', 'pos/customerValue:customerValue', 'pos/memberships:customerMembership',
    'visits/stay:balance', 'pos/customerCompanies:list', 'pos/customerMoney:balances', 'pos/customerMoney:payments', 'pos/customerMoney:transactions', 'pos/customerMoney:unpaid', 'pos/customerCompanies:save', 'pos/taxDocuments:get', 'pos/taxDocuments:stopLink', 'pos/taxDocuments:list', 'pos/taxDocuments:issue', 'pos/taxDocuments:printed', 'pos/taxDocuments:sendLink',
  ],
  refund: ['pos/customerMoney:refundTargets', 'pos/taxDocuments:cancel', 'pos/taxDocuments:creditFor', 'pos/taxDocuments:replace', 'pos/taxDocuments:skipCredit'],
  setup: ['visits/activities:archive', 'visits/activities:options', 'visits/activities:save', 'visits/forms:archive', 'visits/forms:save', 'visits/files:openedBy', 'pos/taxDocuments:settings', 'pos/taxDocuments:saveSettings'],
  openAll: ['pos/customerValue:listCustomerValues', 'pos/customerValue:notBackCounts', 'visits/files:moveTargets'],
};
/** What anyone with a grant gets, also with an empty list: their own access, their own guest account, and counting a how-to guide as watched (no names). */
const OWN_ACCOUNT = ['auth/staffAccess:claimInvite', 'auth/staffAccess:myAccess', 'marketing/access:current', 'pos/guestAccount:account', 'pos/guestEnrollment:status', 'settings/howTo:used'];

/** Of the customer page: what only the owner does, and what the customer's own link answers to anyone. No switch opens these. */
/** Sends older results out of the building: adding alone isn't enough. */
const NEEDS_BOTH = { 'visits/health:share': ['healthSee', 'healthAdd'] } as const;
const OWNER_ONLY = ['visits/access:invite', 'visits/access:people', 'visits/access:seeAs', 'visits/access:seeAsPage', 'visits/access:setPerson', 'visits/erasure:available', 'visits/erasure:dismiss', 'visits/erasure:erase', 'visits/erasure:lines', 'visits/erasure:look', 'visits/erasure:preview', 'visits/erasure:status', 'visits/erasure:tick', 'visits/erasure:unfinished'];
const BY_LINK = ['visits/resultPage:byToken', 'visits/resultPage:markOpened'];

type ArgType = { type: string; value?: unknown; tableName?: string };
type Endpoint = { name: string; isQuery: boolean; args: ArgType };
const ROOT = '../../convex/';
const modules = import.meta.glob(['../../convex/**/*.ts', '!../../convex/**/*.test.ts', '!../../convex/**/*.test-support.ts']);

async function publicEndpoints(): Promise<Endpoint[]> {
  const found: Endpoint[] = [];
  for (const [path, load] of Object.entries(modules)) {
    // Files for the Node runtime hold only actions and don't load here.
    const file = await load().catch(() => ({})) as Record<string, { isPublic?: true; isQuery?: true; isMutation?: true; exportArgs?: () => string } | undefined>;
    for (const [name, value] of Object.entries(file)) if (value?.isPublic && (value.isQuery || value.isMutation) && value.exportArgs) {
      found.push({ name: `${path.slice(ROOT.length, -3)}:${name}`, isQuery: Boolean(value.isQuery), args: JSON.parse(value.exportArgs()) as ArgType });
    }
  }
  return found;
}

type Ids = Record<string, string>;
/** Arguments the endpoint's own validator accepts, with rows that exist. `given` also fills that optional one. */
function sample(arg: ArgType, ids: Ids, name = ''): unknown {
  switch (arg.type) {
    case 'object': return Object.fromEntries(Object.entries(arg.value as Record<string, { fieldType: ArgType; optional: boolean }>)
      .filter(([key, field]) => !field.optional || ids.given === key).map(([key, field]) => [key, sample(field.fieldType, ids, key)]));
    case 'union': return name === 'cursor' ? null : sample((arg.value as ArgType[]).find(({ type }) => type !== 'null')!, ids, name);
    case 'literal': return arg.value;
    case 'array': return [];
    case 'record': return {};
    case 'boolean': return false;
    case 'number': return name === 'numItems' ? 10 : 1;
    case 'id': return ids[arg.tableName!] ?? `10099${arg.tableName}`;
    case 'string':
      if (name === 'customerId') return ids.customers;
      if (name === 'visit') return `a_${ids.appointments}`;
      if (name === 'requestId') return '00000000-0000-4000-8000-000000009999';
      if (/today|date|checkIn/i.test(name)) return '2026-12-23';
      if (/checkOut/i.test(name)) return '2026-12-25';
      return /query|search|^phone$|^email$/i.test(name) ? ids.search ?? 'x' : 'x';
    default: return null;
  }
}

const clock: StockClock = { now: 0 };
const SWITCHES = ['CUSTOMER_VISIT_ENABLED', 'HEALTH_RECORDS_ENABLED', 'TAX_DOCUMENTS_ENABLED', 'CUSTOMER_ERASE_ENABLED'];
const pageIs = (on: boolean) => { for (const name of SWITCHES) vi.stubEnv(name, on ? 'true' : ''); };
type Client = { ask: (endpoint: Endpoint, more?: Ids) => Promise<string> };
let endpoints: Endpoint[] = [];
let customers: Record<string, Id<'customers'>> = {};
let gone: Id<'customers'>;
let person: (name: string, access?: CustomerPermission[], role?: 'cashier' | 'manager') => Promise<Client>;
let stranger: Client, anonymous: Client;

beforeAll(() => onClock(clock, async () => {
  const t = convexTest(schema, modules);
  const seeded = await seedVisit(t, clock, 'day');
  customers = seeded.customers;
  const ids: Ids = {};
  gone = await t.run(async ctx => {
    for (const table of Object.keys(schema.tables)) {
      const row = await ctx.db.query(table as 'customers').first();
      if (row) ids[table] = row._id;
    }
    // Anna is in a villa with a registered guest; Somchai has an appointment. Both are here today.
    const visit = await ctx.db.query('appointments').withIndex('by_attendeeId_and_start', q => q.eq('attendeeId', customers.somchai)).order('desc').first();
    const stay = await ctx.db.query('bookings').withIndex('by_customerId_and_checkIn', q => q.eq('customerId', customers.anna)).order('desc').first();
    const guest = await ctx.db.query('stayingGuests').withIndex('by_bookingId_and_propertyId', q => q.eq('bookingId', stay!._id)).first();
    // A receipt and a tax invoice of Somchai's, so the paper endpoints are given papers that are there.
    const branchId = seeded.branchId, at = Date.now(), seller = { legalName: 'Resort Example', address: 'Example Road', taxId: '0105556000000', branchCode: '00000' };
    const paper = { branchId, customerId: customers.somchai, seller, lines: [], totals: { total: 0, vatBase: 0, exempt: 0, vat: 0 }, currency: 'THB' };
    ids.receiptSnapshots = await ctx.db.insert('receiptSnapshots', { ...paper, sourceKey: `appointment:${visit!._id}:x`, kind: 'payment', appointmentId: visit!._id, tenders: [], at, createdAt: at });
    ids.taxDocuments = await ctx.db.insert('taxDocuments', {
      ...paper, kind: 'taxInvoice', issuer: 'x', year: 2026, number: 1, documentNumber: 'T-1', status: 'issued', source: { appointmentId: visit!._id }, sourceKey: `appointment:${visit!._id}:x`,
      snapshotId: ids.receiptSnapshots as Id<'receiptSnapshots'>, buyer: { name: 'Somchai' }, language: 'en', issuedAt: at, issuedBy: 'owner@example.com', revision: 1,
    });
    Object.assign(ids, { customers: customers.somchai, appointments: visit!._id, bookings: stay!._id, properties: stay!.propertyId, stayingGuests: guest!._id });
    const row = await ctx.db.insert('customers', { name: 'Gone Example', createdBy: 'test', createdAt: 1, updatedAt: 1 });
    await ctx.db.delete(row);
    return row;
  });
  const client = (as: Pick<typeof t, 'query' | 'mutation'>): Client => ({
    async ask({ name, isQuery, args }, more) {
      const values = sample(args, { ...ids, ...more }) as Record<string, unknown>;
      try {
        if (isQuery) return JSON.stringify(await as.query(makeFunctionReference<'query'>(name), values)) ?? 'nothing';
        await as.mutation(makeFunctionReference<'mutation'>(name), values);
        return 'done';
      } catch (error) { return `refused: ${error instanceof Error ? error.message : String(error)}`; }
    },
  });
  person = async (name, access, role = 'cashier') => {
    const identity = { email: `${name.toLowerCase()}@example.com`, tokenIdentifier: `issuer|${name}`, emailVerified: true };
    await t.run(ctx => ctx.db.insert('staffGrants', {
      email: identity.email, tokenIdentifier: identity.tokenIdentifier, role, branchIds: [seeded.branchId], displayName: null, registrationPropertyIds: [ids.properties as Id<'properties'>],
      ...(access ? { customerAccess: access } : {}), createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com',
    }));
    return client(t.withIdentity(identity));
  };
  anonymous = client(t);
  stranger = client(t.withIdentity({ email: 'stranger@example.com', tokenIdentifier: 'issuer|stranger', emailVerified: true }));
  endpoints = await publicEndpoints();
}), 60_000);
beforeEach(() => pageIs(true));
afterEach(() => { vi.unstubAllEnvs(); });

const REFUSED = 'isn\'t open to you';
const test = (name: string, work: () => Promise<void>) => it(name, () => onClock(clock, work), 60_000);
const queries = () => endpoints.filter(({ isQuery }) => isQuery);
const strangers = new Map<string, string>();
/** A stranger's answer; what a query answers them never changes here, so it is asked once. */
async function strangersAnswer(endpoint: Endpoint) {
  if (!endpoint.isQuery) return await stranger.ask(endpoint);
  const key = `${process.env.CUSTOMER_VISIT_ENABLED} ${endpoint.name}`;
  if (!strangers.has(key)) strangers.set(key, await stranger.ask(endpoint));
  return strangers.get(key);
}
/** The endpoints that answer this person anything else than a stranger. */
async function opened(client: Client, among: Endpoint[]) {
  const open: string[] = [];
  for (const endpoint of among) if (await client.ask(endpoint) !== await strangersAnswer(endpoint)) open.push(endpoint.name);
  return open.sort();
}
const newPage = (name: string) => /^visits\/|^pos\/(taxDocuments|customerCompanies|customerMoney):/.test(name);

test('covers the whole app', async () => {
  expect(endpoints.length).toBeGreaterThan(800);
  const known = new Set(endpoints.map(({ name }) => name));
  expect([...Object.values(OPENS).flat(), ...OWN_ACCOUNT, ...OWNER_ONLY, ...BY_LINK].filter(name => !known.has(name))).toEqual([]);
  // Every function of the customer page and its papers has its line, so a new one can't be left out.
  const listed = new Set([...Object.values(OPENS).flat(), ...OWNER_ONLY, ...BY_LINK, ...Object.keys(NEEDS_BOTH)]);
  expect([...known].filter(name => newPage(name) && !listed.has(name))).toEqual([]);
});

test('without a list, the page being on or off changes no answer outside the page', async () => {
  for (const client of [await person('till'), await person('lead', undefined, 'manager')]) {
    for (const endpoint of queries().filter(({ name }) => !newPage(name))) {
      const on = await client.ask(endpoint);
      pageIs(false);
      const off = await client.ask(endpoint);
      pageIs(true);
      if (endpoint.name === 'auth/staffAccess:myAccess') expect({ ...JSON.parse(on) as object, customerSwitches: undefined, customerPermissions: undefined }).toEqual(JSON.parse(off));
      // The setup list says which switches are on, which is its whole point.
      else if (endpoint.name === 'settings/settings:setupChecklist' && on.startsWith('{')) expect({ ...JSON.parse(on) as object, switchedOn: undefined }).toEqual({ ...JSON.parse(off) as object, switchedOn: undefined });
      else expect(on, endpoint.name).toBe(off);
    }
  }
});

test('off, on and off again: a list keeps closing what it closed, and opens nothing while the page is off', async () => {
  const today = new Set(await opened(await person('today-till'), queries()));
  for (const [name, access] of [['desk', without('openAll')], ['team', without('money', 'refund')], ['nothing', []]] as const) {
    const client = await person(`switch-${name}`, [...access]);
    const on = await opened(client, queries());
    pageIs(false);
    const off = await opened(client, queries());
    pageIs(true);
    expect(await opened(client, queries()), name).toEqual(on);
    expect(off.filter(open => !today.has(open)), name).toEqual([]);
    expect(off.filter(open => !on.includes(open)), name).toEqual([]);
    if (name !== 'desk') expect(off, name).toEqual(OWN_ACCOUNT.filter(own => own !== 'auth/staffAccess:claimInvite' && own !== 'settings/howTo:used'));
  }
});

/** Till actions that stop at another rule before the customer: their own tests cover who the customer may be. The last is given a phone number, and answers nothing about a customer. */
const OTHER_RULE_FIRST = [
  'pos/checkoutCredit:addCreditTopUp', 'pos/commands/attach:attach', 'pos/commands/openOrderForLink:openOrderForLink', 'pos/memberships:addMembershipSale', 'pos/memberships:orderMembership', 'pos/retail:add', 'pos/packages:addToOrder', 'pos/vouchers:addToOrder', 'messaging/smsPilot:recordSmsConsent', 'services/waiting:keepOnList',
];
/** Asked by a booking form that is already open, so it answers an empty contact instead of refusing. */
const EMPTY_CONTACT = 'services/guests:guestContact';
/** What is asked by a booking already on screen, and says "nobody" instead of refusing. */
const NOBODY: Record<string, unknown> = { [EMPTY_CONTACT]: { phone: '', email: '' }, 'services/guests:savedGuest': null };
/** Company-wide customer work, which stays outside every list. */
const OUTSIDE_LISTS = 'Your access doesn\'t include this part of a customer.';
test('without openAll, someone who isn\'t here today is closed in every endpoint, and answers like nobody at all', async () => {
  vi.stubEnv('GUEST_INVITES_ENABLED', 'true');
  const given = endpoints.filter(({ args }) => 'customerId' in (args.value as object)), names = new Set(given.map(({ name }) => name));
  const closed: string[] = [], others: string[] = [];
  for (const role of ['cashier', 'manager'] as const) {
    const desk = await person(`today-${role}`, without('openAll'), role);
    for (const endpoint of given.filter(({ name }) => !name.startsWith('visits/'))) {
      const about = (customerId: string) => ({ given: 'customerId', customers: customerId });
      const away = await desk.ask(endpoint, about(customers.priya));
      if (away === await stranger.ask(endpoint, about(customers.priya)) || away.includes(OUTSIDE_LISTS)) continue;
      if (endpoint.name in NOBODY) {
        expect(JSON.parse(away), endpoint.name).toEqual(NOBODY[endpoint.name]);
        expect(await desk.ask(endpoint, about(gone))).toBe(away);
        continue;
      }
      if (!away.includes(REFUSED)) { others.push(endpoint.name); continue; }
      closed.push(endpoint.name);
      expect(await desk.ask(endpoint, about(gone)), endpoint.name).toBe(away);
      expect(await desk.ask(endpoint, about(customers.somchai)), endpoint.name).not.toContain(REFUSED);
    }
  }
  expect([...new Set(others)].sort()).toEqual([...OTHER_RULE_FIRST].sort());
  // Every one of the lists above that is given a customer, and what Checkout and the branch's desk do with one.
  expect([...new Set(closed)].sort()).toEqual([...new Set([
    ...Object.values(OPENS).flat().filter(name => names.has(name) && !name.startsWith('visits/')), 'marketing/invites:forCustomer', 'pos/customers:setCustomerArchived', 'services/commands/setAppointmentAttendee:setAppointmentAttendee',
    'pos/customers:customerQuickView', 'pos/customers:payerPreview', 'pos/commands/addItem:addItem', 'pos/commands/createOrder:createOrder', 'pos/commands/linkCustomer:linkCustomer', 'pos/commands/linkTripStay:linkTripStay',
    'pos/commands/openStayCheckout:openStayCheckout', 'services/commands/createAppointment:createAppointment', 'bookings/commands/createBooking:createBooking',
  ])].sort());
});

test('no list, search or picker names someone who isn\'t here today without openAll, or shows money without money', async () => {
  const away = /Priya|Lin Zhao|Tom Becker|Suda/, money = /"(amount|total|spend|due|balance|paid|credit|net|price)\w*":-?[1-9]/i;
  const desk = await person('names-desk', without('openAll')), team = await person('names-team', without('money', 'refund'));
  const names: string[] = [], amounts: string[] = [];
  for (const search of ['priya', 'tom', '+66 81 000 6043', '3190', 'priya@example.com', '']) for (const endpoint of queries()) {
    const fields = Object.keys(endpoint.args.value as object);
    if (search && !fields.some(field => /query|search|^phone$|^email$/i.test(field))) continue;
    if (away.test(await desk.ask(endpoint, { search }))) names.push(endpoint.name);
    const answer = await team.ask(endpoint, { search });
    // Prices on the public website are everyone's.
    if (money.test(answer) && answer !== await strangersAnswer(endpoint)) amounts.push(endpoint.name);
  }
  // The till lists the branch's open bills by the guest's name, so they can be paid.
  expect([...new Set(names)]).toEqual(['pos/orders:listOpenOrders']);
  expect(amounts).toEqual([]);
});

// Last: these also run every change.
test('each switch alone opens exactly the endpoints of its list', async () => {
  // `refund` counts only together with `money`, so its list holds both; alone it is an empty list.
  const people = [...await Promise.all(EVERY.map(async key => [key, await person(`only-${key}`, key === 'refund' ? ['money', key] : [key])] as const)),
    ...await Promise.all((['nothing', 'refund alone'] as const).map(async name => [name, await person(name.replace(' ', '-'), name === 'nothing' ? [] : ['refund'])] as const))];
  const till = await person('only-till');
  const measured: Record<string, string[]> = {}, tillOnly: string[] = [];
  for (const endpoint of endpoints) {
    const refusal = await strangersAnswer(endpoint);
    // Open to the public: guests, visitors and displays.
    if (!endpoint.isQuery && refusal === 'done' && await anonymous.ask(endpoint) === 'done') continue;
    const open: string[] = [];
    for (const [key, client] of people) if (await client.ask(endpoint) !== refusal) open.push(key);
    if (open.join() === 'money,refund' && !OPENS.money.includes(endpoint.name)) {
      tillOnly.push(endpoint.name);
      expect(await till.ask(endpoint), `${endpoint.name}: a cashier has this too`).not.toBe(refusal);
    } else if (open.length) measured[endpoint.name] = open;
  }
  const expected: Record<string, string[]> = Object.fromEntries(OWN_ACCOUNT.map(name => [name, [...EVERY, 'nothing', 'refund alone']]));
  for (const key of EVERY) for (const name of OPENS[key]) (expected[name] ??= []).push(...key === 'money' ? ['money', 'refund'] : [key]);
  for (const name of OPENS.any) expected[name] = EVERY;
  expect(measured).toEqual(expected);
  for (const [name, keys] of Object.entries(NEEDS_BOTH)) {
    const endpoint = endpoints.find(one => one.name === name)!;
    expect(await (await person('both', [...keys])).ask(endpoint), name).not.toBe(await strangersAnswer(endpoint));
  }
  expect(tillOnly).toEqual(expect.arrayContaining(['pos/orders:listOpenOrders', 'pos/catalog:stableCatalog', 'pos/customers:browseCustomers', 'pos/customers:customerQuickView']));
});

test('a manager keeps running the branch; a list closes only what its switches stand for', async () => {
  const [lead, listed] = [await person('lead-today', undefined, 'manager'), await person('lead-listed', [], 'manager')];
  const closed: string[] = [], added: string[] = [];
  for (const endpoint of endpoints) {
    const refusal = await strangersAnswer(endpoint);
    if (!endpoint.isQuery && refusal === 'done') continue;
    const [before, after] = [await lead.ask(endpoint) !== refusal, await listed.ask(endpoint) !== refusal];
    if (before && !after) closed.push(endpoint.name);
    if (!before && after) added.push(endpoint.name);
  }
  // Leads, like chats, are about anybody: they take `openAll`.
  expect(closed.sort()).toEqual([
    'messaging/leads:list', 'messaging/leads:exportRows', 'messaging/leads:remove', ...OPENS.ids, ...OPENS.book.filter(name => !newPage(name) && name !== 'pos/customers:createCustomer'), 'pos/customerValue:listCustomerValues', 'pos/customerValue:notBackCounts',
    'bookings/commands/createBooking:createBooking', 'bookings/commands/updateBooking:recordStayStatus', 'bookings/commands/updateBooking:stillComing', 'bookings/commands/updateBooking:undoStayStatus', 'services/commands/createAppointment:createAppointment', 'services/commands/bookTogether:bookTogether', 'services/guests:guestsToBook', EMPTY_CONTACT, 'services/guests:savedGuest', 'services/guests:waitingGuest', 'services/commands/setAskedFor:setAskedFor',
    // Agreed in a chat: `openAll` for the chat and `book` for the massage.
    'services/chatTimes:guest', 'services/chatTimes:offer',
    // Who waits for a place: a booking to be.
    ...['fitsNow', 'keepOnList', 'takeOffList', 'waitingList'].map(name => `services/waiting:${name}`),
    'services/commands/setAppointmentAttendee:setAppointmentAttendee',
    // Stays from other sites' calendars: `book`, like a stay of our own.
    ...['allowOverlap', 'guestStays', 'openRemoved', 'openStays', 'seen', 'setName'].map(name => `bookings/calendar/siteStays:${name}`),
    ...['addGuest', 'answer', 'undoGuest'].map(name => `bookings/calendar/siteGuests:${name}`),
    // What a guest answered: `care` or `treat`.
    'services/intake:saveBeforeServiceAnswers',
    // Booking details: a guest's WhatsApp yes and saved message language.
    'bookings/commands/setWhatsappUpdates:setWhatsappUpdates', 'services/commands/setAppointmentWhatsapp:setAppointmentWhatsapp', 'pos/guestProfileOptions:savedMessageLanguage',
  ].sort());
  expect(added.filter(name => !newPage(name))).toEqual([]);
});
