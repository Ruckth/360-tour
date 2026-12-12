import { v } from 'convex/values';
import { internalMutation, staffQuery } from '../auth/model';
import { catalogItems, catalogRanking, refreshCatalogRanking } from './private/orderModel';

export const stableCatalog = staffQuery({
  capability: 'checkout',
	args: {},
	handler: async (ctx) => {
		return catalogItems(ctx);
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
