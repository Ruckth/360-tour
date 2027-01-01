// @vitest-environment node
/// <reference types="vite/client" />
import { convexTest } from 'convex-test';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Doc, Id } from '../../convex/_generated/dataModel';
import schema from '../../convex/schema';
import { ask, canaryWorld, marksIn, publicEndpoints, questions, type Client, type Endpoint } from '../support/customer-canary';
import { onClock, type StockClock } from '../support/stock-clock';
import './convex-components';

/**
 * Who may do what, on the server: every function a browser can call, asked as each kind of person on the
 * team, with the switches as they are on live (the customer visit page off). staff-rights.answers.txt holds
 * one line per function: who gets anything else than somebody who only signed in, and what of a guest it
 * shows them (N name, C phone or email, E its last digits, W words about them, G guarded answers). A changed
 * line is a change in who may do what: change it only on purpose, by deleting the file and running this again.
 */
const modules = import.meta.glob(['../../convex/**/*.ts', '!../../convex/**/*.test.ts', '!../../convex/**/*.test-support.ts']);

type Grant = Partial<Pick<Doc<'staffGrants'>, 'role' | 'branchIds' | 'customerAccess' | 'inviteExpiresAt'>>;
type Setup = { grant?: Grant; at?: 'here' | 'elsewhere'; marketing?: Doc<'marketingGrants'>['role']; stock?: true; therapist?: true; ownWork?: true; unclaimed?: true; removed?: true };
const PEOPLE = {
  owner: { grant: { role: 'owner' } },
  manager: { grant: { role: 'manager' } },
  elsewhere: { grant: { role: 'manager' }, at: 'elsewhere' },
  cashier: { grant: { role: 'cashier' } },
  therapist: { grant: { role: 'cashier' }, therapist: true },
  marketing: { marketing: 'manager' },
  stock: { grant: { role: 'cashier' }, stock: true },
  expired: { grant: { role: 'manager', inviteExpiresAt: 1 }, unclaimed: true },
  removed: { grant: { role: 'manager' }, removed: true },
  // What an owner can switch per person in Team.
  noTill: { grant: { role: 'cashier', customerAccess: ['noTill'] }, ownWork: true },
  frontDesk: { grant: { role: 'cashier', customerAccess: ['today', 'bookings'] } },
  approver: { grant: { role: 'cashier', customerAccess: ['today', 'approve'] } },
  noBookings: { grant: { role: 'manager', customerAccess: ['today', 'noBookings'] } },
  noApprovals: { grant: { role: 'manager', customerAccess: ['today', 'noApprove'] } },
  // Their own list for the customer page, which means the same while that page is off.
  cashierAway: { grant: { role: 'cashier' }, at: 'elsewhere' },
  listManager: { grant: { role: 'manager', customerAccess: ['book', 'money', 'refund', 'openAll'] } },
  listAway: { grant: { role: 'manager', customerAccess: ['book', 'money', 'refund', 'openAll'] }, at: 'elsewhere' },
  listNoBook: { grant: { role: 'manager', customerAccess: ['money', 'refund', 'openAll'] } },
  listCashier: { grant: { role: 'cashier', customerAccess: ['book', 'money', 'openAll'] } },
  visitTeam: { grant: { role: 'cashier', customerAccess: ['care', 'book', 'openAll'] } },
} satisfies Record<string, Setup>;
type Person = keyof typeof PEOPLE;
const NAMES = Object.keys(PEOPLE) as Person[];

const self = (name: string) => `signed-in-${name.toLowerCase()}`;
/** An answer without the name of who asks. */
const plain = (answer: unknown, name: string) => (JSON.stringify(answer) ?? '').replaceAll(self(name), 'me');

/** What each person got: `null` when it was the stranger's answer every time, else the marks it showed. */
const shown = new Map<string, Record<Person, string | null>>();

/** What needs "Approve refunds and discounts" whatever is asked. */
const APPROVALS = ['bookings/commands/amendPayment:amendPayment', 'bookings/commands/cancelPayment:cancelPayment', 'bookings/commands/recordRefund:recordRefund',
  'bookings/transferChecks:correctAmount', 'bookings/payments/stripe:linkRecordedStripeRefund', 'bookings/payments/stripe:resolveCaptureReview', 'bookings/payments/stripe:resolveHostedPaymentIssue',
  'services/commands/correctAppointmentPaymentEntry:correctAppointmentPaymentEntry', 'services/commands/refundAppointment:refundAppointment',
  'services/payments/stripe:linkRecordedStripeRefund', 'services/payments/stripe:resolveCaptureReview'];
