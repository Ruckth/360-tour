import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { readBudget, ReadBudgetExceeded } from '../../lib/readBudget';

/** Profiles merged into one customer read per merge level; more marks the result partial. */
export const ALIASES = 100;

export type BudgetedReads = ReturnType<typeof budgetedReads>;

/**
 * Reads that count against the invocation's read budget (lib/readBudget). `rows` keeps at most `cap`
 * rows and calls `capped` when there were more; `next()` throws ReadBudgetExceeded once the budget is
 * spent, so the caller stops where it is and says its result is partial.
 */
export function budgetedReads(ctx: QueryCtx, capped: () => void) {
	const budget = readBudget(ctx);
	return {
		async rows<T>(read: Promise<T[]>, cap: number) {
			const rows = await read;
			budget.range();
			for (const row of rows) budget.document(row);
			if (rows.length > cap) capped();
			return rows.slice(0, cap);
		},
		async get<T>(read: Promise<T | null>) {
			const doc = await read;
			budget.range();
			if (doc) budget.document(doc);
			return doc;
		},
		next() {
			if (budget.exhausted) throw new ReadBudgetExceeded();
		},
	};
}

/**
 * Every profile merged into this customer, however long the merge chain (A→B→C: C gets B and A).
 * Visits, vouchers and package grants keep the merged profile's id, so readers follow this chain.
 * The profiles are added to `aliases` as found, so a caller whose budget stops the walk keeps them.
 */
export async function mergedProfiles(ctx: QueryCtx, customerId: Id<'customers'>, read: BudgetedReads, aliases: Doc<'customers'>[] = []) {
	const seen = new Set<Id<'customers'>>([customerId]);
	for (const id of seen) {
		read.next();
		for (const alias of await read.rows(ctx.db.query('customers').withIndex('by_mergedInto', q => q.eq('mergedInto', id)).take(ALIASES + 1), ALIASES)) {
			if (seen.has(alias._id)) continue;
			seen.add(alias._id);
			aliases.push(alias);
		}
	}
	return aliases;
}
