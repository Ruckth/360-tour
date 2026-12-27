import type { Doc } from '../_generated/dataModel';
import { proposalIdentity } from './chatWriteGuard';

type Session = Pick<Doc<'conversations'>, 'confirmedServiceContact' | 'pendingServiceQuote' | 'pendingServiceQuotes'>;

export type ServiceQuote = NonNullable<Doc<'conversations'>['pendingServiceQuote']>;

/** One family books at most this many services with one yes. */
export const MAX_SERVICE_ITEMS = 6;

/** The services waiting for a yes. A legacy single quote reads as a one-item list. */
export function pendingServiceList(session: Session): { items: ServiceQuote[]; reviewRequired: boolean } | undefined {
	if (session.pendingServiceQuotes?.items.length) {
		return { items: session.pendingServiceQuotes.items, reviewRequired: session.pendingServiceQuotes.reviewRequired === true };
	}
	return session.pendingServiceQuote ? { items: [session.pendingServiceQuote], reviewRequired: false } : undefined;
}

/** Confirmation books every item or none, so the first item tells whether the list is booked. */
export function serviceListBooked(items: ServiceQuote[]): boolean {
	return Boolean(items[0]?.appointmentId);
}

/** Every change shows the whole list again and restarts its validity, so the list expires as one. */
export function serviceListExpired(items: ServiceQuote[], now: number, validityMinutes: number): boolean {
	return items.length > 0 && now - Math.min(...items.map(item => item.createdAt)) >= validityMinutes * 60_000;
}

/** Items still waiting for a yes; a booked list is history and the next request starts a new one. */
export function openServiceItems(session: Session): ServiceQuote[] {
	const list = pendingServiceList(session);
	return list && !serviceListBooked(list.items) ? list.items : [];
}

/** Stable identity of the whole list, as the guest last saw it. */
export function serviceProposalIdentity(session: Session): string {
	const list = pendingServiceList(session);
	return list ? JSON.stringify([list.reviewRequired, list.items.map(item => proposalIdentity(item))]) : '';
}

export function retainedServiceContact(session: Session) {
	if (session.confirmedServiceContact) return session.confirmedServiceContact;
	const quote = pendingServiceList(session)?.items[0];
	if (quote?.appointmentId) {
		return { guestName: quote.guestName, guestPhone: quote.guestPhone, createdAt: quote.createdAt };
	}
	return undefined;
}

export function recentServiceContact(session: Session, now: number, validityMinutes: number) {
	const contact = retainedServiceContact(session);
	return contact && now - contact.createdAt < validityMinutes * 60_000 ? contact : undefined;
}

/**
 * The session patch that stores a service list. It always retires the legacy single quote.
 * `reviewRequired` keeps the items but blocks a yes until the list is shown again.
 */
export function serviceListPatch(session: Session, items: ServiceQuote[], reviewRequired = false) {
	return {
		pendingServiceQuote: undefined,
		pendingServiceQuotes: items.length ? { items, ...(reviewRequired ? { reviewRequired: true } : {}) } : undefined,
		confirmedServiceContact: retainedServiceContact(session),
		// A WhatsApp tick was for the list as it was shown.
		serviceWhatsapp: undefined,
	};
}

/** A replaced or failed draft must not stay confirmable; open items wait for a new summary, a booked list is retired. */
export function invalidatedServiceListPatch(session: Session) {
	return serviceListPatch(session, openServiceItems(session), true);
}

export function sameGuestName(a: string | undefined, b: string | undefined): boolean {
	return Boolean(a?.trim() && b?.trim() && a.trim().toLowerCase() === b.trim().toLowerCase());
}
