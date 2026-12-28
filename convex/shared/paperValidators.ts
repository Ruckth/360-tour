import { v } from 'convex/values';
import { vatProfile } from './commerce/validators';

/** What stands on a receipt, tax invoice, invoice or credit note. All money is integer satang. */

/** The company on the paper, copied from branches.issuer. */
export const paperSeller = v.object({ legalName: v.string(), taxId: v.string(), branchCode: v.string(), address: v.string() });
export const paperBuyer = v.object({
	name: v.string(), taxId: v.optional(v.string()), branchCode: v.optional(v.string()), address: v.optional(v.string()),
	phone: v.optional(v.string()), email: v.optional(v.string()),
});
export const paperLine = v.object({
	/** Which bill line, visit or stay this is, so refunds are shared out over the same lines. Never printed. */
	key: v.optional(v.string()),
	/** The money is only a part of the price. */
	part: v.optional(v.union(v.literal('deposit'), v.literal('balance'))),
	name: v.string(),
	/** The Thai words for it, for papers in Thai. */
	nameTh: v.optional(v.string()),
	detail: v.optional(v.string()), qty: v.number(), unitPrice: v.number(),
	/** What the line costs after its discounts, VAT included. */
	amount: v.number(),
	/** The part of `amount` paid with this paper; not set = all of it (a deposit has its own paper). */
	covered: v.optional(v.number()),
	/** Money that had come for this line before this paper. What is then left of `amount` is still to pay. */
	before: v.optional(v.number()),
	vatProfile,
	/** The part of `amount` this paper covers that VAT is worked out from (included in it). */
	vatBase: v.number(),
	/** Money paid earlier inside a package for this visit, VAT included, whose VAT counts now. No part of what is paid here. */
	prepaid: v.optional(v.number()),
	/** A package sold with sessions whose VAT counts with each visit. */
	vatLater: v.optional(v.literal(true)),
});
/** `total` = vatBase + exempt, both with VAT included; `vat` is the VAT inside vatBase. */
export const paperTotals = v.object({ total: v.number(), vatBase: v.number(), exempt: v.number(), vat: v.number() });
/** `received`: cash handed over; the change is what is over `amount`. */
export const paperTender = v.object({ method: v.string(), amount: v.number(), received: v.optional(v.number()) });
export const paperLanguage = v.union(v.literal('th'), v.literal('en'), v.literal('both'));
export const paperSize = v.union(v.literal('a4'), v.literal('80'), v.literal('58'));
