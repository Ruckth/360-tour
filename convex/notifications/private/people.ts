import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import type { MessageLanguage } from '../../shared/guestProfileOptions';
import type { App } from '../../shared/notifications/types';
import { phoneZone } from '../../shared/notifications/zones';
import { guestLanguage } from '../model';

/** Who a message is for, as the booking says now. */
export type Person = {
	name: string; phone?: string; email?: string; customerId?: Id<'customers'>;
	/** Their own language; English when they never said. */
	locale: MessageLanguage;
	/** IANA time zone at home: what they told us, else the biggest city of their phone's country. */
	zone?: string;
	/** Their own app: one they linked to the booking, else the one they booked from. */
	own?: App;
};

/** The app a guest of this stay uses with us: a LINE they linked to the booking, for as long as it is linked. */
export async function linkedApp(ctx: Pick<QueryCtx, 'db'>, stay: Doc<'bookings'>): Promise<App | undefined> {
	const link = await ctx.db.query('lineLinks').withIndex('by_owner', (q) => q.eq('ownerType', 'booking').eq('ownerId', stay._id).eq('endedAt', undefined)).first();
	return link ? 'line' : undefined;
}

export function stayPerson(stay: Doc<'bookings'>): Person {
	return {
		name: stay.guestName, phone: stay.guestPhone.trim() || undefined, email: stay.guestEmail?.trim() || undefined, customerId: stay.customerId,
		locale: guestLanguage(stay), zone: stay.guestTimeZone ?? phoneZone(stay.guestPhone),
		own: stay.source === 'whatsapp' || stay.source === 'line' ? stay.source : undefined,
	};
}
