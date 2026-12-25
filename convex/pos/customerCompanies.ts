import { v } from 'convex/values';
import { customerMutation, customerQuery } from '../auth/model';
import type { Doc } from '../_generated/dataModel';
import { cleanBuyer } from '../shared/papers';
import { refuse } from '../shared/refuse';
import { requireCustomerSubject } from '../visits/model';
import { onceFor } from './private/paperRequests';

/** Companies a customer has papers made out to. Papers keep their own copy, so editing one changes nothing given out. */

/** Kept on one customer's list; far above what one person needs. */
const COMPANIES_MAX = 20;
const company = { name: v.string(), taxId: v.string(), branchCode: v.string(), address: v.string(), email: v.optional(v.string()) };
const used = (row: Doc<'customerCompanies'>) => row.lastUsedAt ?? row.updatedAt;

const listResult = v.array(v.object({ id: v.id('customerCompanies'), ...company, lastUsedAt: v.union(v.null(), v.number()), revision: v.number() }));
/** The last used one first. */
export const list = customerQuery({
  permission: 'money', feature: 'tax',
  args: { customerId: v.id('customers') },
  returns: listResult,
  handler: async (ctx, args) => {
    const { customerIds } = await requireCustomerSubject(ctx, 'money', args.customerId);
    const rows = (await Promise.all(customerIds.map(id => ctx.db.query('customerCompanies').withIndex('by_customerId_and_archivedAt', q => q.eq('customerId', id).eq('archivedAt', undefined)).take(COMPANIES_MAX)))).flat();
    return rows.sort((a, b) => used(b) - used(a)).map(({ _id, name, taxId, branchCode, address, email, lastUsedAt, revision }) =>
      ({ id: _id, name, taxId, branchCode, address, ...(email ? { email } : {}), lastUsedAt: lastUsedAt ?? null, revision }));
  },
});

const saveResult = v.object({ companyId: v.id('customerCompanies'), revision: v.number() });
/** `companyId` null adds one. `archived` takes it off the list; papers keep their copy. */
export const save = customerMutation({
  permission: 'money', feature: 'tax',
  args: {
    customerId: v.id('customers'), companyId: v.union(v.null(), v.id('customerCompanies')), expectedRevision: v.number(),
    company: v.object(company), archived: v.boolean(), operationKey: v.string(),
  },
  returns: saveResult,
  handler: async (ctx, args) => {
    const { actor, customer, customerIds } = await requireCustomerSubject(ctx, 'money', args.customerId);
    const row = args.companyId ? await ctx.db.get(args.companyId) : null;
    if (args.companyId && (!row || !customerIds.includes(row.customerId))) refuse('company_gone', 'This company is no longer on the list.');
    return onceFor(ctx, { by: actor.email, action: 'company', args }, async () => {
      if ((row?.revision ?? 0) !== args.expectedRevision) refuse('changed', 'Someone else changed this company. Look at it again.');
      const now = Date.now(), stamp = { revision: args.expectedRevision + 1, updatedAt: now, updatedBy: actor.email };
      if (row && args.archived) {
        await ctx.db.patch(row._id, { ...stamp, archivedAt: now });
        return { companyId: row._id, revision: stamp.revision };
      }
      const clean = cleanBuyer(args.company, true);
      if ('problem' in clean) refuse('buyer', clean.problem);
      const { name, taxId, branchCode, address, email } = clean.buyer;
      const fields = { name, taxId: taxId!, branchCode: branchCode!, address: address!, email };
      if (row) {
        await ctx.db.patch(row._id, { ...fields, ...stamp, archivedAt: undefined });
        return { companyId: row._id, revision: stamp.revision };
      }
      if ((await ctx.db.query('customerCompanies').withIndex('by_customerId_and_archivedAt', q => q.eq('customerId', customer._id).eq('archivedAt', undefined)).take(COMPANIES_MAX)).length >= COMPANIES_MAX) {
        refuse('too_many', `Keep at most ${COMPANIES_MAX} companies. Remove one first.`);
      }
      return { companyId: await ctx.db.insert('customerCompanies', { customerId: customer._id, ...fields, ...stamp }), revision: stamp.revision };
    });
  },
});
