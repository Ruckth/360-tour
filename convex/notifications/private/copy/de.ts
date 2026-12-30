import type { AppointmentCopy, StayCopy } from './types';

export const de: StayCopy = {
	next: 'Wir schreiben Ihnen vor Ihrer Anreise noch einmal.',
	pay: { subject: 'Zahlung für Ihren Aufenthalt in {villa}', title: 'Zahlung vor der Anreise', lead: 'Für Ihren Aufenthalt in {villa} sind noch {amount} offen.', button: 'Online bezahlen' },
	trip: { subject: 'Vor Ihrer Reise nach {villa}', title: 'Vor Ihrer Reise', lead: 'Ihr Aufenthalt in {villa} beginnt am {date}.' },
	arrive: { subject: 'Ihre Ankunft in {villa}', title: 'Willkommen', lead: 'Wir sind bereit, Sie in {villa} zu begrüßen.', address: 'Adresse', contact: 'Kontakt' },
	leave: { subject: 'Ihr Check-out in {villa}', title: 'Vor Ihrer Abreise', lead: 'Check-out ist am {date} bis {time} Uhr.', late: 'Ihre Direktbuchung beinhaltet einen kostenlosen späten Check-out bis {time} Uhr.' },
	receipt: { subject: 'Ihre Zahlung für {villa}', title: 'Ihre Zahlung', lead: 'So steht es jetzt um die Zahlungen für Ihren Aufenthalt in {villa}.' },
	money: { paid: 'Bezahlt', left: 'Noch zu zahlen', refunded: 'Erstattet', kept: 'Einbehalten' },
	checkIn: 'Check-in ist am {date} ab {time} Uhr.',
	card: { text: 'Reisen Sie aus dem Ausland an? Bitte füllen Sie die digitale Einreisekarte für Thailand (TDAC) aus. Sie ist kostenlos. Tun Sie das innerhalb von 3 Tagen vor Ihrer Landung in Thailand.', button: 'Einreisekarte öffnen' },
	flight: {
		ride: 'Ihre Fahrt vom Flughafen ist gebucht. Wie ist Ihre Flugnummer, und wann landen Sie? Antworten Sie auf diese E-Mail, damit Ihr Fahrer Bescheid weiß.',
		pickup: 'Zu Ihrem Aufenthalt gehört eine kostenlose Abholung vom Flughafen. Möchten Sie sie nutzen? Antworten Sie mit Flugnummer und Landezeit, dann organisieren wir sie.',
	},
	changed: { dates: 'Neue Daten: {checkIn} – {checkOut} (vorher {wasIn} – {wasOut}).', villa: 'Neue Villa: {villa} (vorher {was}).', total: 'Gesamt {total}, vorher {was}.', time: 'Neue Zeit: {now} (vorher {was}).', therapist: 'Neue Therapeutin oder neuer Therapeut: {now} (vorher {was})' },
	reference: 'Buchungsnummer',
	directions: 'Route anzeigen',
	chat: { afterStay: 'Wie war Ihr Aufenthalt? Schreiben Sie es uns hier im Chat, auch wenn etwas nicht gestimmt hat.', afterVisit: 'Wie fühlen Sie sich heute? Schreiben Sie es uns hier im Chat, auch wenn etwas nicht gestimmt hat.', help: 'Fragen? Schreiben Sie sie uns hier im Chat.' },
	chatFlight: {
		ride: 'Ihre Fahrt vom Flughafen ist gebucht. Wie ist Ihre Flugnummer, und wann landen Sie? Schreiben Sie es hier in diesen Chat, damit Ihr Fahrer Bescheid weiß.',
		pickup: 'Zu Ihrem Aufenthalt gehört eine kostenlose Abholung vom Flughafen. Möchten Sie sie nutzen? Schreiben Sie Flugnummer und Landezeit hier in diesen Chat, dann organisieren wir sie.',
		ask: 'Wie ist Ihre Flugnummer, und wann landen Sie? Schreiben Sie es hier in diesen Chat, damit Ihr Fahrer Bescheid weiß.',
	},
};

