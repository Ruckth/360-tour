import type { Doc } from '../_generated/dataModel';

type Session = Pick<Doc<'conversations'>, 'confirmedServiceContact' | 'pendingServiceQuote'>;

export function retainedServiceContact(session: Session) {
	if (session.confirmedServiceContact) return session.confirmedServiceContact;
	const quote = session.pendingServiceQuote;
	if (quote?.appointmentId) {
		return { guestName: quote.guestName, guestPhone: quote.guestPhone, createdAt: quote.createdAt };
	}
	return undefined;
}

export function recentServiceContact(session: Session, now: number, validityMinutes: number) {
	const contact = retainedServiceContact(session);
	return contact && now - contact.createdAt < validityMinutes * 60_000 ? contact : undefined;
}