/** Of these, done at the till: also by a cashier who approves, and by a manager without Bookings. */
const AT_THE_TILL = 'bookings/transferChecks:correctAmount';
/** Who got past the refusal there, or into it for another reason. */
const approved = new Map<string, Set<Person>>(APPROVALS.map(name => [name, new Set()]));
/** What needs it for part of what it does: money back or a price of their own, asked with a screen too old to save. A guest who leaves early: deskSwitches.test.ts. */
const back = { amount: 1, currency: 'THB', method: 'cash', reason: 'Friend', idempotencyKey: 'rights-back-1' }, price = { priceOverride: { total: 1, reason: 'Friend' } };
const PARTS: [endpoint: string, part: string, more: Record<string, unknown>][] = [
  ['bookings/commands/cancelStay:cancelStay', 'money back', { refunds: [{ ...back, effectiveAt: 1 }] }],
  ['bookings/commands/cancelStay:cancelStay', 'against the policy', { policyExceptionReason: 'Friend' }],
  ['bookings/commands/editBooking:editBooking', 'money back', { refunds: [{ ...back, effectiveAt: 1 }] }],
  ['bookings/commands/editBooking:editBooking', 'own price', price],
  ['bookings/commands/createBooking:createBooking', 'own price', price],
  ['services/commands/cancelAppointment:cancelAppointment', 'money back', { refunds: [back] }],
  ['pos/commands/addStayFee:addStayFee', 'without the cashier rule', { idempotencyKey: 'rights-fee-1' }],
];
const parts: string[] = [];
const NEEDS_APPROVAL = /special prices need someone who approves|Only someone who approves refunds|approve this action|Not authorized/;
const cells = (cell: (who: Person) => string) => NAMES.map(who => cell(who).padEnd(who.length + 2)).join('').trimEnd();

