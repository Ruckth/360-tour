import { v } from 'convex/values';
import { staffMutation, staffQuery } from '../auth/model';
import { readBudget, reserveWrites } from '../lib/readBudget';
import { isVoucherAmount, isVoucherDays, VOUCHER_SALE } from '../shared/commerce';
import { refuse } from '../shared/refuse';
import { containsVoucherCode } from '../shared/voucherCode';
import { catalogueFields, catalogueRevision, recordCatalogueEdit } from './private/adjustments';
import { readCommerceSettings } from './private/readSettings';
import { saleSwitch } from './validators';

/**
 * Voucher products (Staff bookings › Packages & vouchers): the amounts Checkout offers. Owners and managers
 * make them, also while selling is off. A change is for later sales: a sold voucher keeps its own
 * amount and days. The smallest amount shows first.
 */
const product = { templateId: v.id('voucherTemplates'), name: v.string(), amount: v.number(), days: v.number() };

export const products = staffQuery({
  capability: 'operations',
  args: {},
  returns: v.object({
    selling: saleSwitch, canTurnOn: v.boolean(), defaultDays: v.union(v.number(), v.null()),
    products: v.array(v.object({ ...product, onSale: v.boolean(), revision: v.number() })),
  }),
  handler: async ctx => {
    const [settings, rows] = await Promise.all([
      readCommerceSettings(ctx), ctx.db.query('voucherTemplates').withIndex('by_status_and_sort').take(VOUCHER_SALE.products),
    ]);
    const list = rows.map(row => ({
      templateId: row._id, name: row.name, amount: row.faceValue, days: row.validityDays, onSale: row.status === 'active', revision: row.revision,
    }));
    return {
      selling: settings.saleSwitches.vouchers, canTurnOn: ctx.staff.capabilities.settings, defaultDays: settings.voucherValidityDays,
      products: list.sort((a, b) => Number(b.onSale) - Number(a.onSale) || a.amount - b.amount),
    };
  },
});

/** What Checkout offers, and how long a custom amount lasts (null: no end). Whether it may sell comes from getAccess. */
export const forSale = staffQuery({
  capability: 'checkout',
  args: {},
  returns: v.object({ defaultDays: v.union(v.number(), v.null()), products: v.array(v.object(product)) }),
  handler: async ctx => {
    const [settings, rows] = await Promise.all([
      readCommerceSettings(ctx),
      ctx.db.query('voucherTemplates').withIndex('by_status_and_sort', q => q.eq('status', 'active')).take(VOUCHER_SALE.onSale),
    ]);
    return {
      defaultDays: settings.voucherValidityDays,
      products: rows.map(row => ({ templateId: row._id, name: row.name, amount: row.faceValue, days: row.validityDays })),
    };
  },
});

/** Makes a voucher product, or changes one (`templateId` with the revision the screen showed). */
export const saveProduct = staffMutation({
  capability: 'operations',
  args: {
    templateId: v.optional(v.id('voucherTemplates')), expectedRevision: v.optional(v.number()),
    name: v.string(), amount: v.number(), days: v.number(), onSale: v.boolean(),
  },
  returns: v.object({ templateId: v.id('voucherTemplates'), revision: v.number() }),
  handler: async (ctx, { templateId, expectedRevision, amount, days, onSale, ...args }) => {
    const name = args.name.trim();
    if (!name || name.length > VOUCHER_SALE.nameMax) refuse('VOUCHER_NAME', `Enter a name of 1–${VOUCHER_SALE.nameMax} characters.`);
    if (containsVoucherCode(name)) refuse('VOUCHER_NAME', 'Keep voucher codes out of the name.');
    if (!isVoucherAmount(amount)) refuse('VOUCHER_AMOUNT', 'Enter a whole amount from ฿100 to ฿20,000.');
    if (!isVoucherDays(days)) refuse('VOUCHER_DAYS', `Enter 1–${VOUCHER_SALE.maxDays} days.`);
    const previous = templateId ? await ctx.db.get(templateId) : null;
    if (templateId && !previous) refuse('VOUCHER_MISSING', 'This voucher is no longer in the list.');
    const revision = previous ? catalogueRevision({ targetType: 'voucherTemplate', targetId: previous._id }, previous, expectedRevision) : 0;
    const status = onSale ? 'active' as const : 'archived' as const;
    if (onSale && previous?.status !== 'active') {
      const active = await ctx.db.query('voucherTemplates').withIndex('by_status_and_sort', q => q.eq('status', 'active')).take(VOUCHER_SALE.onSale);
      if (active.length >= VOUCHER_SALE.onSale) refuse('VOUCHER_LIMIT', `At most ${VOUCHER_SALE.onSale} vouchers can be on sale. Take one off sale first.`);
    }
    if (!previous && (await ctx.db.query('voucherTemplates').take(VOUCHER_SALE.products)).length >= VOUCHER_SALE.products) {
      refuse('VOUCHER_LIMIT', `The list holds ${VOUCHER_SALE.products} vouchers. Change one you no longer sell.`);
    }
    // History shows the fields by these names.
    const shown = (row: { name: string; faceValue: number; validityDays: number; status: string }) =>
      ({ name: row.name, price: row.faceValue, validityDays: row.validityDays, onSale: row.status === 'active' });
    const fields = { name, faceValue: amount, validityDays: days, status, sort: amount };
    const change = await catalogueFields(previous ? shown(previous) : {}, shown(fields));
    if (previous && !Object.keys(change.after).length) return { templateId: previous._id, revision };
    readBudget(ctx).assert();
    reserveWrites(ctx, 1);
    const id = previous?._id ?? await ctx.db.insert('voucherTemplates', { ...fields, revision: 0 });
    await recordCatalogueEdit(ctx, ctx.staff.email, { targetType: 'voucherTemplate', targetId: id }, revision, {
      ...change,
      apply: async ({ revisionAfter }) => {
        reserveWrites(ctx, 1);
        await ctx.db.patch(id, { ...fields, revision: revisionAfter });
        return [];
      },
    });
    return { templateId: id, revision: revision + 1 };
  },
});
