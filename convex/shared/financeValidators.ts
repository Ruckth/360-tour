import { v } from 'convex/values';

/**
 * Validators shared by the schema and the booking/order correction functions, so a stored
 * financial record and the argument that created it can't drift apart.
 */


export const MANUAL_PAYMENT_METHODS = ['cash', 'promptpay', 'card', 'transfer', 'other'] as const;
export const manualPaymentMethod = v.union(
	v.literal('cash'), v.literal('promptpay'), v.literal('card'), v.literal('transfer'), v.literal('other')
);
export const storedPaymentMethod = v.union(
	v.literal('cash'), v.literal('promptpay'), v.literal('card'), v.literal('transfer'), v.literal('other'),
	v.literal('unrecorded'), v.literal('stripe'), v.literal('provider'), v.literal('order')
);


export const REFUND_METHODS = ['cash', 'promptpay', 'card', 'transfer', 'stripe', 'other'] as const;
export const refundMethod = v.union(
	v.literal('cash'), v.literal('promptpay'), v.literal('card'), v.literal('transfer'), v.literal('stripe'), v.literal('other')
);
export const storedRefundMethod = v.union(
	v.literal('cash'), v.literal('promptpay'), v.literal('card'), v.literal('transfer'), v.literal('stripe'), v.literal('other'),
	v.literal('unrecorded')
);

/** Where a stay payment came from: entered on the booking, settled on an order, or confirmed by the online provider. */
export const stayPaymentOrigin = v.union(v.literal('manual'), v.literal('pos'), v.literal('online'));

/**
 * W1a-2: how a guest paid through a gateway's own page (normalized across providers). Older Stripe
 * stay payments have none; every Stripe session before hosted PromptPay was card-only.
 */
export const GATEWAY_TENDERS = ['card', 'promptpay'] as const;
export type GatewayTender = (typeof GATEWAY_TENDERS)[number];
export const gatewayTender = v.union(v.literal('card'), v.literal('promptpay'));
/** The gateway that took a stay payment. Only Stripe exists today. */
export const paymentProvider = v.literal('stripe');

export const tenderMethod = v.union(v.literal('cash'), v.literal('promptpay'), v.literal('card'), v.literal('transfer'));
export const correctedTender = v.object({ method: tenderMethod, amount: v.number(), received: v.optional(v.number()) });
export const receiptCustomer = v.object({ name: v.string(), phone: v.optional(v.string()), email: v.optional(v.string()) });

/** A custom stay price: what the stay is charged instead of the villa rate, and why. */
export const bookingPriceOverride = v.object({
	total: v.number(),
	/** The villa-rate total it replaced, for the history and the booking sheet. */
	quotedTotal: v.number(),
	reason: v.string(),
	by: v.string(),
	at: v.number()
});

/**
 * W1b-1: where a sale started, set only by the server entry point that admitted it. Older orders
 * have none, which reports as unknown (staff till sales before this field).
 */
export const SALE_ORIGINS = ['guest_web', 'guest_trip', 'guest_villa_menu', 'guest_chat', 'staff'] as const;
export type SaleOrigin = (typeof SALE_ORIGINS)[number];
export const saleOrigin = v.union(...SALE_ORIGINS.map(origin => v.literal(origin)));

/** W1b-1: how a guest pays a bill online. Transfer is the staff-confirmed rail, not a gateway. */
export const guestPayMethod = v.union(v.literal('transfer'), v.literal('promptpay'), v.literal('card'));
export const payMode = v.union(v.literal('hosted'), v.literal('embedded'), v.literal('desk_display'));

/**
 * W1b-1: what a guest sale is for. `tripBookingId` is the guest's related stay (My trip), never a
 * charge on that stay. Later sales add their own kinds here with their tables (massage hold W3-1,
 * stay add-on W4-1).
 */
export const guestSaleSource = v.union(
	v.object({ kind: v.literal('desk_bill') }),
	v.object({ kind: v.literal('villa_menu'), tripBookingId: v.id('bookings') }),
	v.object({ kind: v.literal('gift'), offerVersion: v.number(), giftOrderKey: v.string() }),
);

/**
 * W1b-1: who took an online tender. `attemptKey` is our stable reference; a gateway capture also
 * keeps its own capture id, which the ledger accepts only once.
 */
export const tenderProvider = v.object({
	providerId: v.string(),
	attemptKey: v.string(),
	providerObjectId: v.optional(v.string()),
	providerCaptureId: v.optional(v.string()),
	transferCheckId: v.optional(v.id('guestTransferChecks')),
});
