import type { StayCopy } from './types';

export const en: StayCopy = {
	next: 'We will write to you again before you arrive.',
	pay: { subject: 'Payment for your stay at {villa}', title: 'Payment before you arrive', lead: 'You still have {amount} to pay for your stay at {villa}.', button: 'Pay online' },
	trip: { subject: 'Before your trip to {villa}', title: 'Before your trip', lead: 'Your stay at {villa} starts on {date}.' },
	arrive: { subject: 'Your arrival at {villa}', title: 'Welcome', lead: 'We are ready to welcome you at {villa}.', address: 'Address', contact: 'Contact' },
	leave: { subject: 'Your check-out from {villa}', title: 'Before you leave', lead: 'Check-out is by {time} on {date}.', late: 'Your direct booking includes free late check-out until {time}.' },
	checkIn: 'Check-in is from {time} on {date}.',
	card: { text: 'Coming from abroad? Please fill in the Thailand Digital Arrival Card. It is free. Do it within 3 days before you land in Thailand.', button: 'Open the arrival card' },
	flight: {
		ride: 'Your airport ride is booked. What is your flight number, and when do you land? Reply to this email, so your driver knows.',
		pickup: 'Your stay includes a free airport pick-up. Would you like it? Reply with your flight number and landing time, and we will arrange it.',
	},
};
