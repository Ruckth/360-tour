import type { StayCopy } from './types';

export const it: StayCopy = {
	next: 'Ti scriveremo di nuovo prima del tuo arrivo.',
	pay: { subject: 'Pagamento del tuo soggiorno a {villa}', title: 'Pagamento prima dell’arrivo', lead: 'Restano da pagare {amount} per il tuo soggiorno a {villa}.', button: 'Paga online' },
	trip: { subject: 'Prima del tuo viaggio a {villa}', title: 'Prima del viaggio', lead: 'Il tuo soggiorno a {villa} inizia il {date}.' },
	arrive: { subject: 'Il tuo arrivo a {villa}', title: 'Ti diamo il benvenuto', lead: 'Siamo pronti ad accoglierti a {villa}.', address: 'Indirizzo', contact: 'Contatti' },
	leave: { subject: 'Il tuo check-out da {villa}', title: 'Prima di partire', lead: 'Il check-out è entro le {time} del {date}.', late: 'La tua prenotazione diretta include il check-out posticipato gratuito fino alle {time}.' },
	checkIn: 'Il check-in è dalle {time} del {date}.',
	card: { text: 'Arrivi dall’estero? Compila la carta d’arrivo digitale della Thailandia (TDAC). È gratuita. Fallo nei 3 giorni prima dell’atterraggio in Thailandia.', button: 'Apri la carta d’arrivo' },
	flight: {
		ride: 'Il tuo trasferimento dall’aeroporto è prenotato. Qual è il numero del tuo volo, e a che ora atterri? Rispondi a questa email, così il tuo autista lo sa.',
		pickup: 'Il tuo soggiorno include il trasferimento gratuito dall’aeroporto. Lo vuoi? Rispondi con il numero del volo e l’ora di atterraggio, e lo organizziamo noi.',
	},
};
