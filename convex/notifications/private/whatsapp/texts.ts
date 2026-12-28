/**
 * What guests read on WhatsApp, in the one form Meta approves and we send: the only source of these texts.
 * English is the source; German and French are drafts a native reader still has to check, before they go to Meta.
 *
 * Meta approves each text word for word. To change one, raise its `version`: the new name goes to Meta as a new
 * text and the old one keeps its approval. Until Meta approves it, guests get that message by email.
 * Booking messages only: no offers, no prices of other things, no invitations. `{{value}}` is filled in for each
 * guest; a text never starts or ends with one, and no two texts of a language have the same words.
 */
export const TEXT_LANGUAGES = ['en', 'de', 'fr'] as const;
export type TextLanguage = (typeof TEXT_LANGUAGES)[number];
type Worded = Record<TextLanguage, string>;

/** `trip`: the guest's My trip page. `pay`: the stay's page to pay on. `card`: Thailand's arrival card. */
export type TextButton = 'trip' | 'pay' | 'card';
export type Text = {
	version: number;
	button?: TextButton;
	/** About a set time: of no use once that has passed, so Meta stops trying after hours, not days. */
	timed?: true;
	/** What it asks the guest to write back, which staff need and the AI can't use. */
	asks?: 'flight';
	body: Worded;
};

const CARD: Worded = {
	en: 'Coming from abroad? Please fill in the Thailand Digital Arrival Card within 3 days before you land in Thailand. It is free, and the button below opens it.',
	de: 'Reisen Sie aus dem Ausland an? Bitte füllen Sie innerhalb von 3 Tagen vor Ihrer Landung die digitale Einreisekarte für Thailand (TDAC) aus. Sie ist kostenlos, und die Schaltfläche unten öffnet sie.',
	fr: 'Vous venez de l’étranger ? Merci de remplir la carte d’arrivée numérique de la Thaïlande (TDAC) dans les 3 jours qui précèdent votre atterrissage. Elle est gratuite, et le bouton ci-dessous l’ouvre.',
};
/** `ride`: a ride is booked, without a flight. `pickup`: they may have one, as part of their stay. Only the first promises a driver. */
const FLIGHT: Record<'ride' | 'pickup', Worded> = {
	ride: {
		en: 'Your airport ride is booked. What is your flight number, and when do you land? Reply to this message, so your driver knows.',
		de: 'Ihre Fahrt vom Flughafen ist gebucht. Wie ist Ihre Flugnummer, und wann landen Sie? Antworten Sie auf diese Nachricht, damit Ihr Fahrer Bescheid weiß.',
		fr: 'Votre trajet depuis l’aéroport est réservé. Quel est votre numéro de vol, et à quelle heure atterrissez-vous ? Répondez à ce message pour que votre chauffeur le sache.',
	},
	pickup: {
		en: 'Your stay includes an airport pick-up. Would you like it? Reply with your flight number and landing time, and we will arrange it.',
		de: 'Zu Ihrem Aufenthalt gehört eine Abholung vom Flughafen. Möchten Sie sie nutzen? Antworten Sie mit Flugnummer und Landezeit, dann organisieren wir sie.',
		fr: 'Votre séjour comprend un transfert depuis l’aéroport. Le souhaitez-vous ? Répondez avec votre numéro de vol et votre heure d’atterrissage, et nous l’organiserons.',
	},
};
const TRIP: Worded = {
	en: 'Hello {{name}}, your stay at {{villa}} starts on {{check_in}}. Here is what to do before you travel.',
	de: 'Hallo {{name}}, Ihr Aufenthalt in {{villa}} beginnt am {{check_in}}. Das ist vor der Reise zu tun.',
	fr: 'Bonjour {{name}}, votre séjour à {{villa}} commence le {{check_in}}. Voici ce qu’il faut faire avant le voyage.',
};
const BEFORE: Worded = {
	en: 'Hello {{name}}, your stay at {{villa}} is coming up. Check-in is from {{check_in_time}} on {{check_in}}, and check-out is on {{check_out}}.',
	de: 'Hallo {{name}}, Ihr Aufenthalt in {{villa}} steht bevor. Check-in ist am {{check_in}} ab {{check_in_time}} Uhr, Check-out ist am {{check_out}}.',
	fr: 'Bonjour {{name}}, votre séjour à {{villa}} approche. La villa vous attend le {{check_in}} à partir de {{check_in_time}}, et le départ est prévu le {{check_out}}.',
};
const DETAILS: Worded = {
	en: 'Check-in: {{check_in}}, from {{check_in_time}}\nCheck-out: {{check_out}}, by {{check_out_time}}\nGuests: {{guests}}\nTotal: {{total}}',
	de: 'Check-in: {{check_in}}, ab {{check_in_time}} Uhr\nCheck-out: {{check_out}}, bis {{check_out_time}} Uhr\nGäste: {{guests}}\nGesamt: {{total}}',
	fr: 'Arrivée : {{check_in}}, à partir de {{check_in_time}}\nDépart : {{check_out}}, avant {{check_out_time}}\nVoyageurs : {{guests}}\nTotal : {{total}}',
};