beforeAll(async () => {
  const endpoints = await publicEndpoints(modules, '../../convex/'), clock: StockClock = { now: 0 };
  await onClock(clock, async () => {
    const t = convexTest(schema, modules), world = await canaryWorld(t, clock, 0);
    vi.stubGlobal('fetch', async () => { throw new Error('This test has no network.'); });
    const elsewhere = await t.run(async ctx => {
      const resort: Partial<Doc<'branches'>> & Omit<Doc<'branches'>, '_id' | '_creationTime'> = { ...(await ctx.db.get(world.ids.branches as Id<'branches'>))! };
      delete resort._id;
      delete resort._creationTime;
      return await ctx.db.insert('branches', { ...resort, key: 'elsewhere', name: 'Elsewhere', slug: 'elsewhere' });
    });
    const sign = async (name: string, setup: Setup): Promise<Client> => {
      const identity = { email: `${self(name)}@example.com`, tokenIdentifier: `issuer|${self(name)}`, emailVerified: true };
      const now = { createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com' }, bound = setup.unclaimed ? {} : { tokenIdentifier: identity.tokenIdentifier };
      const branchId = setup.at === 'elsewhere' ? elsewhere : world.ids.branches as Id<'branches'>;
      await t.run(async ctx => {
        if (setup.marketing) await ctx.db.insert('marketingGrants', { email: identity.email, ...bound, role: setup.marketing, ...now });
        if (!setup.grant) return;
        const role = setup.grant.role!;
        const id = await ctx.db.insert('staffGrants', { email: identity.email, ...bound, branchIds: role === 'owner' ? [] : [branchId], displayName: null, registrationPropertyIds: [world.ids.properties as Id<'properties'>], ...setup.grant, role, ...now });
        if (setup.stock) await ctx.db.insert('stockGrants', { branchId, staffGrantId: id, roles: { requester: true, approver: true, buyer: true, receiver: true, lead: true }, revision: 1, changedBy: 'x', changedAt: 1 });
        if (setup.therapist) {
          for (const old of await ctx.db.query('serviceStaffIdentities').collect()) await ctx.db.delete(old._id);
          await ctx.db.insert('serviceStaffIdentities', { staffId: world.ids.visitStaff as Id<'staff'>, tokenIdentifier: identity.tokenIdentifier });
        }
        if (setup.ownWork) {
          // Somebody of their own in Therapists, with the same visit as everybody else asks about.
          const copy = <T extends { _id: unknown; _creationTime: number }>({ _id, _creationTime, ...row }: T) => (void [_id, _creationTime], row);
          const staffId = await ctx.db.insert('staff', copy((await ctx.db.get(world.ids.visitStaff as Id<'staff'>))!));
          await ctx.db.insert('serviceStaffIdentities', { staffId, tokenIdentifier: identity.tokenIdentifier });
          const visit = (await ctx.db.query('appointments').collect()).find(row => row.staffId === world.ids.visitStaff && ['booked', 'arrived', 'in_service'].includes(row.status))!;
          await ctx.db.insert('appointments', { ...copy(visit), staffId, status: 'arrived' });
        }
        if (setup.removed) await ctx.db.delete(id);
      });
      return t.withIdentity(identity);
    };
    const stranger = await sign('stranger', {});
    const people = {} as Record<Person, Client>;
    for (const name of NAMES) people[name] = await sign(name, PEOPLE[name]);
    for (const endpoint of endpoints) shown.set(endpoint.name, await measure(endpoint, people, stranger));
    for (const [name, part, more] of PARTS) {
      const endpoint = endpoints.find(one => one.name === name)!, got = {} as Record<Person, string>;
      const [asked] = questions({ ...endpoint, name: '' }, world.ids);
      for (const who of NAMES) {
        const answer = await ask(people[who], endpoint, { ...asked, ...('expectedRevision' in asked ? { expectedRevision: 999 } : {}), ...more });
        got[who] = 'refused' in answer && NEEDS_APPROVAL.test(answer.refused) ? '-' : 'yes';
      }
      parts.push(`${`${name} (${part})`.padEnd(66)}${cells(who => got[who])}`);
    }
    async function measure(endpoint: Endpoint, clients: Record<Person, Client>, nobody: Client) {
      const row = Object.fromEntries(NAMES.map(name => [name, null])) as Record<Person, string | null>;
      for (const args of questions(endpoint, world.ids)) {
        const passerBy = await ask(nobody, endpoint, args), common = plain(passerBy, 'stranger');
        // An answer that differs each time (a new session) says nothing about who asks.
        if (plain(await ask(nobody, endpoint, args), 'stranger') !== common) continue;
        const theirs = 'value' in passerBy ? marksIn(passerBy.value).map(mark => mark[0]) : [];
        for (const name of NAMES) {
          const answer = await ask(clients[name], endpoint, args);
          if (!('refused' in answer) || !NEEDS_APPROVAL.test(answer.refused)) approved.get(endpoint.name)?.add(name);
          if (plain(answer, name) === common) continue;
          const marks = 'value' in answer ? marksIn(answer.value).map(mark => mark[0]).filter(mark => mark !== '$' && !theirs.includes(mark)) : [];
          row[name] = [...new Set([...row[name] ?? '', ...marks])].sort((a, b) => 'NCEWG'.indexOf(a) - 'NCEWG'.indexOf(b)).join('');
        }
      }
      return row;
    }
  });
}, 300_000);
afterAll(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe('who may do what', () => {
  it('answers each person as the list says', async () => {
    const lines = [...shown].filter(([, row]) => NAMES.some(name => row[name] !== null))
      .map(([name, row]) => `${name.padEnd(66)}${cells(who => row[who] === null ? '-' : row[who] || 'yes')}`);
    await expect(`${''.padEnd(66)}${NAMES.map(who => `${who}  `).join('').trimEnd()}\n${lines.join('\n')}\n\nParts that need "Approve refunds and discounts"\n${parts.join('\n')}\n`).toMatchFileSnapshot('./staff-rights.answers.txt');
  });
  it.each(['elsewhere', 'listAway', 'cashierAway'] as const)('shows %s, who works at another branch only, no phone, email, note or answer of the resort\'s guests, on any way in', who => {
    expect([...shown].filter(([, row]) => /[CWG]/.test(row[who] ?? '')).map(([name, row]) => `${name} ${row[who]}`)).toEqual([]);
  });
  it('opens nothing for a list without the till, and no guest\'s phone, email or note for a list without bookings', () => {
    expect([...shown].filter(([, row]) => row.visitTeam !== null).map(([name]) => name)).toEqual(['auth/staffAccess:claimInvite', 'auth/staffAccess:myAccess', 'settings/howTo:used']);
    // Chats, leads and texts come with "Open any customer".
    expect([...shown].filter(([name, row]) => !name.startsWith('messaging/') && /[CW]/.test(row.listNoBook ?? '')).map(([name, row]) => `${name} ${row.listNoBook}`)).toEqual([]);
  });
  // marketing/access:current is their own sign-in; howTo:used counts an opened guide.
  it('opens nothing for "No till" but their own work, by first name', () => {
    const own = [...shown].filter(([, row]) => row.noTill !== null).map(([name, row]) => `${name} ${row.noTill}`.trim());
    expect(own).toEqual(['auth/staffAccess:claimInvite', 'auth/staffAccess:myAccess', 'marketing/access:current', 'services/intake:listAssignedFulfillment', 'settings/howTo:used']);
  });
  it('gives money back or closes a payment question only for people who approve', () => {
    for (const [name, people] of approved) expect([name, [...people].filter(who => who !== 'elsewhere' && !who.startsWith('list'))]).toEqual([name, name === AT_THE_TILL ? ['owner', 'manager', 'approver', 'noBookings'] : ['owner', 'manager', 'noBookings'].filter(who => who !== 'noBookings' || name.startsWith('services/'))]);
  });
  it('gives somebody whose invitation expired or whose access was removed nothing', () => {
    const own = ['auth/staffAccess:claimInvite', 'auth/staffAccess:myAccess'];
    expect([...shown].filter(([name, row]) => !own.includes(name) && (row.expired !== null || row.removed !== null)).map(([name]) => name)).toEqual([]);
  });
});
