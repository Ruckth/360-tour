import type { StayCopy } from './types';

export const fr: StayCopy = {
	next: 'Nous vous écrirons de nouveau avant votre arrivée.',
	pay: { subject: 'Paiement de votre séjour à {villa}', title: 'Paiement avant votre arrivée', lead: 'Il reste {amount} à payer pour votre séjour à {villa}.', button: 'Payer en ligne' },
	trip: { subject: 'Avant votre voyage à {villa}', title: 'Avant votre voyage', lead: 'Votre séjour à {villa} commence le {date}.' },
	arrive: { subject: 'Votre arrivée à {villa}', title: 'Bienvenue', lead: 'Nous sommes prêts à vous accueillir à {villa}.', address: 'Adresse', contact: 'Contact' },
	leave: { subject: 'Votre départ de {villa}', title: 'Avant votre départ', lead: 'Vous pouvez garder la villa jusqu’à {time} le {date}.', late: 'Votre réservation en direct inclut un départ tardif offert jusqu’à {time}.' },
	checkIn: 'Votre villa vous attend à partir de {time} le {date}.',
	card: { text: 'Vous venez de l’étranger ? Merci de remplir la carte d’arrivée numérique de la Thaïlande (TDAC). Elle est gratuite. Faites-le dans les 3 jours qui précèdent votre atterrissage en Thaïlande.', button: 'Ouvrir la carte d’arrivée' },
	flight: {
		ride: 'Votre trajet depuis l’aéroport est réservé. Quel est votre numéro de vol, et à quelle heure atterrissez-vous ? Répondez à cet e-mail pour que votre chauffeur le sache.',
		pickup: 'Votre séjour comprend un accueil gratuit à l’aéroport avec transfert. Le souhaitez-vous ? Répondez avec votre numéro de vol et votre heure d’atterrissage, et nous l’organiserons.',
	},
};