const joined = (...parts: Worded[]): Worded => ({ en: parts.map((part) => part.en).join('\n\n'), de: parts.map((part) => part.de).join('\n\n'), fr: parts.map((part) => part.fr).join('\n\n') });
const v1 = (body: Worded, more: Omit<Text, 'version' | 'body'> = {}): Text => ({ version: 1, body, ...more });

export const TEXTS = {
	stay_confirmed: v1(joined(
		{ en: 'Hello {{name}}, thank you. Your stay at {{villa}} is confirmed.', de: 'Hallo {{name}}, vielen Dank. Ihr Aufenthalt in {{villa}} ist bestätigt.', fr: 'Bonjour {{name}}, merci. Votre séjour à {{villa}} est confirmé.' },
		DETAILS,
		{ en: 'If you have a question, reply to this message and we will help.', de: 'Wenn Sie eine Frage haben, antworten Sie auf diese Nachricht. Wir helfen gern.', fr: 'Si vous avez une question, répondez à ce message et nous vous aiderons.' },
	)),
	stay_confirmed_link: v1(joined(
		{ en: 'Hello {{name}}, thank you. Your stay at {{villa}} is confirmed. The button below opens your trip page.', de: 'Hallo {{name}}, vielen Dank. Ihr Aufenthalt in {{villa}} ist bestätigt. Die Schaltfläche unten öffnet Ihre Reiseseite.', fr: 'Bonjour {{name}}, merci. Votre séjour à {{villa}} est confirmé. Le bouton ci-dessous ouvre la page de votre voyage.' },
		DETAILS,
		{ en: 'If you have a question, reply to this message and we will help.', de: 'Wenn Sie eine Frage haben, antworten Sie auf diese Nachricht. Wir helfen gern.', fr: 'Si vous avez une question, répondez à ce message et nous vous aiderons.' },
	), { button: 'trip' }),
	stay_changed: v1(joined(
		{ en: 'Hello {{name}}, your booking at {{villa}} has changed. These are the details now.', de: 'Hallo {{name}}, Ihre Buchung in {{villa}} wurde geändert. Hier sind die aktuellen Angaben.', fr: 'Bonjour {{name}}, votre réservation à {{villa}} a été modifiée. Voici les informations à jour.' },
		DETAILS,
		{ en: 'If anything looks wrong, reply to this message.', de: 'Wenn etwas nicht stimmt, antworten Sie auf diese Nachricht.', fr: 'Si quelque chose ne va pas, répondez à ce message.' },
	)),
	stay_changed_link: v1(joined(
		{ en: 'Hello {{name}}, your booking at {{villa}} has changed. These are the details now, and the button below opens your trip page.', de: 'Hallo {{name}}, Ihre Buchung in {{villa}} wurde geändert. Hier sind die aktuellen Angaben, und die Schaltfläche unten öffnet Ihre Reiseseite.', fr: 'Bonjour {{name}}, votre réservation à {{villa}} a été modifiée. Voici les informations à jour, et le bouton ci-dessous ouvre la page de votre voyage.' },
		DETAILS,
		{ en: 'If anything looks wrong, reply to this message.', de: 'Wenn etwas nicht stimmt, antworten Sie auf diese Nachricht.', fr: 'Si quelque chose ne va pas, répondez à ce message.' },
	), { button: 'trip' }),
	stay_cancelled: v1({
		en: 'Hello {{name}}, your booking at {{villa}} from {{check_in}} to {{check_out}} has been cancelled. If you did not expect this, or have a question, reply to this message.',
		de: 'Hallo {{name}}, Ihre Buchung in {{villa}} vom {{check_in}} bis {{check_out}} wurde storniert. Wenn Sie das nicht erwartet haben oder eine Frage haben, antworten Sie auf diese Nachricht.',
		fr: 'Bonjour {{name}}, votre réservation à {{villa}} du {{check_in}} au {{check_out}} a été annulée. Si vous ne vous y attendiez pas ou si vous avez une question, répondez à ce message.',
	}),
	stay_pay: v1({
		en: 'Hello {{name}}, your stay at {{villa}} starts on {{check_in}}. You still have {{amount_due}} to pay for this booking. The button below opens the page to pay on. If you have a question, reply to this message.',
		de: 'Hallo {{name}}, Ihr Aufenthalt in {{villa}} beginnt am {{check_in}}. Für diese Buchung sind noch {{amount_due}} offen. Die Schaltfläche unten öffnet die Seite zum Bezahlen. Wenn Sie eine Frage haben, antworten Sie auf diese Nachricht.',
		fr: 'Bonjour {{name}}, votre séjour à {{villa}} commence le {{check_in}}. Il reste {{amount_due}} à payer pour cette réservation. Le bouton ci-dessous ouvre la page de paiement. Si vous avez une question, répondez à ce message.',
	}, { button: 'pay', timed: true }),
	stay_trip: v1(joined(TRIP, CARD), { button: 'card', timed: true }),
	stay_trip_ride: v1(joined(TRIP, FLIGHT.ride, CARD), { button: 'card', timed: true, asks: 'flight' }),
	stay_trip_pickup: v1(joined(TRIP, FLIGHT.pickup, CARD), { button: 'card', timed: true, asks: 'flight' }),
	stay_before: v1(joined(BEFORE, CARD), { button: 'card', timed: true }),
	stay_before_ride: v1(joined(BEFORE, FLIGHT.ride, CARD), { button: 'card', timed: true, asks: 'flight' }),
	stay_before_pickup: v1(joined(BEFORE, FLIGHT.pickup, CARD), { button: 'card', timed: true, asks: 'flight' }),
	stay_arrive: v1({
		en: 'Hello {{name}}, we are ready to welcome you at {{villa}}. Check-in is from {{check_in_time}} on {{check_in}}.\n\nAddress: {{address}}\nContact: {{contact}}\n\nIf you need help on the way, reply to this message.',
		de: 'Hallo {{name}}, wir sind bereit, Sie in {{villa}} zu begrüßen. Check-in ist am {{check_in}} ab {{check_in_time}} Uhr.\n\nAdresse: {{address}}\nKontakt: {{contact}}\n\nWenn Sie unterwegs Hilfe brauchen, antworten Sie auf diese Nachricht.',
		fr: 'Bonjour {{name}}, nous sommes prêts à vous accueillir à {{villa}}. La villa vous attend le {{check_in}} à partir de {{check_in_time}}.\n\nAdresse : {{address}}\nContact : {{contact}}\n\nSi vous avez besoin d’aide en route, répondez à ce message.',
	}, { timed: true }),
	stay_leave: v1({
		en: 'Hello {{name}}, your stay at {{villa}} ends soon. Check-out is by {{check_out_time}} on {{check_out}}. If you need help with your bags or a ride, reply to this message.',
		de: 'Hallo {{name}}, Ihr Aufenthalt in {{villa}} endet bald. Check-out ist am {{check_out}} bis {{check_out_time}} Uhr. Wenn Sie Hilfe mit dem Gepäck oder eine Fahrt brauchen, antworten Sie auf diese Nachricht.',
		fr: 'Bonjour {{name}}, votre séjour à {{villa}} se termine bientôt. Vous pouvez garder la villa jusqu’à {{check_out_time}} le {{check_out}}. Si vous avez besoin d’aide pour vos bagages ou d’un trajet, répondez à ce message.',
	}, { timed: true }),
	stay_leave_late: v1({
		en: 'Hello {{name}}, your stay at {{villa}} ends soon. Check-out is by {{check_out_time}} on {{check_out}}. Your direct booking includes late check-out until {{late_check_out_time}}. If you need help with your bags or a ride, reply to this message.',
		de: 'Hallo {{name}}, Ihr Aufenthalt in {{villa}} endet bald. Check-out ist am {{check_out}} bis {{check_out_time}} Uhr. Ihre Direktbuchung beinhaltet einen späten Check-out bis {{late_check_out_time}} Uhr. Wenn Sie Hilfe mit dem Gepäck oder eine Fahrt brauchen, antworten Sie auf diese Nachricht.',
		fr: 'Bonjour {{name}}, votre séjour à {{villa}} se termine bientôt. Vous pouvez garder la villa jusqu’à {{check_out_time}} le {{check_out}}. Votre réservation en direct inclut un départ tardif jusqu’à {{late_check_out_time}}. Si vous avez besoin d’aide pour vos bagages ou d’un trajet, répondez à ce message.',
	}, { timed: true }),
	stay_after: v1({
		en: 'Hello {{name}}, thank you for staying at {{villa}} from {{check_in}} to {{check_out}}. How was your stay? Reply to this message to tell us, also if something was not right.',
		de: 'Hallo {{name}}, danke für Ihren Aufenthalt in {{villa}} vom {{check_in}} bis {{check_out}}. Wie war Ihr Aufenthalt? Antworten Sie auf diese Nachricht und sagen Sie es uns, auch wenn etwas nicht gestimmt hat.',
		fr: 'Bonjour {{name}}, merci d’avoir séjourné à {{villa}} du {{check_in}} au {{check_out}}. Comment s’est passé votre séjour ? Répondez à ce message pour nous le dire, même si quelque chose n’allait pas.',
	}, { timed: true }),

	appointment_booked: v1({
		en: 'Hello {{name}}, we have booked this for you on {{day}}: {{list}}.\n\nAddress: {{address}}\n\nIf you need to change something, reply to this message.',
		de: 'Hallo {{name}}, für {{day}} haben wir für Sie gebucht: {{list}}.\n\nAdresse: {{address}}\n\nWenn Sie etwas ändern möchten, antworten Sie auf diese Nachricht.',
		fr: 'Bonjour {{name}}, nous avons réservé pour vous, pour le {{day}} : {{list}}.\n\nAdresse : {{address}}\n\nSi vous souhaitez modifier quelque chose, répondez à ce message.',
	}),
	appointment_booked_ride: v1({
		en: 'Hello {{name}}, your pick-up on {{day}} is booked: {{list}}. If you need to change it, reply to this message.',
		de: 'Hallo {{name}}, Ihre Abholung am {{day}} ist gebucht: {{list}}. Wenn Sie etwas ändern möchten, antworten Sie auf diese Nachricht.',
		fr: 'Bonjour {{name}}, votre transfert du {{day}} est réservé : {{list}}. Si vous souhaitez le modifier, répondez à ce message.',
	}),
	appointment_booked_flight: v1({
		en: 'Hello {{name}}, your pick-up on {{day}} is booked: {{list}}. What is your flight number, and when do you land? Reply to this message, so your driver knows.',
		de: 'Hallo {{name}}, Ihre Abholung am {{day}} ist gebucht: {{list}}. Wie ist Ihre Flugnummer, und wann landen Sie? Antworten Sie auf diese Nachricht, damit Ihr Fahrer Bescheid weiß.',
		fr: 'Bonjour {{name}}, votre transfert du {{day}} est réservé : {{list}}. Quel est votre numéro de vol, et à quelle heure atterrissez-vous ? Répondez à ce message pour que votre chauffeur le sache.',
	}, { asks: 'flight' }),
	appointment_remind: v1({
		en: 'Hello {{name}}, this is a reminder of your booking on {{day}}: {{list}}.\n\nAddress: {{address}}\n\nIf you need to change something, reply to this message.',
		de: 'Hallo {{name}}, zur Erinnerung an Ihre Buchung am {{day}}: {{list}}.\n\nAdresse: {{address}}\n\nWenn Sie etwas ändern möchten, antworten Sie auf diese Nachricht.',
		fr: 'Bonjour {{name}}, petit rappel de votre réservation du {{day}} : {{list}}.\n\nAdresse : {{address}}\n\nSi vous souhaitez modifier quelque chose, répondez à ce message.',
	}, { timed: true }),
	appointment_remind_ride: v1({
		en: 'Hello {{name}}, this is a reminder of your pick-up on {{day}}: {{list}}. If you need to change it, reply to this message.',
		de: 'Hallo {{name}}, zur Erinnerung an Ihre Abholung am {{day}}: {{list}}. Wenn Sie etwas ändern möchten, antworten Sie auf diese Nachricht.',
		fr: 'Bonjour {{name}}, petit rappel de votre transfert du {{day}} : {{list}}. Si vous souhaitez le modifier, répondez à ce message.',
	}, { timed: true }),
	appointment_remind_flight: v1({
		en: 'Hello {{name}}, this is a reminder of your pick-up on {{day}}: {{list}}. What is your flight number, and when do you land? Reply to this message, so your driver knows.',
		de: 'Hallo {{name}}, zur Erinnerung an Ihre Abholung am {{day}}: {{list}}. Wie ist Ihre Flugnummer, und wann landen Sie? Antworten Sie auf diese Nachricht, damit Ihr Fahrer Bescheid weiß.',
		fr: 'Bonjour {{name}}, petit rappel de votre transfert du {{day}} : {{list}}. Quel est votre numéro de vol, et à quelle heure atterrissez-vous ? Répondez à ce message pour que votre chauffeur le sache.',
	}, { timed: true, asks: 'flight' }),
	appointment_moved: v1({
		en: 'Hello {{name}}, your booking has changed. The new details for {{day}} are: {{list}}. If this does not suit you, reply to this message.',
		de: 'Hallo {{name}}, Ihre Buchung wurde geändert. Die neuen Angaben für {{day}} sind: {{list}}. Wenn Ihnen das nicht passt, antworten Sie auf diese Nachricht.',
		fr: 'Bonjour {{name}}, votre réservation a été modifiée. Voici les nouvelles informations pour le {{day}} : {{list}}. Si cela ne vous convient pas, répondez à ce message.',
	}),
	appointment_moved_flight: v1({
		en: 'Hello {{name}}, your pick-up has changed. The new details for {{day}} are: {{list}}. What is your flight number, and when do you land? Reply to this message, so your driver knows.',
		de: 'Hallo {{name}}, Ihre Abholung wurde geändert. Die neuen Angaben für {{day}} sind: {{list}}. Wie ist Ihre Flugnummer, und wann landen Sie? Antworten Sie auf diese Nachricht, damit Ihr Fahrer Bescheid weiß.',
		fr: 'Bonjour {{name}}, votre transfert a été modifié. Voici les nouvelles informations pour le {{day}} : {{list}}. Quel est votre numéro de vol, et à quelle heure atterrissez-vous ? Répondez à ce message pour que votre chauffeur le sache.',
	}, { asks: 'flight' }),
	appointment_dropped: v1({
		en: 'Hello {{name}}, your booking on {{day}} is cancelled: {{list}}. If you did not expect this, or would like a new time, reply to this message.',
		de: 'Hallo {{name}}, Ihre Buchung am {{day}} ist abgesagt: {{list}}. Wenn Sie das nicht erwartet haben oder eine neue Zeit möchten, antworten Sie auf diese Nachricht.',
		fr: 'Bonjour {{name}}, votre réservation du {{day}} est annulée : {{list}}. Si vous ne vous y attendiez pas ou si vous souhaitez un autre horaire, répondez à ce message.',
	}),
	appointment_thanks: v1({
		en: 'Hello {{name}}, thank you for your visit on {{day}} ({{list}}). How do you feel today? Reply to this message to tell us, also if something was not right.',
		de: 'Hallo {{name}}, danke für Ihren Besuch am {{day}} ({{list}}). Wie fühlen Sie sich heute? Antworten Sie auf diese Nachricht und sagen Sie es uns, auch wenn etwas nicht gestimmt hat.',
		fr: 'Bonjour {{name}}, merci de votre visite du {{day}} ({{list}}). Comment vous sentez-vous aujourd’hui ? Répondez à ce message pour nous le dire, même si quelque chose n’allait pas.',
	}, { timed: true }),
} as const satisfies Record<string, Text>;

