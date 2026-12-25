import rateLimiter from '@convex-dev/rate-limiter/test';
import { insertRow } from '../../tests/support/schema-rows';
import { api, internal } from '../_generated/api';
import type { Id, TableNames } from '../_generated/dataModel';
import schema from '../schema';
import { visitWorld } from './customerVisit.test-support';

/** One invented person and an owner who looks, decides and erases (visits/erasure). */
export type Person = { name: string; phone?: string; email?: string };
export const OONA = { name: 'Oona Brandvik', phone: '+66 81 234 9911', email: 'oona@brandvik.example' };
export const digitsOf = (phone: string) => phone.replace(/\D/g, '');

export const profileOf = ({ name, phone, email }: Person) => ({
  name, ...(phone ? { phone, phoneDigits: digitsOf(phone), phoneLast4: phone.slice(-4) } : {}), ...(email ? { email, emailNormalized: email } : {}), createdBy: 'test', createdAt: 1, updatedAt: 1,
});
/** The contact a stay or visit carries. */
export const guestOf = ({ name, phone = '', email }: Person) => ({
  guestName: name, guestPhone: phone, guestPhoneDigits: digitsOf(phone), ...(email ? { guestEmail: email, guestEmailNormalized: email } : {}),
});
export const PAST_STAY = { checkIn: '2026-10-01', checkOut: '2026-10-03', status: 'confirmed', stayStatus: 'checked_out' };

type AnyRow = { table: TableNames; id: string; text: string };

export async function erasureWorld(modules: Record<string, () => Promise<unknown>>, her: Person = OONA, limits?: Parameters<typeof visitWorld>[1]) {
  const at = await visitWorld(modules, limits);
  rateLimiter.register(at.t);
  const insert = <T extends TableNames>(table: T, set: Record<string, unknown> = {}) => at.t.run(ctx => insertRow(ctx, table, set));
  const get = <T extends TableNames>(id: Id<T>) => at.t.run(ctx => ctx.db.get(id));
  const customer = (person: Person, more: Record<string, unknown> = {}) => at.t.run(ctx => ctx.db.insert('customers', { ...profileOf(person), ...more }));
  const customerId = await customer(her);
  const job = () => at.t.run(async ctx => (await ctx.db.query('careErasureJobs').order('desc').first())!);
  const stepOnce = async () => {
    const row = await job();
    if (row.status !== 'running') return false;
    await at.t.mutation(internal.visits.erasureJob.step, { jobId: row._id, run: row.run });
    return true;
  };
  const finish = async () => {
    for (let step = 0; step < 5000; step++) if (!await stepOnce()) return;
    throw new Error('The job never finished.');
  };
  const look = async () => { await at.owner.mutation(api.visits.erasure.look, { customerId }); await finish(); };
  const start = (key = 'erase-1234', confirmName = her.name) => at.owner.mutation(api.visits.erasure.erase, { customerId, confirmName, operationKey: key });
  const lines = async () => {
    const found = [];
    for (let cursor: string | null = null; ;) {
      const page: Awaited<ReturnType<typeof read>> = await read(cursor);
      found.push(...page.page);
      if (page.isDone) return found;
      cursor = page.continueCursor;
    }
  };
  const read = (cursor: string | null) => at.owner.query(api.visits.erasure.lines, { customerId, paginationOpts: { numItems: 50, cursor } });
  /** The list by the row each line is about: why it is there. */
  const listed = async () => {
    const row = await job();
    const kept = await at.t.run(async ctx => row ? await ctx.db.query('careErasureFinds').withIndex('by_jobId_and_rowId', q => q.eq('jobId', row._id)).collect() : []);
    return Object.fromEntries(kept.filter(line => line.state !== 'done').map(line => [line.rowId, line.reason]));
  };
  const tick = async (...rows: string[]) => {
    const row = await job();
    const ids = await at.t.run(async ctx => (await ctx.db.query('careErasureFinds').withIndex('by_jobId_and_rowId', q => q.eq('jobId', row._id)).collect()).filter(line => rows.includes(line.rowId)).map(line => line._id));
    if (ids.length !== rows.length) throw new Error('A row to tick is not on the list.');
    await at.owner.mutation(api.visits.erasure.tick, { customerId, lines: ids, ticked: true });
  };
  /** Looks, ticks what is named and erases to the end. */
  const erase = async (...ticked: string[]) => {
    await look();
    if (ticked.length) await tick(...ticked);
    await start();
    await finish();
    if ((await job()).status !== 'completed') throw new Error(`The erasing stopped at ${(await job()).error}.`);
  };
  const status = () => at.owner.query(api.visits.erasure.status, { customerId });
  /** Every row of every table as text, the job and its list apart. */
  const all = () => at.t.run(async ctx => {
    const rows: AnyRow[] = [];
    for (const table of Object.keys(schema.tables) as TableNames[]) {
      if (table === 'careErasureJobs') continue;
      for (const row of await ctx.db.query(table).collect()) rows.push({ table, id: row._id, text: JSON.stringify(row, (_key, value: unknown) => typeof value === 'bigint' ? String(value) : value) });
    }
    return rows;
  });
  const texts = async (ids: string[]) => { const rows = new Map((await all()).map(row => [row.id, row.text])); return ids.map(id => rows.get(id) ?? null); };
  return { ...at, customerId, insert, get, customer, job, stepOnce, finish, look, start, lines, listed, tick, erase, status, all, texts };
}
