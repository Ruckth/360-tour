import type { Doc, Id } from '../../_generated/dataModel';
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
	/** The app they booked from. */
	own?: App;
};

export function stayPerson(stay: Doc<'bookings'>): Person {
	return {
		name: stay.guestName, phone: stay.guestPhone.trim() || undefined, email: stay.guestEmail?.trim() || undefined, customerId: stay.customerId,
		locale: guestLanguage(stay), zone: stay.guestTimeZone ?? phoneZone(stay.guestPhone),
		own: stay.source === 'whatsapp' || stay.source === 'line' ? stay.source : undefined,
	};
}