export type TextId = keyof typeof TEXTS;
export const TEXT_IDS = Object.keys(TEXTS) as TextId[];

/** Under every text: how to stop. */
export const FOOTER: Worded = {
	en: 'Reply STOP to stop WhatsApp updates',
	de: 'Mit STOP beenden Sie Nachrichten auf WhatsApp',
	fr: 'Répondez STOP pour arrêter ces messages WhatsApp',
};

export const BUTTONS: Record<TextButton, Worded> = {
	trip: { en: 'Open My trip', de: '„Meine Reise“ öffnen', fr: 'Ouvrir Mon voyage' },
	pay: { en: 'Pay online', de: 'Online bezahlen', fr: 'Payer en ligne' },
	card: { en: 'Open the arrival card', de: 'Einreisekarte öffnen', fr: 'Ouvrir la carte d’arrivée' },
};

/** Meta asks for an example of each value. Invented, like every name here. */
export const EXAMPLES: Record<string, string | Worded> = {
	name: 'Anna', villa: 'Villa Sample', guests: '2', total: '฿45,000', amount_due: '฿30,000', check_in_time: '14:00', check_out_time: '11:00', late_check_out_time: '14:00',
	check_in: { en: 'Sat, Nov 14, 2026', de: 'Sa., 14. Nov. 2026', fr: 'sam. 14 nov. 2026' },
	check_out: { en: 'Tue, Nov 17, 2026', de: 'Di., 17. Nov. 2026', fr: 'mar. 17 nov. 2026' },
	day: { en: 'Sun, Nov 15, 2026', de: 'So., 15. Nov. 2026', fr: 'dim. 15 nov. 2026' },
	list: { en: '10:00 Thai massage, 60 min', de: '10:00 Thai-Massage, 60 Min.', fr: '10:00 Massage thaï, 60 min' },
	address: '1 Sample Road, Koh Samui', contact: 'stay@example.com',
};
