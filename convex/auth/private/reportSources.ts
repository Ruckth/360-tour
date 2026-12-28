import { internal } from '../../_generated/api';
import type { Doc, Id, TableNames } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { REPORT_TABLES, REPORT_TABLE_NAMES, sourcesOf, type ReportSource, type ReportTable } from '../../shared/reportSources';

/**
 * Keeps the stored report rows (`reportSales`, `commissionGaps`, `profitLines`, `customerSpaHistory`) with the records they are made from. Every
 * mutation builder in auth/model hands its handler this `db`: it notes which bills, stays, visits and customers a write
 * touched, and when the mutation succeeds each is made again once, in the same transaction. So a writer needs
 * no hook of its own and can't be forgotten.
 *
 * Built as convex-helpers' `writerWithTriggers`, which isn't used as it is because it runs once for every write and
 * reads the row before and after each; this runs once per source, and reads only when it can't know the source.
 */

/** Made again inside the mutation; with more, all of them wait for a job right after it. */
const INLINE = 3;
/** Sources and changed rows that are looked at inside the mutation; with more, the job does that too. */
const LOOKUPS = 12;
/** Below this much room left in the transaction nothing more is read here. */
const SPARE_READS = 200;
/** Loading a nested function reads too, and running out there can't be caught here. With less than this, none is called. */
const NESTED_READS = 50;
/** Names in one row of what still has to be made. */
const PER_ROW = 1000;
/** Left beside the nested mutation for the caller's own last steps, and for noting what could not be made. */
const RESERVE = { bytesRead: 1 << 20, bytesWritten: 1 << 19, documentsRead: 200, documentsWritten: 50, databaseQueries: 100 } as const;

type Fields = Record<string, unknown>;
const watchedFields = Object.fromEntries(REPORT_TABLE_NAMES.map(table => [table, new Set<string>(REPORT_TABLES[table].fields)])) as Record<ReportTable, Set<string>>;
const isWatched = (table: string): table is ReportTable => table in REPORT_TABLES;

/** What a nested mutation may use, so that its failure never takes the caller down with it (as pos/private/paperGaps `roomLeft`). */
async function roomLeft(ctx: MutationCtx, kept: number) {
  const room = await ctx.meta.getTransactionMetrics();
  const left = (what: keyof typeof RESERVE) => Math.max(0, Math.floor(room[what].remaining - RESERVE[what] * kept));
  return { bytesRead: left('bytesRead'), bytesWritten: left('bytesWritten'), documentsRead: left('documentsRead'), documentsWritten: left('documentsWritten'), databaseQueries: left('databaseQueries') };
}

