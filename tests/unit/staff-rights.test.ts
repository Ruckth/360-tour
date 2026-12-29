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
type Setup = { grant?: Grant; at?: 'here' | 'elsewhere'; marketing?: Doc<'marketingGrants'>['role']; stock?: true; therapist?: true; unclaimed?: true; removed?: true };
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
} satisfies Record<string, Setup>;
type Person = keyof typeof PEOPLE;
const NAMES = Object.keys(PEOPLE) as Person[];

const self = (name: string) => `signed-in-${name}`;
/** An answer without the name of who asks. */
const plain = (answer: unknown, name: string) => (JSON.stringify(answer) ?? '').replaceAll(self(name), 'me');

/** What each person got: `null` when it was the stranger's answer every time, else the marks it showed. */
const shown = new Map<string, Record<Person, string | null>>();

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
        if (setup.removed) await ctx.db.delete(id);
      });
      return t.withIdentity(identity);
    };
    const stranger = await sign('stranger', {});
    const people = {} as Record<Person, Client>;
    for (const name of NAMES) people[name] = await sign(name, PEOPLE[name]);
    for (const endpoint of endpoints) shown.set(endpoint.name, await measure(endpoint, people, stranger));
    async function measure(endpoint: Endpoint, clients: Record<Person, Client>, nobody: Client) {
      const row = Object.fromEntries(NAMES.map(name => [name, null])) as Record<Person, string | null>;
      for (const args of questions(endpoint, world.ids)) {
        const passerBy = await ask(nobody, endpoint, args), common = plain(passerBy, 'stranger');
        // An answer that differs each time (a new session) says nothing about who asks.
        if (plain(await ask(nobody, endpoint, args), 'stranger') !== common) continue;
        const theirs = 'value' in passerBy ? marksIn(passerBy.value).map(mark => mark[0]) : [];
        for (const name of NAMES) {
          const answer = await ask(clients[name], endpoint, args);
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
      .map(([name, row]) => `${name.padEnd(66)}${NAMES.map(who => (row[who] === null ? '-' : row[who] || 'yes').padEnd(who.length + 2)).join('').trimEnd()}`);
    await expect(`${''.padEnd(66)}${NAMES.map(who => `${who}  `).join('').trimEnd()}\n${lines.join('\n')}\n`).toMatchFileSnapshot('./staff-rights.answers.txt');
  });
  it('gives somebody whose invitation expired or whose access was removed nothing', () => {
    const own = ['auth/staffAccess:claimInvite', 'auth/staffAccess:myAccess'];
    expect([...shown].filter(([name, row]) => !own.includes(name) && (row.expired !== null || row.removed !== null)).map(([name]) => name)).toEqual([]);
  });
});