export const deAppointments: AppointmentCopy = {
	one: {
		booked: { subject: 'Ihr Termin am {date} ist gebucht', title: 'Termin gebucht', lead: 'Wir haben das für Sie gebucht.' },
		remind: { subject: 'Erinnerung: Ihr Termin am {date}', title: 'Erinnerung', lead: 'Zur Erinnerung an Ihren Termin. Möchten Sie etwas ändern? Antworten Sie einfach auf diese E-Mail.' },
		thanks: { subject: 'Danke für Ihren Besuch', title: 'Vielen Dank', lead: 'Danke für Ihren Besuch. Wie fühlen Sie sich heute?' },
		moved: { subject: 'Ihr Termin wurde geändert', title: 'Termin geändert', lead: 'Hier sind die neuen Angaben.' },
		dropped: { subject: 'Ihr Termin am {date} ist abgesagt', title: 'Termin abgesagt', lead: 'Dieser Termin ist abgesagt. Antworten Sie auf diese E-Mail, wenn Sie eine neue Zeit möchten.' },
	},
	many: {
		booked: { subject: 'Ihre Termine am {date} sind gebucht', title: 'Termine gebucht', lead: 'Wir haben diese Termine für Sie gebucht.' },
		remind: { subject: 'Erinnerung: Ihre Termine am {date}', title: 'Erinnerung', lead: 'Zur Erinnerung an Ihre Termine. Möchten Sie etwas ändern? Antworten Sie einfach auf diese E-Mail.' },
		thanks: { subject: 'Danke für Ihren Besuch', title: 'Vielen Dank', lead: 'Danke für Ihren Besuch. Wie fühlen Sie sich heute?' },
		moved: { subject: 'Ihre Termine wurden geändert', title: 'Termine geändert', lead: 'Hier sind die neuen Angaben.' },
		dropped: { subject: 'Ihre Termine am {date} sind abgesagt', title: 'Termine abgesagt', lead: 'Diese Termine sind abgesagt. Antworten Sie auf diese E-Mail, wenn Sie neue Zeiten möchten.' },
	},
	ride: {
		booked: { subject: 'Ihre Abholung am {date} ist gebucht', title: 'Abholung gebucht', lead: 'Wir haben Ihre Abholung gebucht.' },
		remind: { subject: 'Erinnerung: Ihre Abholung am {date}', title: 'Erinnerung', lead: 'Zur Erinnerung an Ihre Abholung. Möchten Sie etwas ändern? Antworten Sie einfach auf diese E-Mail.' },
		moved: { subject: 'Ihre Abholung wurde geändert', title: 'Abholung geändert', lead: 'Hier sind die neuen Angaben zu Ihrer Abholung.' },
		dropped: { subject: 'Ihre Abholung am {date} ist abgesagt', title: 'Abholung abgesagt', lead: 'Diese Abholung ist abgesagt. Antworten Sie auf diese E-Mail, wenn Sie eine neue Zeit möchten.' },
	},
	words: {
		service: 'Leistung',
		pickup: 'Abholung',
		day: 'Tag',
		time: 'Uhrzeit',
		clock: '{time} Uhr',
		soonHour: 'Heute {time}, in 1 Stunde',
		soonHours: 'Heute {time}, in {n} Stunden',
		resortTime: '{time} Uhr (Ortszeit Koh Samui)',
		length: 'Dauer',
		minutes: '{n} Min.',
		extras: 'Extras',
		therapist: 'Bei',
		price: 'Preis',
		where: 'Ort',
		flight: 'Flug',
		askFlight: 'Wie ist Ihre Flugnummer, und wann landen Sie? Antworten Sie auf diese E-Mail, damit Ihr Fahrer Bescheid weiß.',
	},
};
