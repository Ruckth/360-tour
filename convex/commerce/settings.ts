import { partial } from 'convex-helpers/validators';
import { ConvexError, v } from 'convex/values';
import { staffMutation, staffQuery } from '../auth/model';
import { listBranchesForAccess } from '../branches/model';
import { findDevicePaymentTill, validPaymentDeviceKey } from '../pos/model';
import { readCommerceSettings, settingsDocument, termsOf } from './private/readSettings';
import { assertSaleSwitchRaise, type SaleKind } from './private/saleSwitchRaise';
import { editCommerceSettings, settingsEditArgs, settingsEditResult } from './private/settings';
import { commerceTerms, resolveCommerceSettings, saleSwitches } from './validators';

/**
 * Settings › Checkout rules (D20). Owners and managers read it; only the owner (settings) changes
 * the rules and switches, which updateRules enforces. `settingsId` opens the page's History; null
 * until the first change creates the row.
 */
export const getRules = staffQuery({
  capability: 'operations',
  args: {},
  returns: v.object({
    revision: v.number(), terms: commerceTerms, switches: saleSwitches,
    canEdit: v.boolean(), settingsId: v.union(v.id('commerceSettings'), v.null()),
  }),
  handler: async ctx => {
    const row = await settingsDocument(ctx);
    const settings = resolveCommerceSettings(row);
    return {
      revision: settings.revision, terms: termsOf(settings), switches: settings.saleSwitches,
      canEdit: ctx.staff.capabilities.settings, settingsId: row?._id ?? null,
    };
  },
});

/**
 * What Checkout needs before it shows anything: what this staff member may sell and at which branches,
 * and whether this device is a till yet (it becomes one with commerce/tills acknowledge).
 */
export const getAccess = staffQuery({
  capability: 'checkout',
  args: {
    deviceKey: v.optional(v.string()),
    /** Sent by pages opened before the payments switch went, and not read: refusing them would break a till mid-sale. */
    tillId: v.optional(v.id('tills')), loadedRevision: v.optional(v.number()),
  },
  returns: v.object({
    settingsRevision: v.number(), switches: saleSwitches,
    canSell: v.object({ products: v.boolean(), vouchers: v.boolean(), sessionPackages: v.boolean(), mixedPackages: v.boolean(), credit: v.boolean(), memberships: v.boolean() }),
    branches: v.array(v.object({ branchId: v.id('branches'), name: v.string() })),
    /** This device's till; null until it acknowledges (commerce/tills). A retired one can't take payment. */
    till: v.union(v.object({ tillId: v.id('tills'), retired: v.boolean() }), v.null()),
  }),
  handler: async (ctx, { deviceKey }) => {
    const [settings, branches, till] = await Promise.all([
      readCommerceSettings(ctx), listBranchesForAccess(ctx, ctx.staff),
      validPaymentDeviceKey(deviceKey) ? findDevicePaymentTill(ctx, deviceKey) : undefined,
    ]);
    const allowed = (kind: SaleKind) => {
      const sale = settings.saleSwitches[kind] ?? 'off';
      return sale === 'everyone' || (sale === 'managers' && ctx.staff.capabilities.approve);
    };
    return {
      settingsRevision: settings.revision,
      switches: settings.saleSwitches,
      canSell: {
        products: allowed('products'), vouchers: allowed('vouchers'),
        sessionPackages: allowed('sessionPackages'), mixedPackages: allowed('mixedPackages'), credit: allowed('credit'), memberships: allowed('memberships'),
      },
      branches: branches.filter(branch => branch.state === 'active').map(branch => ({ branchId: branch._id, name: branch.name })),
      till: till ? { tillId: till._id, retired: till.key !== 'payment' } : null,
    };
  },
});

export const updateRules = staffMutation({
  capability: 'settings',
  args: { ...settingsEditArgs, terms: v.optional(partial(commerceTerms)), switches: v.optional(partial(saleSwitches)) },
  returns: settingsEditResult,
  handler: async (ctx, { terms, switches, ...edit }) => editCommerceSettings(ctx, ctx.staff, {
    ...edit, kind: 'updateSettings', input: { ...(terms && { terms }), ...(switches && { switches }) },
  }, async current => {
    if (terms) {
      const refundPeriods = [terms.unusedFullRefundDays, terms.refundDueDays?.cashOrTransfer, terms.refundDueDays?.card];
      const validityPeriods = [terms.packageValidityDays, terms.voucherValidityDays, terms.pointsExpiryMonths];
      // null: no unused-refund window, or unlimited voucher validity (only those two terms allow it).
      const invalid = (periods: (number | null | undefined)[], minimum: number) =>
        periods.some(period => period !== undefined && period !== null && (!Number.isSafeInteger(period) || period < minimum));
      if (invalid(refundPeriods, 0) || invalid(validityPeriods, 1)) {
        throw new ConvexError({ code: 'INVALID_CHECKOUT_TERMS', message: 'Use whole numbers and set each validity period to at least one.' });
      }
    }
    const nextSwitches = { ...current.saleSwitches, ...switches };
    await assertSaleSwitchRaise(ctx, current, nextSwitches);
    return { ...terms, ...(switches && { saleSwitches: nextSwitches }) };
  }),
});
