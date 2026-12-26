import type { StayCopy } from './types';

export const de: StayCopy = {
	next: 'Wir schreiben Ihnen vor Ihrer Anreise noch einmal.',
	pay: { subject: 'Zahlung für Ihren Aufenthalt in {villa}', title: 'Zahlung vor der Anreise', lead: 'Für Ihren Aufenthalt in {villa} sind noch {amount} offen.', button: 'Online bezahlen' },
	trip: { subject: 'Vor Ihrer Reise nach {villa}', title: 'Vor Ihrer Reise', lead: 'Ihr Aufenthalt in {villa} beginnt am {date}.' },
	arrive: { subject: 'Ihre Ankunft in {villa}', title: 'Willkommen', lead: 'Wir sind bereit, Sie in {villa} zu begrüßen.', address: 'Adresse', contact: 'Kontakt' },
	leave: { subject: 'Ihr Check-out in {villa}', title: 'Vor Ihrer Abreise', lead: 'Check-out ist am {date} bis {time} Uhr.', late: 'Ihre Direktbuchung beinhaltet einen kostenlosen späten Check-out bis {time} Uhr.' },
	checkIn: 'Check-in ist am {date} ab {time} Uhr.',
	card: { text: 'Reisen Sie aus dem Ausland an? Bitte füllen Sie die digitale Einreisekarte für Thailand (TDAC) aus. Sie ist kostenlos. Tun Sie das innerhalb von 3 Tagen vor Ihrer Landung in Thailand.', button: 'Einreisekarte öffnen' },
	flight: {
		ride: 'Ihre Fahrt vom Flughafen ist gebucht. Wie ist Ihre Flugnummer, und wann landen Sie? Antworten Sie auf diese E-Mail, damit Ihr Fahrer Bescheid weiß.',
		pickup: 'Zu Ihrem Aufenthalt gehört eine kostenlose Abholung vom Flughafen. Möchten Sie sie nutzen? Antworten Sie mit Flugnummer und Landezeit, dann organisieren wir sie.',
	},
};
