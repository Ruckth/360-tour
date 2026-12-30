import type { AppointmentCopy, StayCopy } from './types';

export const it: StayCopy = {
	next: 'Ti scriveremo di nuovo prima del tuo arrivo.',
	pay: { subject: 'Pagamento del tuo soggiorno a {villa}', title: 'Pagamento prima dell’arrivo', lead: 'Restano da pagare {amount} per il tuo soggiorno a {villa}.', button: 'Paga online' },
	trip: { subject: 'Prima del tuo viaggio a {villa}', title: 'Prima del viaggio', lead: 'Il tuo soggiorno a {villa} inizia il {date}.' },
	arrive: { subject: 'Il tuo arrivo a {villa}', title: 'Ti diamo il benvenuto', lead: 'Siamo pronti ad accoglierti a {villa}.', address: 'Indirizzo', contact: 'Contatti' },
	leave: { subject: 'Il tuo check-out da {villa}', title: 'Prima di partire', lead: 'Il check-out è entro le {time} del {date}.', late: 'La tua prenotazione diretta include il check-out posticipato gratuito fino alle {time}.' },
	receipt: { subject: 'Il tuo pagamento per {villa}', title: 'Il tuo pagamento', lead: 'Ecco la situazione attuale dei pagamenti del tuo soggiorno a {villa}.' },
	money: { paid: 'Pagato', left: 'Ancora da pagare', refunded: 'Rimborsato', kept: 'Trattenuto' },
	checkIn: 'Il check-in è dalle {time} del {date}.',
	card: { text: 'Arrivi dall’estero? Compila la carta d’arrivo digitale della Thailandia (TDAC). È gratuita. Fallo nei 3 giorni prima dell’atterraggio in Thailandia.', button: 'Apri la carta d’arrivo' },
	flight: {
		ride: 'Il tuo trasferimento dall’aeroporto è prenotato. Qual è il numero del tuo volo, e a che ora atterri? Rispondi a questa email, così il tuo autista lo sa.',
		pickup: 'Il tuo soggiorno include il trasferimento gratuito dall’aeroporto. Lo vuoi? Rispondi con il numero del volo e l’ora di atterraggio, e lo organizziamo noi.',
	},
	changed: { dates: 'Nuove date: {checkIn} – {checkOut} (prima {wasIn} – {wasOut}).', villa: 'Nuova villa: {villa} (prima {was}).', total: 'Totale {total}, prima {was}.', time: 'Nuovo orario: {now} (prima {was}).', therapist: 'Nuovo terapista: {now} (prima: {was})' },
	reference: 'Codice di prenotazione',
	directions: 'Indicazioni',
	chat: { afterStay: 'Com’è andato il soggiorno? Raccontacelo qui in questa chat, anche se qualcosa non è andato bene.', afterVisit: 'Come ti senti oggi? Raccontacelo qui in questa chat, anche se qualcosa non è andato bene.', help: 'Domande? Scrivile qui in questa chat.' },
	chatFlight: {
		ride: 'Il tuo trasferimento dall’aeroporto è prenotato. Qual è il numero del tuo volo, e a che ora atterri? Scrivilo qui in questa chat, così il tuo autista lo sa.',
		pickup: 'Il tuo soggiorno include il trasferimento gratuito dall’aeroporto. Lo vuoi? Scrivi qui in questa chat il numero del volo e l’ora di atterraggio, e lo organizziamo noi.',
		ask: 'Qual è il suo numero di volo e a che ora atterra? Lo scriva qui in questa chat, così l’autista lo sa.',
	},
};

export const itAppointments: AppointmentCopy = {
	one: {
		booked: { subject: 'Il suo appuntamento del {date} è prenotato', title: 'Appuntamento prenotato', lead: 'Lo abbiamo prenotato per lei.' },
		remind: { subject: 'Promemoria: il suo appuntamento del {date}', title: 'Promemoria', lead: 'Le ricordiamo il suo appuntamento. Deve cambiarlo? Risponda a questa e-mail.' },
		thanks: { subject: 'Grazie per la visita', title: 'Grazie', lead: 'Grazie per la visita. Come si sente oggi?' },
		moved: { subject: 'Il suo appuntamento è cambiato', title: 'Appuntamento modificato', lead: 'Ecco i nuovi dettagli.' },
		dropped: { subject: 'Il suo appuntamento del {date} è annullato', title: 'Appuntamento annullato', lead: 'Questo appuntamento è annullato. Risponda a questa e-mail se desidera un altro orario.' },
	},
	many: {
		booked: { subject: 'I suoi appuntamenti del {date} sono prenotati', title: 'Appuntamenti prenotati', lead: 'Li abbiamo prenotati per lei.' },
		remind: { subject: 'Promemoria: i suoi appuntamenti del {date}', title: 'Promemoria', lead: 'Le ricordiamo i suoi appuntamenti. Deve cambiarne uno? Risponda a questa e-mail.' },
		thanks: { subject: 'Grazie per la visita', title: 'Grazie', lead: 'Grazie per la visita. Come si sente oggi?' },
		moved: { subject: 'I suoi appuntamenti sono cambiati', title: 'Appuntamenti modificati', lead: 'Ecco i nuovi dettagli.' },
		dropped: { subject: 'I suoi appuntamenti del {date} sono annullati', title: 'Appuntamenti annullati', lead: 'Questi appuntamenti sono annullati. Risponda a questa e-mail se desidera altri orari.' },
	},
	ride: {
		booked: { subject: 'Il suo transfer del {date} è prenotato', title: 'Transfer prenotato', lead: 'Abbiamo prenotato il suo transfer.' },
		remind: { subject: 'Promemoria: il suo transfer del {date}', title: 'Promemoria', lead: 'Le ricordiamo il suo transfer. Deve cambiarlo? Risponda a questa e-mail.' },
		moved: { subject: 'Il suo transfer è cambiato', title: 'Transfer modificato', lead: 'Ecco i nuovi dettagli del transfer.' },
		dropped: { subject: 'Il suo transfer del {date} è annullato', title: 'Transfer annullato', lead: 'Questo transfer è annullato. Risponda a questa e-mail se desidera un altro orario.' },
	},
	words: {
		service: 'Servizio',
		pickup: 'Transfer',
		day: 'Giorno',
		time: 'Ora',
		clock: '{time}',
		soonHour: 'Oggi alle {time}, tra 1 ora',
		soonHours: 'Oggi alle {time}, tra {n} ore',
		resortTime: '{time} (ora di Koh Samui)',
		length: 'Durata',
		minutes: '{n} min',
		extras: 'Extra',
		therapist: 'Con',
		price: 'Prezzo',
		where: 'Dove',
		flight: 'Volo',
		askFlight: 'Qual è il suo numero di volo e a che ora atterra? Risponda a questa e-mail, così l’autista lo sa.',
	},
};
