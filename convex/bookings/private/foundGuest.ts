import type { Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import type { StaffAccess } from '../../auth/model';
import { reachReader, readPreferences } from '../../pos/model';
import type { MessageLanguage } from '../../shared/guestProfileOptions';

/** A guest who was found at the desk instead of typed: by their profile, or by their stay here now. */
type Found = { customerId?: Id<'customers'>; sameGuestAs?: Id<'bookings'> };
type Typed = { guestName: string; guestPhone: string; guestEmail?: string; guestLocale?: MessageLanguage };
type StaffCtx = MutationCtx & { operationsAccess: StaffAccess };

/**
 * Their own phone, email and language, from the stay in their name, else from their profile: the desk sees only its last
 * digits. What was typed stays, and only what this person may read is copied: they can open the new stay later. `customerId`
 * is one they may open (requireReach).
 */
export async function withFoundContact(ctx: StaffCtx, typed: Typed, { customerId, sameGuestAs }: Found): Promise<Typed> {
	const staff = ctx.operationsAccess, reach = reachReader(ctx, staff);
	if (typed.guestPhone.trim() || typed.guestEmail?.trim()) return typed;
	const stay = sameGuestAs ? await ctx.db.get(sameGuestAs) : null;
	const customer = customerId && await reach.billContact(customerId) ? await ctx.db.get(customerId) : null;
	const guestLocale = typed.guestLocale ?? (customer ? (await readPreferences(ctx, customer._id)).preferences.messageLanguage : undefined) ?? undefined;
	if (stay && stay.guestName.trim() === typed.guestName.trim() && await reach.guestContact(stay)) return { ...typed, guestPhone: stay.guestPhone, guestEmail: stay.guestEmail, guestLocale: guestLocale ?? stay.guestLocale };
	return customer ? { ...typed, guestPhone: customer.phone ?? '', guestEmail: customer.email, guestLocale } : { ...typed, guestLocale };
}
