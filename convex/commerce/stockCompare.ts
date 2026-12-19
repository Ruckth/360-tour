import { paginationOptsValidator } from 'convex/server';
import { v } from 'convex/values';
import { staffQuery } from '../auth/model';
import { compareBalances, compareBranches } from './private/stockCompareReads';
import { stockSearchTerm } from './private/stockCatalog';
import { stockError } from './private/stockLedger';
import { stockPage } from './private/stockOperations';

/**
 * Stock › Balances › All branches (C1): on-hand and incoming units per item across the branches the viewer holds a stock role
 * at. Each branch is authorized by the same stock access check as the single-branch list; a branch that check refuses is never
 * read, so it can't show up as a name, a count or a total. There are no money values here.
 */

/** The branches the viewer compares. The tab shows only when this lists two or more. */
export const branches = staffQuery({
  capability: 'checkout', scope: 'selectedBranch',
  args: {},
  handler: ctx => compareBranches(ctx, ctx.staff),
});

export const balances = staffQuery({
  capability: 'checkout', scope: 'selectedBranch',
  args: {
    paginationOpts: paginationOptsValidator, search: v.optional(v.string()),
    filter: v.optional(v.union(v.literal('all'), v.literal('low'), v.literal('out'))),
  },
  handler: async (ctx, { paginationOpts, search, filter = 'all' }) => {
    const options = stockPage(paginationOpts);
    const term = stockSearchTerm(search);
    if (term && filter !== 'all') stockError('STOCK_FILTER_CONFLICT', 'Choose item search, Low stock or Out of stock.');
    return compareBalances(ctx, ctx.staff, options, term, filter);
  },
});
