import type { AppointmentCopy, StayCopy } from './types';

export const en: StayCopy = {
	next: 'We will write to you again before you arrive.',
	pay: { subject: 'Payment for your stay at {villa}', title: 'Payment before you arrive', lead: 'You still have {amount} to pay for your stay at {villa}.', button: 'Pay online' },
	trip: { subject: 'Before your trip to {villa}', title: 'Before your trip', lead: 'Your stay at {villa} starts on {date}.' },
	arrive: { subject: 'Your arrival at {villa}', title: 'Welcome', lead: 'We are ready to welcome you at {villa}.', address: 'Address', contact: 'Contact' },
	leave: { subject: 'Your check-out from {villa}', title: 'Before you leave', lead: 'Check-out is by {time} on {date}.', late: 'Your direct booking includes free late check-out until {time}.' },
	receipt: { subject: 'Your payment for {villa}', title: 'Your payment', lead: 'This is the money on your stay at {villa} now.' },
	money: { paid: 'Paid', left: 'Left to pay', refunded: 'Refunded', kept: 'Kept' },
	checkIn: 'Check-in is from {time} on {date}.',
	card: { text: 'Coming from abroad? Please fill in the Thailand Digital Arrival Card. It is free. Do it within 3 days before you land in Thailand.', button: 'Open the arrival card' },
	flight: {
		ride: 'Your airport ride is booked. What is your flight number, and when do you land? Reply to this email, so your driver knows.',
		pickup: 'Your stay includes a free airport pick-up. Would you like it? Reply with your flight number and landing time, and we will arrange it.',
	},
	changed: { dates: 'New dates: {checkIn} – {checkOut} (was {wasIn} – {wasOut}).', villa: 'New villa: {villa} (was {was}).', total: 'Total {total}, was {was}.', time: 'New time: {now} (was {was}).', therapist: 'New therapist: {now} (was {was})' },
	reference: 'Booking reference',
	directions: 'Get directions',
	chat: { afterStay: 'How was your stay? Tell us here in this chat, also if something was not right.', afterVisit: 'How do you feel today? Tell us here in this chat, also if something was not right.', help: 'Questions? Send them here in this chat.' },
	chatFlight: {
		ride: 'Your airport ride is booked. What is your flight number, and when do you land? Send it here in this chat, so your driver knows.',
		pickup: 'Your stay includes a free airport pick-up. Would you like it? Send your flight number and landing time here in this chat, and we will arrange it.',
		ask: 'What is your flight number, and when do you land? Send it here in this chat, so your driver knows.',
	},
};

export const enAppointments: AppointmentCopy = {
	one: {
		booked: { subject: 'Your appointment on {date} is booked', title: 'Appointment booked', lead: 'We have booked this for you.' },
		remind: { subject: 'Reminder: your appointment on {date}', title: 'Reminder', lead: 'This is a reminder. Need to change it? Just reply to this email.' },
		thanks: { subject: 'Thank you for your visit', title: 'Thank you', lead: 'Thank you for visiting. How do you feel today?' },
		moved: { subject: 'Your appointment has changed', title: 'Appointment changed', lead: 'Here are the new details.' },
		dropped: { subject: 'Your appointment on {date} is cancelled', title: 'Appointment cancelled', lead: 'This appointment is cancelled. Reply to this email if you would like a new time.' },
	},
	many: {
		booked: { subject: 'Your appointments on {date} are booked', title: 'Appointments booked', lead: 'We have booked these for you.' },
		remind: { subject: 'Reminder: your appointments on {date}', title: 'Reminder', lead: 'This is a reminder. Need to change one? Just reply to this email.' },
		thanks: { subject: 'Thank you for your visit', title: 'Thank you', lead: 'Thank you for visiting. How do you feel today?' },
		moved: { subject: 'Your appointments have changed', title: 'Appointments changed', lead: 'Here are the new details.' },
		dropped: { subject: 'Your appointments on {date} are cancelled', title: 'Appointments cancelled', lead: 'These appointments are cancelled. Reply to this email if you would like new times.' },
	},
	ride: {
		booked: { subject: 'Your pick-up on {date} is booked', title: 'Pick-up booked', lead: 'We have booked your pick-up.' },
		remind: { subject: 'Reminder: your pick-up on {date}', title: 'Reminder', lead: 'This is a reminder of your pick-up. Need to change it? Just reply to this email.' },
		moved: { subject: 'Your pick-up has changed', title: 'Pick-up changed', lead: 'Here are the new details of your pick-up.' },
		dropped: { subject: 'Your pick-up on {date} is cancelled', title: 'Pick-up cancelled', lead: 'This pick-up is cancelled. Reply to this email if you would like a new time.' },
	},
	words: {
		service: 'Service',
		pickup: 'Pick-up',
		day: 'Day',
		time: 'Time',
		clock: '{time}',
		soonHour: 'Today {time}, in 1 hour',
		soonHours: 'Today {time}, in {n} hours',
		resortTime: '{time} (Koh Samui time)',
		length: 'Length',
		minutes: '{n} min',
		extras: 'Extras',
		therapist: 'With',
		price: 'Price',
		where: 'Where',
		flight: 'Flight',
		askFlight: 'What is your flight number, and when do you land? Reply to this email, so your driver knows.',
	},
};
