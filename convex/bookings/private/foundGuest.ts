import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import type { StaffAccess } from '../../auth/model';
import { reachReader, readPreferences, requireReach } from '../../pos/model';
import type { MessageLanguage } from '../../shared/guestProfileOptions';
import { linkState, staffLinkGuest } from './guestLinks';

/** A guest who was found at the desk instead of typed: by their profile, or by their stay here now. */
type Found = { customerId?: Id<'customers'>; sameGuestAs?: Id<'bookings'> };
type Typed = { guestName: string; guestPhone: string; guestEmail?: string; guestLocale?: MessageLanguage };
type StaffCtx = MutationCtx & { operationsAccess: StaffAccess };

/**
 * Their own phone, email and language, from the stay in their name, else from their profile: the desk sees only its last
 * digits. What was typed stays, and only what this person may read is copied: they can open the new stay later.
 */
export async function withFoundContact(ctx: StaffCtx, typed: Typed, { customerId, sameGuestAs }: Found): Promise<Typed> {
	const staff = ctx.operationsAccess, reach = reachReader(ctx, staff);
	// A profile this person may not open answers like none.
	if (customerId) await requireReach(ctx, staff, customerId);
	if (typed.guestPhone.trim() || typed.guestEmail?.trim()) return typed;
	const stay = sameGuestAs ? await ctx.db.get(sameGuestAs) : null;
	const customer = customerId && await reach.billContact(customerId) ? await ctx.db.get(customerId) : null;
	const guestLocale = typed.guestLocale ?? (customer ? (await readPreferences(ctx, customer._id)).preferences.messageLanguage : undefined) ?? undefined;
	if (stay && stay.guestName.trim() === typed.guestName.trim() && await reach.guestContact(stay)) return { ...typed, guestPhone: stay.guestPhone, guestEmail: stay.guestEmail, guestLocale: guestLocale ?? stay.guestLocale };
	return customer ? { ...typed, guestPhone: customer.phone ?? '', guestEmail: customer.email, guestLocale } : { ...typed, guestLocale };
}

/** Whoever was chosen by name is the guest, also when their contact alone doesn't say so. */
export async function linkFoundGuest(ctx: MutationCtx, booking: Doc<'bookings'>, customerId: Id<'customers'> | undefined, actor: string) {
	if (customerId && booking.customerId !== customerId) await staffLinkGuest(ctx, booking, await ctx.db.get(customerId), linkState(booking), actor);
}
