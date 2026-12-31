import type { MessageId } from './types';

/** What staff read for each message, on every screen. */
export const MESSAGE_NAMES: Record<MessageId, string> = {
	confirmed: 'Booking confirmed', pay: 'Money still to pay', trip: 'Before they fly', before: 'Before arrival', arrive: 'Arrival day',
	leave: 'Before check-out', after: 'After the stay', changed: 'Booking changed', cancelled: 'Booking cancelled', receipt: 'Receipt',
	booked: 'Appointment booked', remind: 'Reminder', thanks: 'After the visit', moved: 'Appointment changed', dropped: 'Appointment cancelled',
	newb: 'New booking', help: 'Guest needs help in chat', transfer: 'Guest sent a transfer', approval: 'Approval asked at the till', smoved: 'Your appointment changed', tomorrow: 'Your work tomorrow',
	monthend: 'A month is ready to close', paysent: 'Your pay was sent',
};