export function watchReportSources(ctx: MutationCtx): { db: MutationCtx['db']; remake: () => Promise<void> } {
  const inner = ctx.db;
  const sources = new Set<ReportSource>();
  /** Stays whose villa changed, or that are gone: their bills and visits name the villa too. */
  const villas = new Set<Id<'bookings'>>();
  /** Changed rows whose own fields didn't say whose they are. */
  const rows = new Set<Id<ReportTable>>();

  function note(table: ReportTable, row: Fields) {
    const { sources: found, line } = sourcesOf(table, row);
    for (const id of found) sources.add(id);
    if (line) rows.add(line);
  }
  const isSource = (table: ReportTable) => !REPORT_TABLES[table].owners.length;
  const tableOf = (id: Id<TableNames>) => REPORT_TABLE_NAMES.find(table => inner.normalizeId(table, id) !== null);

  async function changed(table: ReportTable, id: Id<TableNames>, value: Fields, whole: boolean) {
    const fields = Object.keys(value);
    if (!whole && !fields.some(field => watchedFields[table].has(field))) return;
    if (isSource(table)) {
      sources.add(id as ReportSource);
      if (table === 'bookings' && 'propertyId' in value) {
        const before = await inner.get(id as Id<'bookings'>);
        if (before && before.propertyId !== value.propertyId) villas.add(before._id);
      }
      return;
    }
    // Its owner may change here, so the one it leaves is read first.
    if (whole || REPORT_TABLES[table].owners.some(field => field in value)) {
      const before = await inner.get(id as Id<ReportTable>);
      if (before) note(table, before);
      note(table, { ...before, ...value });
    } else rows.add(id as Id<ReportTable>);
  }
  async function removed(table: ReportTable, id: Id<TableNames>) {
    if (table === 'bookings') { villas.add(id as Id<'bookings'>); return; }
    if (isSource(table)) { sources.add(id as ReportSource); return; }
    const before = await inner.get(id as Id<ReportTable>);
    if (before) note(table, before);
  }

  // Convex takes (id, value) and (table, id, value).
  type Write = [Id<TableNames>, Fields] | [TableNames, Id<TableNames>, Fields];
  const parts = (args: Write) => args.length === 3 ? { table: args[0], id: args[1], value: args[2] } : { table: tableOf(args[0]), id: args[0], value: args[1] };
  const write = (method: 'patch' | 'replace') => async (...args: Write) => {
    const { table, id, value } = parts(args);
    if (table && isWatched(table)) await changed(table, id, value, method === 'replace');
    return (inner[method] as (...args: Write) => Promise<void>)(...args);
  };
  const db = {
    // `table(name)` would write past this; nothing uses it.
    ...inner, table: undefined,
    insert: async (table: TableNames, value: Fields) => {
      const id = await inner.insert(table, value as never);
      // A new customer has no visits yet.
      if (isWatched(table) && table !== 'customers') { if (isSource(table)) sources.add(id as ReportSource); else note(table, value); }
      return id;
    },
    patch: write('patch'),
    replace: write('replace'),
    delete: async (...args: [Id<TableNames>] | [TableNames, Id<TableNames>]) => {
      const [table, id] = args.length === 2 ? args : [tableOf(args[0]), args[0]];
      if (table && isWatched(table)) await removed(table, id);
      return (inner.delete as (...args: [Id<TableNames>] | [TableNames, Id<TableNames>]) => Promise<void>)(...args);
    },
  } as unknown as MutationCtx['db'];

  const any = async (rows: Promise<unknown>[]) => (await Promise.all(rows)).some(row => row !== null);
  /**
   * Whether rows can exist for a source. Not for a bill that was never paid, and taking an order changes one with every
   * tap; not for a visit still to come, nor for a customer who never had one, unless they are left from before.
   */
  async function counts(id: ReportSource) {
    const orderId = inner.normalizeId('orders', id), visitId = inner.normalizeId('appointments', id), customerId = inner.normalizeId('customers', id);
    if (orderId) {
      const bill: Doc<'orders'> | null = await inner.get(orderId);
      return bill?.status !== 'draft' && bill?.status !== 'discarded';
    }
    if (visitId) {
      const visit: Doc<'appointments'> | null = await inner.get(visitId);
      return visit?.status === 'completed' || (visit?.amountPaid ?? 0) > 0 || any([
        inner.query('reportSales').withIndex('by_sourceId', q => q.eq('sourceId', visitId)).first(),
        inner.query('profitLines').withIndex('by_sourceId', q => q.eq('sourceId', visitId)).first(),
        inner.query('reportGaps').withIndex('by_failed', q => q.eq('failed', visitId)).first(),
      ]);
    }
    return !customerId || any([
      inner.query('customerSpaHistory').withIndex('by_customerId', q => q.eq('customerId', customerId)).first(),
      inner.query('customerSpaHistory').withIndex('by_mergedInto', q => q.eq('mergedInto', customerId)).first(),
    ]);
  }

  async function spare(reads: number) {
    const { databaseQueries, documentsRead } = await ctx.meta.getTransactionMetrics();
    return Math.min(databaseQueries.remaining, documentsRead.remaining) > reads;
  }

  async function remake() {
    if (!sources.size && !villas.size && !rows.size) return;
    let ids = [...sources];
    if (!villas.size && sources.size <= LOOKUPS && rows.size <= LOOKUPS && await spare(SPARE_READS)) {
      // A commission rule names a line, and the line names its bill.
      while (rows.size) {
        const found = await Promise.all([...rows].map(async id => [id, await inner.get(id)] as const));
        rows.clear();
        for (const [id, row] of found) if (row) note(tableOf(id)!, row);
      }
      ids = [...sources];
      if (ids.length <= LOOKUPS) {
        const checked = await Promise.all(ids.map(counts));
        ids = ids.filter((_, index) => checked[index]);
        if (!ids.length) return;
      }
      if (ids.length <= INLINE) {
        try {
          await ctx.runMutation(internal.marketing.reportRows.remake, { sources: ids }, { transactionLimits: await roomLeft(ctx, 1) });
          return;
        } catch (error) {
          // The write itself stands. The job tries again, and names what it can't make either.
          console.error('Reports: rows not made', error instanceof Error ? error.name : 'error');
        }
      }
    }
    try {
      if (!await spare(NESTED_READS)) throw new Error('No reads left'); // invariant-only: caught just below
      const all = [...ids.map(id => ({ id })), ...[...rows].map(row => ({ row })), ...[...villas].map(villa => ({ villa }))];
      for (let from = 0; from < all.length; from += PER_ROW)
        await ctx.runMutation(internal.marketing.reportRows.putOff, { sources: all.slice(from, from + PER_ROW) }, { transactionLimits: await roomLeft(ctx, 0.1) });
    } catch (error) {
      // The nightly check compares every recent source with its rows, so it still finds these.
      console.error('Reports: rows not put off', error instanceof Error ? error.name : 'error');
    }
  }
  return { db, remake };
}
