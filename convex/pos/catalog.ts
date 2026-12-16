import { v } from 'convex/values';
import { internalMutation, staffQuery } from '../auth/model';
import { flags } from '../lib/env';
import { staffForLogin } from '../services/model';
import { stableCatalogResult } from './validators';
import { catalogItems, catalogRanking, refreshCatalogRanking } from './private/orderModel';

export const stableCatalog = staffQuery({
  capability: 'checkout',
	args: {},
	returns: stableCatalogResult,
	handler: async (ctx) => {
		// Staff pay: whether sold rows take a seller, and the till's own linked person (the default seller).
		const sellerEnabled = flags.staffPay();
		const viewer = sellerEnabled ? await staffForLogin(ctx, { tokenIdentifier: ctx.staff.tokenIdentifier }) : null;
		return { ...await catalogItems(ctx), sellerEnabled, viewerStaffId: viewer?._id ?? null };
	}
});

export const recentCatalogRanking = staffQuery({
  capability: 'checkout',
	args: {},
	handler: async (ctx) => {
		return catalogRanking(ctx);
	}
});

/** Run by the 'refresh catalog ranking' cron: the ranking is at most 15 minutes old. */
export const refreshRanking = internalMutation({
	args: {},
	returns: v.null(),
	handler: async (ctx) => {
		await refreshCatalogRanking(ctx);
		return null;
	}
});
