import type { AppointmentCopy, StayCopy } from './types';

export const fr: StayCopy = {
	next: 'Nous vous écrirons de nouveau avant votre arrivée.',
	pay: { subject: 'Paiement de votre séjour à {villa}', title: 'Paiement avant votre arrivée', lead: 'Il reste {amount} à payer pour votre séjour à {villa}.', button: 'Payer en ligne' },
	trip: { subject: 'Avant votre voyage à {villa}', title: 'Avant votre voyage', lead: 'Votre séjour à {villa} commence le {date}.' },
	arrive: { subject: 'Votre arrivée à {villa}', title: 'Bienvenue', lead: 'Nous sommes prêts à vous accueillir à {villa}.', address: 'Adresse', contact: 'Contact' },
	leave: { subject: 'Votre départ de {villa}', title: 'Avant votre départ', lead: 'Vous pouvez garder la villa jusqu’à {time} le {date}.', late: 'Votre réservation en direct inclut un départ tardif offert jusqu’à {time}.' },
	receipt: { subject: 'Votre paiement pour {villa}', title: 'Votre paiement', lead: 'Voici où en sont les montants de votre séjour à {villa}.' },
	money: { paid: 'Payé', left: 'Reste à payer', refunded: 'Remboursé', kept: 'Conservé' },
	checkIn: 'Votre villa vous attend à partir de {time} le {date}.',
	card: { text: 'Vous venez de l’étranger ? Merci de remplir la carte d’arrivée numérique de la Thaïlande (TDAC). Elle est gratuite. Faites-le dans les 3 jours qui précèdent votre atterrissage en Thaïlande.', button: 'Ouvrir la carte d’arrivée' },
	flight: {
		ride: 'Votre trajet depuis l’aéroport est réservé. Quel est votre numéro de vol, et à quelle heure atterrissez-vous ? Répondez à cet e-mail pour que votre chauffeur le sache.',
		pickup: 'Votre séjour comprend un accueil gratuit à l’aéroport avec transfert. Le souhaitez-vous ? Répondez avec votre numéro de vol et votre heure d’atterrissage, et nous l’organiserons.',
	},
	changed: { dates: 'Nouvelles dates : {checkIn} – {checkOut} (auparavant {wasIn} – {wasOut}).', villa: 'Nouvelle villa : {villa} (auparavant {was}).', total: 'Total {total}, auparavant {was}.', time: 'Nouvel horaire : {now} (auparavant {was}).', therapist: 'Nouveau praticien : {now} (auparavant {was})' },
	reference: 'Référence de réservation',
	directions: 'Itinéraire',
	chat: { afterStay: 'Comment s’est passé votre séjour ? Dites-le-nous ici dans cette conversation, même si quelque chose n’allait pas.', afterVisit: 'Comment vous sentez-vous aujourd’hui ? Dites-le-nous ici dans cette conversation, même si quelque chose n’allait pas.', help: 'Une question ? Envoyez-la ici dans cette conversation.' },
	chatFlight: {
		ride: 'Votre trajet depuis l’aéroport est réservé. Quel est votre numéro de vol, et à quelle heure atterrissez-vous ? Envoyez-le ici, dans cette discussion, pour que votre chauffeur le sache.',
		pickup: 'Votre séjour comprend un accueil gratuit à l’aéroport avec transfert. Le souhaitez-vous ? Envoyez ici, dans cette discussion, votre numéro de vol et votre heure d’atterrissage, et nous l’organiserons.',
		ask: 'Quel est votre numéro de vol, et à quelle heure atterrissez-vous ? Envoyez-le ici, dans cette discussion, pour que votre chauffeur le sache.',
	},
};

export const frAppointments: AppointmentCopy = {
	one: {
		booked: { subject: 'Votre rendez-vous du {date} est réservé', title: 'Rendez-vous réservé', lead: 'Nous l’avons réservé pour vous.' },
		remind: { subject: 'Rappel : votre rendez-vous du {date}', title: 'Rappel', lead: 'Petit rappel de votre rendez-vous. Besoin de le modifier ? Répondez simplement à cet e-mail.' },
		thanks: { subject: 'Merci de votre visite', title: 'Merci', lead: 'Merci de votre visite. Comment vous sentez-vous aujourd’hui ?' },
		moved: { subject: 'Votre rendez-vous a changé', title: 'Rendez-vous modifié', lead: 'Voici les nouvelles informations.' },
		dropped: { subject: 'Votre rendez-vous du {date} est annulé', title: 'Rendez-vous annulé', lead: 'Ce rendez-vous est annulé. Répondez à cet e-mail si vous souhaitez un autre horaire.' },
	},
	many: {
		booked: { subject: 'Vos rendez-vous du {date} sont réservés', title: 'Rendez-vous réservés', lead: 'Nous les avons réservés pour vous.' },
		remind: { subject: 'Rappel : vos rendez-vous du {date}', title: 'Rappel', lead: 'Petit rappel de vos rendez-vous. Besoin d’en modifier un ? Répondez simplement à cet e-mail.' },
		thanks: { subject: 'Merci de votre visite', title: 'Merci', lead: 'Merci de votre visite. Comment vous sentez-vous aujourd’hui ?' },
		moved: { subject: 'Vos rendez-vous ont changé', title: 'Rendez-vous modifiés', lead: 'Voici les nouvelles informations.' },
		dropped: { subject: 'Vos rendez-vous du {date} sont annulés', title: 'Rendez-vous annulés', lead: 'Ces rendez-vous sont annulés. Répondez à cet e-mail si vous souhaitez d’autres horaires.' },
	},
	ride: {
		booked: { subject: 'Votre transfert du {date} est réservé', title: 'Transfert réservé', lead: 'Nous avons réservé votre transfert.' },
		remind: { subject: 'Rappel : votre transfert du {date}', title: 'Rappel', lead: 'Petit rappel de votre transfert. Besoin de le modifier ? Répondez simplement à cet e-mail.' },
		moved: { subject: 'Votre transfert a changé', title: 'Transfert modifié', lead: 'Voici les nouvelles informations de votre transfert.' },
		dropped: { subject: 'Votre transfert du {date} est annulé', title: 'Transfert annulé', lead: 'Ce transfert est annulé. Répondez à cet e-mail si vous souhaitez un autre horaire.' },
	},
	words: {
		service: 'Prestation',
		pickup: 'Transfert',
		day: 'Jour',
		time: 'Heure',
		clock: '{time}',
		soonHour: 'Aujourd’hui à {time}, dans 1 heure',
		soonHours: 'Aujourd’hui à {time}, dans {n} heures',
		resortTime: '{time} (heure de Koh Samui)',
		length: 'Durée',
		minutes: '{n} min',
		extras: 'Suppléments',
		therapist: 'Avec',
		price: 'Prix',
		where: 'Lieu',
		flight: 'Vol',
		askFlight: 'Quel est votre numéro de vol, et à quelle heure atterrissez-vous ? Répondez à cet e-mail pour que votre chauffeur le sache.',
	},
};
