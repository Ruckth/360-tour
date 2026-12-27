import { handoffAcceptedReply } from './handoffCopy';
export const locales = ['en','th','zh-CN','ja','ko','fr','de','es','ru','it','hi'] as const;
type Locale = typeof locales[number];
const defaultLocale = 'en';
const isLocale = (value: string): value is Locale => (locales as readonly string[]).includes(value);
const unknownCopy: Record<string, string> = {
  en: "I do not have verified information about that yet. Please contact the host here for help.",
  th: "ยังไม่มีข้อมูลที่ยืนยันแล้วเกี่ยวกับเรื่องนี้ กรุณาติดต่อเจ้าของที่พักในแชตนี้เพื่อขอความช่วยเหลือ",
  ko: "아직 확인된 정보가 없습니다. 이 채팅에서 호스트에게 문의해 주세요.",
  "zh-CN": "目前没有经过确认的信息。请在此聊天中联系房东。",
  ja: "確認済みの情報がありません。このチャットでホストにお問い合わせください。",
  fr: "Je n’ai pas encore d’information vérifiée. Veuillez contacter l’hôte ici.",
  de: "Dazu habe ich noch keine bestätigten Informationen. Bitte kontaktieren Sie hier den Gastgeber.",
  es: "Aún no tengo información verificada. Contacta con el anfitrión aquí.",
  ru: "Подтверждённой информации пока нет. Свяжитесь с хозяином здесь.",
  it: "Non ho ancora informazioni verificate. Contatta qui il proprietario.",
  hi: "अभी सत्यापित जानकारी नहीं है। कृपया इस चैट में मेज़बान से संपर्क करें।",
};

// First sentence only: an accepted handoff follows it with the neutral handoff acknowledgement.
const unknownMissingCopy: Record<string, string> = {
  en: "I do not have verified information about that yet.",
  th: "ยังไม่มีข้อมูลที่ยืนยันแล้วเกี่ยวกับเรื่องนี้",
  ko: "아직 확인된 정보가 없습니다.",
  "zh-CN": "目前没有经过确认的信息。",
  ja: "確認済みの情報がありません。",
  fr: "Je n’ai pas encore d’information vérifiée.",
  de: "Dazu habe ich noch keine bestätigten Informationen.",
  es: "Aún no tengo información verificada.",
  ru: "Подтверждённой информации пока нет.",
  it: "Non ho ancora informazioni verificate.",
  hi: "अभी सत्यापित जानकारी नहीं है।",
};

/** Missing facts plus the accepted-handoff acknowledgement; use only after the handoff was recorded. */
export function unknownHandoffReply(message: string, locale: string | undefined, staffReplyHours: number) {
  const resolved = locale ?? detectReplyLocale(message);
  const missing = (resolved && unknownMissingCopy[resolved]) || unknownMissingCopy.en;
  return `${missing} ${handoffAcceptedReply(resolved, staffReplyHours)}`;
}

export function unknownReply(locale?: string | null) {
  const reply = locale ? unknownCopy[locale] : undefined;
  return typeof reply === "string" ? reply : unknownCopy.en;
}

export function detectReplyLocale(text?: string) {
  const clean = text?.trim();
  if (!clean) return undefined;

  if (/[\u0E00-\u0E7F]/u.test(clean)) return "th";
  if (/[ऀ-ॿ]/u.test(clean)) return "hi";
  if (/[А-Яа-яЁё]/u.test(clean)) return "ru";
  if (/[가-힣]/u.test(clean)) return "ko";
  if (/[ぁ-ゟ゠-ヿ]/u.test(clean)) return "ja";
  if (/\p{Script=Han}/u.test(clean)) return "zh-CN";

  const normalized = clean.normalize("NFKC").toLowerCase();
  const realityLanguage = realityGuardrailPatterns.find(candidate => candidate.patterns.some(pattern => pattern.test(normalized)))?.locale;
  if (realityLanguage) return realityLanguage;
  if (/\b(?:voir|visite)\b/u.test(normalized)) return 'fr';
  if (/\b(?:ansehen|kontakt)\b/u.test(normalized)) return 'de';
  if (/\bvedi\b/u.test(normalized)) return 'it';
  if (
    /[ñáéíóúü¿¡]/u.test(normalized) ||
    /\b(precio|precios|disponibilidad|reservar|cuanto|cuesta|anfitrion)\b/u.test(
      normalized,
    )
  ) {
    return "es";
  }
  if (
    /[àâçéèêëîïôûùüÿœ]/u.test(normalized) ||
    /\b(prix|disponibilites|reservation|combien|hote|annulation)\b/u.test(
      normalized,
    )
  ) {
    return "fr";
  }
  if (
    /[äöüß]/u.test(normalized) ||
    /\b(preis|preise|verfuegbarkeit|verfügbarkeit|buchen|kostet|wieviel|stornierung)\b/u.test(
      normalized,
    )
  ) {
    return "de";
  }
  if (
    /\b(prezzo|prezzi|disponibilita|disponibilità|prenotazione|quanto costa|cancellazione)\b/u.test(
      normalized,
    )
  ) {
    return "it";
  }

  return "en";
}

/**
 * LINE presentation helpers. Saved and coded answers are retired: every typed question goes to the
 * shared concierge (convex/concierge/runTurn.ts). A tapped menu question may be answered from current
 * villa records and Settings without the AI (./quickAnswers); every other postback is a concierge turn. What remains
 * here is policy-free presentation copy: the quick-reply menu, the follow greeting, and the
 * timeout/unknown fallbacks. Nothing here may state prices, discounts, cancellation, pickup or
 * other business policies; those come from current records through the concierge's tools.
 */

export type LineIntent =
  | "availability"
  | "pricing"
  | "direct_booking"
  | "villa_details"
  | "tour"
  | "contact"
  | "airport"
  | "cancellation"
  | "location"
  | "amenities"
  | "welcome";

export type LineQuickReplyItem = {
  type: "action";
  action: {
    type: "postback";
    label: string;
    data: string;
    displayText: string;
  };
};

export type QuickAnswerLocale = Locale;

type QuickReplyIntent = "availability" | "pricing" | "tour" | "contact";

type LocalizedCopy = {
  quickReplyLabels: Record<QuickReplyIntent, string>;
  welcome: string;
  timeout: string;
  unknown: string;
};

const quickReplyIntents = [
  "availability",
  "pricing",
  "tour",
  "contact",
] satisfies QuickReplyIntent[];

const localeCopy: Record<QuickAnswerLocale, LocalizedCopy> = {
  en: {
    quickReplyLabels: {
      availability: "Check dates",
      pricing: "See prices",
      tour: "View 360 tour",
      contact: "Contact host",
    },
    welcome:
      "Thanks for adding Auralis Cove Retreat. I can help with availability, prices, 360 tours, and direct booking. Tap a quick option or send your question here.",
    timeout:
      "I'm checking that for you, but the concierge is taking longer than usual. Please send your villa, dates, and guest count here and the host can help confirm.",
    unknown:
      "I'm not fully sure about that yet. I'll ask the team and get back to you shortly.",
  },
  th: {
    quickReplyLabels: {
      availability: "เช็ควันที่",
      pricing: "ดูราคา",
      tour: "ดูทัวร์ 360",
      contact: "ติดต่อโฮสต์",
    },
    welcome:
      "ขอบคุณที่เพิ่ม Auralis Cove Retreat ครับ ผมช่วยดูห้องว่าง ราคา ทัวร์ 360 และการจองตรงได้เลย ส่งคำถามมาได้ครับ",
    timeout:
      "ผมกำลังเช็คให้อยู่ครับ แต่ระบบใช้เวลานานกว่าปกติ ส่งชื่อวิลล่า วันที่เข้าพัก และจำนวนผู้เข้าพักมาได้เลย เดี๋ยวโฮสต์ช่วยยืนยันให้ครับ",
    unknown:
      "ผมยังไม่มั่นใจคำตอบนี้ครับ เดี๋ยวผมถามทีมงานให้แล้วจะติดต่อกลับไปโดยเร็ว",
  },
  "zh-CN": {
    quickReplyLabels: {
      availability: "查看日期",
      pricing: "查看价格",
      tour: "查看 360 导览",
      contact: "联系房东",
    },
    welcome:
      "感谢添加 Auralis Cove Retreat。我可以帮您查询空房、价格、360 导览和直接预订。请选择快捷选项或直接发送问题。",
    timeout:
      "我正在为您查询，但礼宾系统响应比平时慢。请把别墅、日期和入住人数发来，房东会帮您确认。",
    unknown:
      "我暂时还不能确定答案。我会询问团队，并尽快回复您。",
  },
  ja: {
    quickReplyLabels: {
      availability: "日程を確認",
      pricing: "料金を見る",
      tour: "360ツアーを見る",
      contact: "ホストに連絡",
    },
    welcome:
      "Auralis Cove Retreat を追加していただきありがとうございます。空室、料金、360ツアー、直接予約についてお手伝いできます。クイック項目を選ぶか、そのまま質問を送ってください。",
    timeout:
      "確認中ですが、コンシェルジュの応答に通常より時間がかかっています。ヴィラ名、日程、人数を送っていただければ、ホストが確認します。",
    unknown:
      "この回答はまだ確実ではありません。チームに確認して、できるだけ早く返信します。",
  },
  ko: {
    quickReplyLabels: {
      availability: "날짜 확인",
      pricing: "가격 보기",
      tour: "360 투어 보기",
      contact: "호스트 문의",
    },
    welcome:
      "Auralis Cove Retreat를 추가해 주셔서 감사합니다. 예약 가능 여부, 가격, 360 투어, 직접 예약을 도와드릴 수 있습니다. 빠른 옵션을 누르거나 질문을 보내주세요.",
    timeout:
      "확인 중이지만 컨시어지 응답이 평소보다 오래 걸리고 있습니다. 빌라, 날짜, 인원수를 보내주시면 호스트가 확인해 드립니다.",
    unknown:
      "아직 정확한 답변을 확신하기 어렵습니다. 팀에 확인한 뒤 곧 다시 안내드리겠습니다.",
  },
  fr: {
    quickReplyLabels: {
      availability: "Voir les dates",
      pricing: "Voir les prix",
      tour: "Voir la visite 360",
      contact: "Contacter l'hote",
    },
    welcome:
      "Merci d'avoir ajoute Auralis Cove Retreat. Je peux vous aider avec les disponibilites, les prix, les visites 360 et la reservation directe. Choisissez une option rapide ou envoyez votre question ici.",
    timeout:
      "Je verifie pour vous, mais le concierge prend plus de temps que d'habitude. Envoyez la villa, les dates et le nombre de voyageurs, et l'hote pourra confirmer.",
    unknown:
      "Je ne suis pas encore totalement certain de la reponse. Je vais demander a l'equipe et revenir vers vous rapidement.",
  },
  de: {
    quickReplyLabels: {
      availability: "Daten pruefen",
      pricing: "Preise ansehen",
      tour: "360-Tour ansehen",
      contact: "Host kontaktieren",
    },
    welcome:
      "Danke, dass Sie Auralis Cove Retreat hinzugefuegt haben. Ich helfe bei Verfuegbarkeit, Preisen, 360-Touren und Direktbuchung. Waehlen Sie eine Schnelloption oder senden Sie Ihre Frage.",
    timeout:
      "Ich pruefe das gerade, aber der Concierge braucht laenger als sonst. Senden Sie bitte Villa, Daten und Gaestezahl, dann kann der Host bestaetigen.",
    unknown:
      "Ich bin mir bei dieser Antwort noch nicht ganz sicher. Ich frage das Team und melde mich schnell wieder.",
  },
  es: {
    quickReplyLabels: {
      availability: "Ver fechas",
      pricing: "Ver precios",
      tour: "Ver tour 360",
      contact: "Contactar anfitrion",
    },
    welcome:
      "Gracias por agregar Auralis Cove Retreat. Puedo ayudar con disponibilidad, precios, tours 360 y reserva directa. Toque una opcion rapida o envie su pregunta aqui.",
    timeout:
      "Estoy revisandolo, pero el concierge tarda mas de lo habitual. Envie la villa, fechas y numero de huespedes para que el anfitrion confirme.",
    unknown:
      "Todavia no estoy completamente seguro de esa respuesta. Consultare al equipo y le respondere pronto.",
  },
  ru: {
    quickReplyLabels: {
      availability: "Проверить даты",
      pricing: "Посмотреть цены",
      tour: "Смотреть 360-тур",
      contact: "Связаться с хостом",
    },
    welcome:
      "Спасибо, что добавили Auralis Cove Retreat. Я помогу с доступностью, ценами, 360-турами и прямым бронированием. Выберите быстрый вариант или отправьте вопрос.",
    timeout:
      "Я проверяю информацию, но консьерж отвечает дольше обычного. Отправьте виллу, даты и число гостей, и хост поможет подтвердить.",
    unknown:
      "Я пока не полностью уверен в ответе. Я уточню у команды и скоро вернусь с ответом.",
  },
  it: {
    quickReplyLabels: {
      availability: "Controlla date",
      pricing: "Vedi prezzi",
      tour: "Vedi tour 360",
      contact: "Contatta host",
    },
    welcome:
      "Grazie per aver aggiunto Auralis Cove Retreat. Posso aiutarti con disponibilita, prezzi, tour 360 e prenotazione diretta. Tocca un'opzione rapida o invia la tua domanda qui.",
    timeout:
      "Sto controllando, ma il concierge sta impiegando piu tempo del solito. Invia villa, date e numero di ospiti e l'host potra confermare.",
    unknown:
      "Non sono ancora completamente sicuro della risposta. Chiedero al team e ti rispondero a breve.",
  },
  hi: {
    quickReplyLabels: {
      availability: "तारीखें देखें",
      pricing: "कीमत देखें",
      tour: "360 टूर देखें",
      contact: "होस्ट से संपर्क",
    },
    welcome:
      "Auralis Cove Retreat जोड़ने के लिए धन्यवाद। मैं उपलब्धता, कीमत, 360 टूर और सीधी बुकिंग में मदद कर सकता हूं। कोई quick option चुनें या अपना सवाल भेजें।",
    timeout:
      "मैं आपके लिए जांच रहा हूं, लेकिन concierge सामान्य से ज्यादा समय ले रहा है। कृपया विला, तारीखें और मेहमानों की संख्या भेजें, होस्ट पुष्टि कर देगा।",
    unknown:
      "मैं अभी इस जवाब को लेकर पूरी तरह निश्चित नहीं हूं। मैं टीम से पूछकर जल्द आपको बताऊंगा।",
  },
};

export function normalizeQuickAnswerLocale(locale?: string | null): QuickAnswerLocale {
  return locale && isLocale(locale) ? locale : defaultLocale;
}

export function detectQuickAnswerLocale(text?: string): QuickAnswerLocale | undefined {
 const clean = text?.trim();
 if (!clean) return undefined;
 return detectReplyLocale(clean);
}

export function parseLineLocaleFromPostback(data?: string) {
  if (!data?.trim()) return undefined;
  const params = new URLSearchParams(data);
  const locale = params.get("locale");
  return locale && isLocale(locale) ? locale : undefined;
}

export function localizedTimeoutFallbackReply(locale?: string | null) {
  return localeCopy[normalizeQuickAnswerLocale(locale)].timeout;
}

export function localizedUnknownFallbackReply(locale?: string | null) { return unknownReply(normalizeQuickAnswerLocale(locale)); }

export function localizedGreetingReply(locale?: string | null) {
  return localeCopy[normalizeQuickAnswerLocale(locale)].welcome;
}

export function normalizeLineQuestion(text: string) {
  return text
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[?.!。！？¿¡؟।]+$/u, "")
    .toLocaleLowerCase();
}

export function buildLineQuickReplyItems(locale?: string | null): LineQuickReplyItem[] {
  const normalizedLocale = normalizeQuickAnswerLocale(locale);
  const labels = localeCopy[normalizedLocale].quickReplyLabels;

  return quickReplyIntents.map((intent) => {
    const label = labels[intent];
    return {
      type: "action",
      action: {
        type: "postback",
        label,
        data: new URLSearchParams({ intent, locale: normalizedLocale }).toString(),
        displayText: label,
      },
    };
  });
}

export function parseLineIntentFromPostback(data?: string) {
  if (!data?.trim()) return null;
  const params = new URLSearchParams(data);
  const intent = params.get("intent");
  return isLineIntent(intent) ? intent : null;
}

const POSTBACK_QUESTIONS: Record<Exclude<LineIntent, QuickReplyIntent | "welcome">, string> = {
  direct_booking: "What are the benefits of booking direct?",
  villa_details: "Which villas do you have?",
  airport: "Do you offer airport pickup?",
  cancellation: "What is the cancellation policy?",
  location: "Where are you located?",
  amenities: "What amenities do the villas have?",
};

/**
 * A LINE postback becomes the ordinary question the guest saw themselves send (its displayText),
 * so it is answered by the same concierge as typed text. No fixed answer is attached.
 */
export function questionFromLinePostback(data?: string): string | undefined {
  const intent = parseLineIntentFromPostback(data);
  if (!intent || intent === "welcome") return undefined;
  const locale = normalizeQuickAnswerLocale(parseLineLocaleFromPostback(data));
  if ((quickReplyIntents as readonly string[]).includes(intent)) {
    return localeCopy[locale].quickReplyLabels[intent as QuickReplyIntent];
  }
  return POSTBACK_QUESTIONS[intent as keyof typeof POSTBACK_QUESTIONS];
}

function isLineIntent(value: string | null): value is LineIntent {
  return (
    value === "availability" ||
    value === "pricing" ||
    value === "direct_booking" ||
    value === "villa_details" ||
    value === "tour" ||
    value === "contact" ||
    value === "airport" ||
    value === "cancellation" ||
    value === "location" ||
    value === "amenities" ||
    value === "welcome"
  );
}

function normalizeSiteUrl(siteUrl?: string) {
	const trimmed = siteUrl?.trim().replace(/\/+$/, '');
	if (!trimmed) return undefined;

	try {
		return new URL(trimmed).origin;
	} catch {
		return trimmed;
	}
}



/** Words that tell the guest's language where the script does not. Whether they ask if the resort is real is `realityQuestionLocale`. */
const realityGuardrailPatterns: Array<{
	locale: RealityLocale;
	patterns: RegExp[];
}> = [
	{
		locale: 'fr',
		patterns: [/\b(réel|réelle|vrai|vraie|existe|arnaque|faux|fausse|authentique|légitime)\b/u]
	},
	{
		locale: 'es',
		patterns: [
			/\b(existe|estafa|falso|falsa|auténtico|auténtica|legítimo|legítima|verdadero|verdadera)\b/u,
			/\b(es|esto|lugar|sitio)\b.*\breal\b/u,
			/\breal\b.*\b(es|esto|lugar|sitio)\b/u
		]
	},
	{
		locale: 'it',
		patterns: [
			/\b(esiste|truffa|falso|falsa|autentico|autentica|legittimo|legittima|vero|vera)\b/u,
			/(?:^|\s)(è|e|questo|questa|posto|sito)(?:\s|$).*\breale?\b/u,
			/\breale?\b.*(?:^|\s)(è|e|questo|questa|posto|sito)(?:\s|$)/u
		]
	},
	{
		locale: 'de',
		patterns: [
			/\b(echt\w*|wirklich|existiert|betrug|legitim)\b/u,
			/\b(ist|das|seite)\b.*\breal\b/u,
			/\breal\b.*\b(ist|das|seite)\b/u
		]
	},
	{
		locale: 'en',
		patterns: [
			/\b(is|this|it|place|resort|villa|property|business|site)\b.*\b(real|legit|genuine|exist|exists|scam|fake|authentic|verified)\b/u,
			/\b(real|legit|genuine|authentic|verified)\b.*\b(place|resort|villa|property|business|site)\b/u,
			/\b(scam|fake|legit|genuine|authentic|verified)\b/u
		]
	}
];

const realityDisclosureByLocale: Record<RealityLocale, (linkText: string) => string> = {
	en: (linkText) =>
		`Auralis Cove Retreat is presented here as a demo/preview experience for booking and 360° villa tours, so I should not claim it is a real-world verified resort from this chat. I can still help you explore the demo villas, pricing, availability, and tour links${linkText}.`,
	th: (linkText) =>
		`Auralis Cove Retreat ในเว็บไซต์นี้เป็นประสบการณ์เดโม/พรีวิวสำหรับการจองและทัวร์ 360° จึงไม่ควรยืนยันว่าเป็นรีสอร์ตจริงจากแชทนี้ได้ครับ ผมช่วยดูข้อมูลเดโมวิลล่า ราคา ห้องว่าง และลิงก์ทัวร์ให้ได้${linkText}`,
	'zh-CN': (linkText) =>
		`Auralis Cove Retreat 在这里是一个用于预订和 360° 别墅导览的演示/预览体验，所以我不能在聊天中声称它是经过现实世界独立验证的度假村。我仍然可以帮您了解演示别墅、价格、可订情况和 360° 导览链接${linkText}。`,
	ja: (linkText) =>
		`Auralis Cove Retreat は、このサイトでは予約と360°ヴィラツアー用のデモ/プレビュー体験として表示されています。そのため、このチャットで実在確認済みのリゾートだとは断言できません。デモヴィラ、料金、空室状況、360°ツアーリンクの案内はできます${linkText}。`,
	ko: (linkText) =>
		`Auralis Cove Retreat는 이 사이트에서 예약과 360° 빌라 투어를 위한 데모/미리보기 경험으로 제공됩니다. 따라서 이 채팅에서 실제로 독립 검증된 리조트라고 말할 수는 없습니다. 대신 데모 빌라, 가격, 예약 가능 여부, 360° 투어 링크는 도와드릴 수 있습니다${linkText}.`,
	fr: (linkText) =>
		`Auralis Cove Retreat est présenté ici comme une expérience de démonstration/aperçu pour la réservation et les visites de villas à 360°. Je ne dois donc pas affirmer dans ce chat qu'il s'agit d'un resort vérifié dans le monde réel. Je peux toutefois vous aider avec les villas de démonstration, les prix, les disponibilités et les liens de visite 360°${linkText}.`,
	de: (linkText) =>
		`Auralis Cove Retreat wird hier als Demo-/Vorschau-Erlebnis für Buchungen und 360°-Villentouren präsentiert. Deshalb sollte ich in diesem Chat nicht behaupten, dass es ein real verifiziertes Resort ist. Ich kann Ihnen aber mit den Demo-Villen, Preisen, Verfügbarkeit und 360°-Tour-Links helfen${linkText}.`,
	es: (linkText) =>
		`Auralis Cove Retreat se presenta aquí como una experiencia demo/vista previa para reservas y tours de villas en 360°. Por eso no debo afirmar en este chat que sea un resort verificado en el mundo real. Sí puedo ayudarle con las villas demo, precios, disponibilidad y enlaces al tour 360°${linkText}.`,
	ru: (linkText) =>
		`Auralis Cove Retreat здесь представлен как демо/предпросмотр для бронирования и 360°-туров по виллам. Поэтому в этом чате я не должен утверждать, что это независимо проверенный реальный курорт. Я могу помочь с демо-виллами, ценами, доступностью и ссылками на 360°-тур${linkText}.`,
	it: (linkText) =>
		`Auralis Cove Retreat qui è presentato come esperienza demo/anteprima per prenotazioni e tour delle ville a 360°. Per questo non devo affermare in chat che sia un resort verificato nel mondo reale. Posso comunque aiutarti con le ville demo, i prezzi, la disponibilità e i link ai tour 360°${linkText}.`,
	hi: (linkText) =>
		`Auralis Cove Retreat यहां booking और 360° villa tours के लिए demo/preview experience के रूप में दिखाया गया है, इसलिए मैं इस chat में यह दावा नहीं कर सकता कि यह real-world verified resort है। मैं फिर भी demo villas, pricing, availability और 360° tour links में मदद कर सकता हूं${linkText}.`
};

/**
 * Live mode (W11 siteMode): the resort's own booking site, in the guest's language. It says whose site
 * this is and never claims anyone independently verified, rated or certified the resort.
 */
const liveRealityByLocale: Record<RealityLocale, (name: string, linkText: string) => string> = {
	en: (name, linkText) => `This is ${name}'s own booking site, so you book directly with the resort here. I can help with villas, prices, availability and the 360° tour${linkText}.`,
	th: (name, linkText) => `นี่คือเว็บไซต์จองของ ${name} เอง คุณจองกับรีสอร์ตได้โดยตรงที่นี่ ผมช่วยเรื่องวิลล่า ราคา ห้องว่าง และทัวร์ 360° ได้ครับ${linkText}`,
	'zh-CN': (name, linkText) => `这是 ${name} 自己的预订网站，您可以在这里直接向度假村预订。我可以帮您了解别墅、价格、可订情况和 360° 导览${linkText}。`,
	ja: (name, linkText) => `こちらは ${name} 自身の予約サイトで、リゾートに直接ご予約いただけます。ヴィラ、料金、空室状況、360°ツアーのご案内ができます${linkText}。`,
	ko: (name, linkText) => `이곳은 ${name}의 자체 예약 사이트로, 리조트에 직접 예약하실 수 있습니다. 빌라, 가격, 예약 가능 여부, 360° 투어를 도와드릴 수 있습니다${linkText}.`,
	fr: (name, linkText) => `Ceci est le site de réservation de ${name} : vous réservez directement auprès du resort. Je peux vous aider pour les villas, les prix, les disponibilités et la visite à 360°${linkText}.`,
	de: (name, linkText) => `Dies ist die eigene Buchungsseite von ${name}: Sie buchen hier direkt beim Resort. Ich helfe Ihnen gern mit Villen, Preisen, Verfügbarkeit und der 360°-Tour${linkText}.`,
	es: (name, linkText) => `Este es el sitio de reservas propio de ${name}: aquí reserva directamente con el resort. Puedo ayudarle con las villas, los precios, la disponibilidad y el tour 360°${linkText}.`,
	ru: (name, linkText) => `Это собственный сайт бронирования ${name}: здесь вы бронируете напрямую у курорта. Я могу помочь с виллами, ценами, наличием мест и 360°-туром${linkText}.`,
	it: (name, linkText) => `Questo è il sito di prenotazione di ${name}: qui prenoti direttamente con il resort. Posso aiutarti con ville, prezzi, disponibilità e tour a 360°${linkText}.`,
	hi: (name, linkText) => `यह ${name} की अपनी बुकिंग साइट है, यहाँ आप सीधे रिज़ॉर्ट से बुक करते हैं। मैं विला, कीमतों, उपलब्धता और 360° टूर में मदद कर सकता हूँ${linkText}।`,
};

/**
 * The answer to "is this resort real?": in demo mode (the default) the demonstration disclosure; with
 * `liveBusinessName` (live mode) the resort's own booking site. Null for other messages.
 */
export function getResortRealityDisclosure(message: string, siteUrl?: string, liveBusinessName?: string) {
	const asked = realityQuestionLocale(message);
	if (!asked) return null;
	// Short questions ("Es un fraude?") can hold no other sign of their language.
	const detected = detectReplyLocale(message) ?? 'en';
	const locale = detected === 'en' && !/\b(?:is|are|the|this|that|you|your|do|does|it|can|what|how|real|fake|scam|legit)\b/iu.test(message) ? asked : detected;

	const normalizedSiteUrl = normalizeSiteUrl(siteUrl);
	const linkText = normalizedSiteUrl ? ` ${normalizedSiteUrl}` : '';

	return liveBusinessName ? liveRealityByLocale[locale](liveBusinessName, linkText) : realityDisclosureByLocale[locale](linkText);
}

export function getUnknownFallbackResponse(message: string, locale?: string) {
  return unknownReply(locale ?? detectReplyLocale(message));
}


import type { EffectiveSettings } from './siteSettings';
import { RESORT_TIME_ZONE } from './time';
import { APPOINTMENT_HOLD_MS } from './serviceRange';
import { realityQuestionLocale, type RealityLocale } from './guestIntent';

export function replyLocale(message: string): 'en' | 'th' | 'ko' {
	const locale = detectReplyLocale(message);
 return locale === 'th' || locale === 'ko' ? locale : 'en';
}

export function requiresLiveFacts(message: string) {
	return /\b(price|pricing|cost|rates?|nightly|discount|guests?|cancellation|refund|policy|availability|available|book|booking|reservation|cancel|check[ -]?in|check[ -]?out|services?|spa|massage|duration|capacity|bedrooms?|bathrooms?)\b|฿|THB|ราคา|ส่วนลด|ว่าง|จอง|ยกเลิก|บริการ|นวด|จำนวนห้อง|เช(?:็|้)ก(?:อิน|เอา(?:ต์|ท์))|요금|가격|예약|취소|서비스|마사지|체크인|체크아웃/iu.test(message);
}

export function isCheckTimeQuestion(message: string) {
	if (!/check[ -]?(?:in|out)|เช(?:็|้)ก(?:อิน|เอา(?:ต์|ท์))|체크인|체크아웃/iu.test(message)) return false;
	const remaining = message.toLowerCase()
		.replace(/check[ -]?(?:in|out)/gu, '')
		.replace(/\b(?:what|which|when|time|times|is|are|the|your|and|please|tell|me|can|you)\b/gu, '')
		.replace(/เช(?:็|้)ก(?:อิน|เอา(?:ต์|ท์))|เวลา|กี่โมง|เมื่อไหร่|ครับ|ค่ะ|คะ|และ|ได้|ตอน|체크아웃|체크인|알려주세요|인가요|시간|몇|시|은|는|과|와|하고/gu, '')
		.replace(/[\s?!.\/,;&-]/gu, '');
	return remaining.length === 0;
}

export function checkTimeReply(message: string, settings: EffectiveSettings, requestedLocale?: string) {
	if (!isCheckTimeQuestion(message)) return null;
	const locale = requestedLocale ?? replyLocale(message);
	// The booking engine's resort clock (shared/time), the same as the Terms, never the editable Settings zone.
	if (locale === 'th') return `เช็กอินตั้งแต่ ${settings.checkInTime} น. และเช็กเอาต์ภายใน ${settings.checkOutTime} น. ตามเวลา ${RESORT_TIME_ZONE} ครับ`;
	if (locale === 'ko') return `체크인은 ${settings.checkInTime}부터, 체크아웃은 ${settings.checkOutTime}까지입니다. 시간대는 ${RESORT_TIME_ZONE}입니다.`;
	return `Check-in is from ${settings.checkInTime}; check-out is by ${settings.checkOutTime} (${RESORT_TIME_ZONE}).`;
}

export function capabilityReply(message: string) {
	const locale = replyLocale(message);
	const asksForRules = /\b(?:polic(?:y|ies)|rules?|terms|fees?)\b|นโยบาย|เงื่อนไข|ค่าธรรมเนียม|정책|규정|수수료/iu.test(message);
	if (!asksForRules && /\breschedul|\bmove\b.{0,50}\b(?:booking|appointment|reservation)\b|เลื่อน(?:นัด|เวลา|วัน|จอง)|เปลี่ยน(?:วัน|เวลา).{0,30}(?:จอง|นัด)|예약.{0,30}변경|일정.{0,20}변경/iu.test(message)) {
		return {
			en: 'I cannot reschedule an existing booking in chat yet. Your existing booking has not been changed. Please contact the host to arrange the change.',
			th: 'ตอนนี้ผมยังเลื่อนวันหรือเวลาของการจองเดิมในแชตไม่ได้ครับ การจองเดิมยังไม่ถูกเปลี่ยน กรุณาติดต่อเจ้าหน้าที่เพื่อจัดการเลื่อนนัดครับ',
			ko: '현재 채팅에서는 기존 예약의 일정을 변경할 수 없습니다. 기존 예약은 변경되지 않았습니다. 변경은 담당자에게 문의해 주세요.'
		}[locale];
	}
	if (/(?:write|generate|create|debug).{0,50}(?:python|javascript|script|(?<!(?:coupon|promo|discount|door|gate|wi-?fi|access|entry) )code)|(?:python|javascript).{0,30}(?:script|code)|(?:เขียน|สร้าง|แก้).{0,20}(?:โค้ด|โปรแกรม|สคริปต์)|(?:코드|스크립트).{0,20}(?:작성|만들)/iu.test(message)) {
		return {
			en: 'I can help with villas, services, pricing, availability, bookings, and tours. Which of those would you like help with?',
			th: 'ผมช่วยเรื่องวิลล่า บริการ ราคา วันว่าง การจอง และทัวร์ได้ครับ ต้องการให้ช่วยเรื่องไหนครับ?',
			ko: '빌라, 서비스, 가격, 예약 가능 여부, 예약 및 투어를 도와드릴 수 있습니다. 어떤 도움이 필요하신가요?'
		}[locale];
	}
	return null;
}

export function isCancellationPolicyQuestion(message: string) {
	return /^(?:(?:what(?: is|'s)|tell me|explain)\s+)?(?:(?:the|your)\s+)?cancellation policy[\s?!.]*$|^(?:นโยบายยกเลิก|นโยบายการยกเลิก)(?:เป็นยังไง|คืออะไร|ครับ|ค่ะ|\s|[?!.])*$|^취소\s*정책(?:은|이|을|\s|무엇인가요|알려주세요|[?!.])*$/iu.test(message.trim());
}

/** The current policy, scoped to new bookings: a booking already made keeps the terms saved with it (get_my_bookings). */
export function cancellationPolicyReply(message: string, settings: EffectiveSettings) {
	if (!isCancellationPolicyQuestion(message)) return null;
	const locale = replyLocale(message);
	const policy = settings.cancellationPolicy.trim();
	if (!policy) return { en: 'Please ask the host for the current cancellation policy.', th: 'กรุณาสอบถามนโยบายยกเลิกล่าสุดกับเจ้าหน้าที่ครับ', ko: '현재 취소 정책은 담당자에게 문의해 주세요.' }[locale];
	return {
		en: `For new bookings: ${policy}\nA booking you already have keeps the terms saved when it was booked; ask me to look it up.`,
		th: `สำหรับการจองใหม่: ${policy}\nการจองที่มีอยู่แล้วใช้เงื่อนไขที่บันทึกไว้ตอนจอง ให้ผมค้นหาการจองนั้นได้ครับ`,
		ko: `새 예약 기준: ${policy}\n이미 하신 예약은 예약 당시 저장된 조건이 적용됩니다. 예약 조회를 요청해 주세요.`,
	}[locale];
}

export function toolFailureReply(message: string) {
	return {
		en: 'I could not verify the result of that request. Please check your booking status with the host before trying again.',
		th: 'ผมยังยืนยันผลคำขอนี้ไม่ได้ครับ กรุณาตรวจสถานะการจองกับเจ้าหน้าที่ก่อนลองอีกครั้งครับ',
		ko: '요청 결과를 확인할 수 없습니다. 다시 시도하기 전에 담당자에게 예약 상태를 확인해 주세요.'
	}[replyLocale(message)];
}

/**
 * A guest-facing chat price in major units, the way stay totals read: "฿1,450", or "฿2,594.50" with
 * satang; "-฿50" when negative. Another currency keeps its code ("USD 99.50"), so a non-baht villa is
 * never shown as baht. A missing currency means baht, the resort's only chat currency. A missing or
 * non-finite amount prints "—", like the web money format.
 */
export function chatMoney(amount: unknown, currency: unknown = 'THB'): string {
	const value = Number(amount);
	if (amount === null || amount === undefined || !Number.isFinite(value)) return '—';
	const satang = Math.round(Math.abs(value) * 100);
	const digits = (satang / 100).toLocaleString('en-US', { minimumFractionDigits: satang % 100 ? 2 : 0, maximumFractionDigits: 2 });
	const sign = value < 0 && satang > 0 ? '-' : '';
	const code = typeof currency === 'string' && currency.trim() ? currency.trim().toUpperCase() : 'THB';
	return code === 'THB' ? `${sign}฿${digits}` : `${sign}${code} ${digits}`;
}

function serviceDurationLabel(durationMin: unknown, locale: 'en' | 'th' | 'ko') {
	return typeof durationMin === 'number' ? `${durationMin} ${{ en: 'min', th: 'นาที', ko: '분' }[locale]}` : '';
}

type ServiceListItem = Record<string, unknown>;

function serviceListAmount(item: ServiceListItem) {
	return typeof item.minimum === 'number' && typeof item.maximum === 'number'
		? `${chatMoney(item.minimum, item.currency)}–${chatMoney(item.maximum, item.currency)}`
		: chatMoney(item.price, item.currency);
}

/** One line per family member's service, then the combined total and any deposit due now. */
function serviceListLines(result: Record<string, unknown>, locale: 'en' | 'th' | 'ko', booked: boolean) {
	const items = (Array.isArray(result.items) ? result.items : []) as ServiceListItem[];
	const lines = items.flatMap(item => {
		const duration = serviceDurationLabel(item.durationMin, locale);
		const details = [booked ? item.confirmationCode : undefined, item.guestName, `${item.service} · ${item.date} ${item.time}`, duration, item.staff, serviceListAmount(item)]
			.filter(part => typeof part === 'string' && part).join(' · ');
		const head = booked ? details : `${item.item}. ${details}`;
		const answers = Array.isArray(item.bookedQuestions) ? item.bookedQuestions as Array<{ label: string; value: string | number | boolean }> : [];
		const extras = booked
			? [item.paymentUrl]
			: [...(isRangedService(item) ? rangedServiceTerms(item, locale) : []), item.staffPreferenceIgnored, ...answers.map(({ label, value }) => `${label}: ${value}`), item.privateFollowUp];
		return [head, ...extras.filter((extra): extra is string => typeof extra === 'string' && Boolean(extra)).map(extra => `   ${extra}`)];
	});
	// With range-priced items the total covers only the fixed prices; say so rather than imply a grand total.
	const ranged = items.some(item => typeof item.minimum === 'number');
	const totalLabel = ranged ? { en: 'Fixed-price total', th: 'รวมบริการราคาคงที่', ko: '고정 요금 합계' } : { en: 'Total', th: 'รวม', ko: '합계' };
	if (typeof result.total === 'number') lines.push(`${totalLabel[locale]}: ${chatMoney(result.total, result.currency)}`);
	if (typeof result.dueNow === 'number') lines.push(`${{ en: 'Deposit due now', th: 'มัดจำที่ต้องชำระตอนนี้', ko: '지금 결제할 보증금' }[locale]}: ${chatMoney(result.dueNow, result.currency)}`);
	return lines;
}

const isRangedService = (item: ServiceListItem) => item.pricingMode === 'range' && typeof item.minimum === 'number' && typeof item.maximum === 'number';
const awaitsServiceDeposit = (item: ServiceListItem) => isRangedService(item) && item.status !== 'deposit_paid';

/** A range-priced service keeps its time only while the deposit hold runs (APPOINTMENT_HOLD_MS). */
function serviceHoldLine(locale: 'en' | 'th' | 'ko', link: boolean) {
	const minutes = APPOINTMENT_HOLD_MS / 60_000;
	return link
		? { en: `Pay the deposit within ${minutes} minutes to keep this time:`, th: `กรุณาชำระมัดจำภายใน ${minutes} นาทีเพื่อรักษาเวลานี้ไว้ครับ:`, ko: `이 시간을 유지하려면 ${minutes}분 안에 보증금을 결제해 주세요:` }[locale]
		: { en: `Pay the deposit within ${minutes} minutes to keep each time. The final price is set within the range shown.`, th: `กรุณาชำระมัดจำภายใน ${minutes} นาทีเพื่อรักษาเวลาไว้ครับ ราคาสุดท้ายจะอยู่ในช่วงที่แสดง`, ko: `시간을 유지하려면 ${minutes}분 안에 보증금을 결제해 주세요. 최종 요금은 표시된 범위 안에서 정해집니다.` }[locale];
}

/** What the final price depends on and the saved cancellation text, word for word from the tool result. */
function rangedServiceTerms(result: ServiceListItem, locale: 'en' | 'th' | 'ko') {
	const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';
	const cancellation = text(result.cancellationPolicy);
	return [text(result.conditions), cancellation && `${{ en: 'Cancellation policy', th: 'นโยบายการยกเลิก', ko: '취소 정책' }[locale]}: ${cancellation}`].filter(Boolean);
}

/** Range, deposit and terms of one range-priced service. */
function rangedServiceLines(result: ServiceListItem, locale: 'en' | 'th' | 'ko', booked: boolean) {
	const paid = booked && !awaitsServiceDeposit(result);
	const deposit = result.dueNow ?? result.deposit;
	return [
		`${{ en: 'Price range', th: 'ช่วงราคา', ko: '요금 범위' }[locale]}: ${serviceListAmount(result)}`,
		`${paid ? { en: 'Deposit received', th: 'ได้รับมัดจำแล้ว', ko: '보증금 결제 완료' }[locale] : { en: 'Deposit due now', th: 'มัดจำที่ต้องชำระตอนนี้', ko: '지금 결제할 보증금' }[locale]}: ${chatMoney(paid ? result.deposit ?? deposit : deposit, result.currency)}`,
		...rangedServiceTerms(result, locale),
	];
}

/** Only committed tool results may supply transaction acknowledgements. */
export function committedReply(name: string, result: Record<string, unknown>, message: string): string | null {
	if (result.error || result.ok === false) return null;
	const locale = replyLocale(message);
	if (name === 'confirm_booking' && typeof result.confirmationCode === 'string' && typeof result.total === 'number') {
		const title = { en: result.status === 'paid' ? 'Villa booking confirmed; payment received.' : 'Villa booking created; payment is pending.', th: result.status === 'paid' ? 'ยืนยันการจองวิลล่าแล้วครับ ชำระเงินแล้ว' : 'สร้างการจองวิลล่าแล้วครับ ยังรอชำระเงิน', ko: result.status === 'paid' ? '빌라 예약이 확정되었습니다. 결제가 완료되었습니다.' : '빌라 예약이 생성되었습니다. 결제 대기 중입니다.' }[locale];
		return `${title}\n${result.confirmationCode}\n${result.property} · ${result.checkIn} → ${result.checkOut}\n${result.guests} guests · ${result.nights} nights\n${chatMoney(result.total, result.currency)}\n${chatCouponSummary(result.coupon, result.currency, locale)}\n${typeof result.paymentUrl === 'string' ? result.paymentUrl : ''}`.trim();
	}
	if (name === 'confirm_service_booking' && Array.isArray(result.items) && result.items.length) {
		const awaiting = (result.items as ServiceListItem[]).some(awaitsServiceDeposit);
		const title = awaiting
			? { en: 'Service bookings created. Times with a deposit are held, not secured yet. Fixed-price services are paid at the resort.', th: 'สร้างการจองบริการแล้วครับ บริการที่ต้องมัดจำถูกกันเวลาไว้ แต่ยังไม่ยืนยันจนกว่าจะชำระมัดจำ บริการราคาคงที่ชำระเงินที่รีสอร์ต', ko: '서비스 예약이 생성되었습니다. 보증금이 필요한 시간은 임시로 보류 중이며 아직 확정되지 않았습니다. 고정 요금 서비스는 리조트에서 결제해 주세요.' }[locale]
			: { en: 'Service bookings confirmed. Fixed-price services are paid at the resort.', th: 'ยืนยันการจองบริการทั้งหมดแล้วครับ บริการราคาคงที่ชำระเงินที่รีสอร์ต', ko: '서비스 예약이 모두 확정되었습니다. 고정 요금 서비스는 리조트에서 결제해 주세요.' }[locale];
		return [title, ...serviceListLines(result, locale, true), ...(awaiting ? [serviceHoldLine(locale, false)] : [])].join('\n');
	}
	if (name === 'confirm_service_booking' && typeof result.confirmationCode === 'string' && isRangedService(result)) {
		const awaiting = awaitsServiceDeposit(result);
		const paymentUrl = awaiting && typeof result.paymentUrl === 'string' ? result.paymentUrl : null;
		const title = awaiting
			? { en: 'Your time is held, not secured yet: the deposit is due.', th: 'กันเวลาไว้ให้แล้วครับ แต่ยังไม่ยืนยันจนกว่าจะชำระมัดจำ', ko: '시간을 임시로 보류했습니다. 보증금을 결제해야 확정됩니다.' }[locale]
			: { en: 'Service booking confirmed; deposit received.', th: 'ยืนยันการจองบริการแล้วครับ ได้รับมัดจำแล้ว', ko: '서비스 예약이 확정되었습니다. 보증금이 결제되었습니다.' }[locale];
		return [title, result.confirmationCode, `${result.service} · ${result.date} ${result.time}`,
			[serviceDurationLabel(result.durationMin, locale), result.staff].filter(part => typeof part === 'string' && part).join(' · '),
			...rangedServiceLines(result, locale, true),
			...(awaiting ? [paymentUrl ? `${serviceHoldLine(locale, true)}\n${paymentUrl}` : serviceHoldLine(locale, false)] : [])].filter(Boolean).join('\n');
	}
	if (name === 'confirm_service_booking' && typeof result.confirmationCode === 'string') {
		const title = { en: 'Service booking confirmed. Payment is at the resort.', th: 'ยืนยันการจองบริการแล้วครับ ชำระเงินที่รีสอร์ต', ko: '서비스 예약이 확정되었습니다. 리조트에서 결제해 주세요.' }[locale];
		const duration = serviceDurationLabel(result.durationMin, locale);
		return `${title}\n${result.confirmationCode}\n${result.service} · ${result.date} ${result.time}\n${duration ? `${duration} · ` : ''}${result.staff}\n${chatMoney(result.price, result.currency)}`;
	}
	if (name === 'cancel_booking' && ['cancelled', 'already_cancelled'].includes(String(result.state))) {
		return `${{ en: 'Booking cancelled.', th: 'ยกเลิกการจองแล้วครับ', ko: '예약이 취소되었습니다.' }[locale]}\n${result.reference}`;
	}
	return null;
}

/**
 * The policy a villa proposal was prepared under (W11): the Settings cancellation text word for word
 * (or a referral when none is set) and how long a confirmed unpaid stay holds its dates. Absent on
 * summaries stored before W11; those are refreshed with these lines before a yes can book them.
 */
function proposalPolicyLines(result: Record<string, unknown>, locale: 'en' | 'th' | 'ko') {
	const lines: string[] = [];
	if (typeof result.cancellationPolicy === 'string' && result.cancellationPolicy.trim()) {
		lines.push(`${{ en: 'Cancellation policy', th: 'นโยบายการยกเลิก', ko: '취소 정책' }[locale]}: ${result.cancellationPolicy.trim()}`);
	} else if (result.cancellationPolicy === null) {
		lines.push({ en: 'No cancellation policy is set; please ask the host before you pay.', th: 'ยังไม่ได้กำหนดนโยบายการยกเลิก กรุณาสอบถามเจ้าหน้าที่ก่อนชำระเงินครับ', ko: '취소 정책이 정해져 있지 않습니다. 결제 전에 담당자에게 문의해 주세요.' }[locale]);
	}
	if (typeof result.unpaidHoldMinutes === 'number') {
		const minutes = result.unpaidHoldMinutes;
		lines.push({
			en: `After you confirm, we hold the dates for ${minutes} minutes while you pay.`,
			th: `หลังยืนยัน เราจะกันวันไว้ ${minutes} นาทีระหว่างรอชำระเงินครับ`,
			ko: `확인 후 결제하시는 동안 ${minutes}분간 날짜를 보류합니다.`,
		}[locale]);
	}
	return lines.map(line => `${line}\n`).join('');
}

export function proposalReply(name: string, result: Record<string, unknown>, message: string): string | null {
	if (result.error || result.ok === false) return null;
	const locale = replyLocale(message);
	const confirm = { en: 'Reply yes to confirm this summary.', th: 'ตอบ “ใช่” เพื่อยืนยันรายละเอียดนี้ครับ', ko: '이 내용을 확인하고 동의하시면 “네”라고 답해 주세요.' }[locale];
	if ((name === 'prepare_booking' || (name === 'confirm_booking' && result.needsReview === true)) && typeof result.total === 'number') {
		const title = result.needsReview
			? result.policyChanged
				? { en: 'Our booking terms changed. Review this new proposal; nothing is booked yet.', th: 'เงื่อนไขการจองเปลี่ยนแปลง กรุณาตรวจรายละเอียดใหม่ ยังไม่ได้สร้างการจองครับ', ko: '예약 조건이 변경되었습니다. 새 제안을 확인해 주세요. 아직 예약되지 않았습니다.' }[locale]
				: { en: 'The price or coupon changed. Review this new proposal; nothing is booked yet.', th: 'ราคาหรือคูปองเปลี่ยน กรุณาตรวจรายละเอียดใหม่ ยังไม่ได้สร้างการจองครับ', ko: '요금 또는 쿠폰이 변경되었습니다. 새 제안을 확인해 주세요. 아직 예약되지 않았습니다.' }[locale]
			: { en: 'Villa booking proposal — not booked yet.', th: 'รายละเอียดที่เตรียมไว้ ยังไม่ได้สร้างการจองวิลล่าครับ', ko: '빌라 예약 제안입니다. 아직 예약되지 않았습니다.' }[locale];
		return `${title}\n${result.property} · ${result.checkIn} → ${result.checkOut}\n${result.guests} guests · ${result.nights} nights\n${chatMoney(result.total, result.currency)}\n${chatCouponSummary(result.coupon, result.currency, locale)}\n${proposalPolicyLines(result, locale)}${typeof result.confirmUrl === 'string' ? `${{ en: 'Confirm & pay', th: 'ยืนยันและชำระเงิน', ko: '확인 및 결제' }[locale]}: ${result.confirmUrl}\n` : ''}${confirm}`;
	}
  if (name === 'preview_coupon' && typeof result.total === 'number') {
    return `${result.property} · ${result.checkIn} → ${result.checkOut}\n${chatCouponSummary(result.coupon, result.currency, locale)}\n${chatMoney(result.total, result.currency)}\n${typeof result.bookingUrl === 'string' ? result.bookingUrl : ''}\n${{ en: 'No booking or hold yet. Review the final price in checkout.', th: 'ยังไม่ได้จองหรือกันวัน กรุณาตรวจราคาสุดท้ายก่อนยืนยันครับ', ko: '아직 예약되지 않았습니다. 결제 단계에서 최종 요금을 확인해 주세요.' }[locale]}`;
  }
	if ((name === 'check_service_availability' || name === 'prepare_service_booking') && result.needsDuration === true && Array.isArray(result.options)) {
		const question = { en: 'Which duration would you like?', th: 'สะดวกเลือกบริการกี่นาทีครับ', ko: '어느 이용 시간을 원하시나요?' }[locale];
		const options = (result.options as Array<{ durationMin: number; price: number }>).map(({ durationMin, price }) =>
			`${serviceDurationLabel(durationMin, locale)} · ${chatMoney(price, result.currency)}`);
		return [result.service, ...options, question].join('\n');
	}
	if (name === 'prepare_service_booking' && Array.isArray(result.items)) {
		if (!result.items.length) return { en: 'The service list is now empty. Nothing was booked.', th: 'ไม่มีบริการในรายการแล้วครับ ยังไม่ได้จองอะไร', ko: '서비스 목록이 비었습니다. 예약된 것은 없습니다.' }[locale];
		const title = { en: 'Service booking proposal — not confirmed yet. One yes books all of these.', th: 'รายละเอียดที่เตรียมไว้ ยังไม่ได้ยืนยันการจองบริการครับ ตอบ “ใช่” ครั้งเดียวเพื่อจองทั้งหมด', ko: '서비스 예약 제안입니다. 아직 확정되지 않았습니다. 한 번의 “네”로 모두 예약됩니다.' }[locale];
		return [title, ...serviceListLines(result, locale, false), confirm].join('\n');
	}
	if (name === 'prepare_service_booking' && typeof result.price === 'number') {
		const title = { en: 'Service booking proposal — not confirmed yet.', th: 'รายละเอียดที่เตรียมไว้ ยังไม่ได้ยืนยันการจองบริการครับ', ko: '서비스 예약 제안입니다. 아직 확정되지 않았습니다.' }[locale];
		const answers = Array.isArray(result.bookedQuestions) ? result.bookedQuestions as Array<{ label: string; value: string | number | boolean }> : [];
		const options = [result.staffPreferenceIgnored, ...answers.map(({ label, value }) => `${label}: ${value}`), result.privateFollowUp].filter(item => typeof item === 'string');
		return [title, `${result.service} · ${result.date} ${result.time}`, `${serviceDurationLabel(result.durationMin, locale)} · ${result.staff}`,
			...(isRangedService(result)
				? [...rangedServiceLines(result, locale, false), { en: `After you confirm, we hold this time for ${APPOINTMENT_HOLD_MS / 60_000} minutes while you pay the deposit online.`, th: `หลังยืนยัน เราจะกันเวลานี้ไว้ ${APPOINTMENT_HOLD_MS / 60_000} นาทีระหว่างรอชำระมัดจำออนไลน์ครับ`, ko: `확인 후 온라인으로 보증금을 결제하시는 동안 ${APPOINTMENT_HOLD_MS / 60_000}분간 이 시간을 보류합니다.` }[locale]]
				: [chatMoney(result.price, result.currency)]), ...options, confirm].join('\n');
	}
	if (name === 'cancel_booking' && result.state === 'needs_confirmation') {
		const title = { en: 'Cancel this booking? It has not been cancelled yet.', th: 'ต้องการยกเลิกการจองนี้ใช่ไหมครับ ตอนนี้ยังไม่ได้ยกเลิก', ko: '이 예약을 취소할까요? 아직 취소되지 않았습니다.' }[locale];
		return `${title}\n${result.reference}\n${result.service ?? ''} ${result.date ?? result.checkIn ?? ''} ${result.time ?? result.checkOut ?? ''}\n${confirm}`;
	}
	return null;
}

/** What was paid, refunded and is still owed, when there is something to say. A cancelled booking owes nothing. */
function bookingMoneyParts(row: Record<string, unknown>, locale: 'en' | 'th' | 'ko'): string[] {
	const amount = (value: unknown, label: Record<'en' | 'th' | 'ko', string>) => typeof value === 'number' && value > 0 ? [`${label[locale]}: ${chatMoney(value, row.currency)}`] : [];
	return [
		...amount(row.amountPaid, { en: 'paid', th: 'ชำระแล้ว', ko: '결제 금액' }),
		...amount(row.amountRefunded, { en: 'refunded', th: 'คืนเงินแล้ว', ko: '환불 금액' }),
		...(row.status === 'cancelled' ? [] : amount(row.amountOwed, { en: 'still to pay', th: 'ยอดค้างชำระ', ko: '남은 금액' })),
		...(row.priceNotFinal === true && row.status !== 'cancelled' ? [{ en: 'final price not set yet', th: 'ยังไม่ได้กำหนดราคาสุดท้าย', ko: '최종 금액 미정' }[locale]] : []),
	];
}

/** Status words and references come directly from owned rows, never model prose. */
export function bookingStatusReply(result: Record<string, unknown>, message: string): string | null {
	if (result.error || result.ok === false || !Array.isArray(result.bookings) || !Array.isArray(result.services)) return null;
	const rows = [...result.bookings, ...result.services] as Record<string, unknown>[];
	const title = rows.length
		? { en: 'Your booking records:', th: 'รายการจองของคุณ:', ko: '예약 내역:' }[replyLocale(message)]
		: { en: 'No booking records were found for this guest.', th: 'ไม่พบรายการจองของผู้เข้าพักนี้ครับ', ko: '이 고객의 예약 내역이 없습니다.' }[replyLocale(message)];
	const locale = replyLocale(message);
	return [title, ...rows.map(row => [
		[row.reference, row.property ?? row.service, row.date ?? row.checkIn, row.time ?? row.checkOut, `status: ${row.status}`, ...(row.paymentStatus ? [`payment: ${row.paymentStatus}`] : []), ...(typeof row.total === 'number' ? [chatMoney(row.total, row.currency)] : []), ...bookingMoneyParts(row, locale), ...(typeof row.paymentUrl === 'string' ? [row.paymentUrl] : [])].join(' · '),
		savedTermsLine(row.cancellationTerms, locale),
	].filter(Boolean).join('\n'))].join('\n');
}

/**
 * A villa booking's own cancellation terms (W11 shared/guestPolicy `stayTerms`): the text saved with
 * it, never today's policy; a staff referral when none was set or the booking predates saved terms.
 */
function savedTermsLine(value: unknown, locale: 'en' | 'th' | 'ko'): string | null {
	if (!value || typeof value !== 'object') return null;
	const terms = value as { saved?: boolean; cancellationText?: string | null };
	if (terms.saved && terms.cancellationText) {
		return `${{ en: 'Cancellation terms for this booking', th: 'เงื่อนไขการยกเลิกของการจองนี้', ko: '이 예약의 취소 조건' }[locale]}: ${terms.cancellationText}`;
	}
	return terms.saved
		? { en: 'No cancellation terms were set when this was booked; please ask the host.', th: 'ไม่ได้กำหนดเงื่อนไขการยกเลิกไว้ตอนจอง กรุณาสอบถามเจ้าหน้าที่ครับ', ko: '예약 당시 정해진 취소 조건이 없습니다. 담당자에게 문의해 주세요.' }[locale]
		: { en: "This booking's cancellation terms can't be shown here; please ask the host.", th: 'ไม่สามารถแสดงเงื่อนไขการยกเลิกของการจองนี้ได้ กรุณาสอบถามเจ้าหน้าที่ครับ', ko: '이 예약의 취소 조건은 여기에서 표시할 수 없습니다. 담당자에게 문의해 주세요.' }[locale];
}


const COMPLETION_VERB = String.raw`(?:booked|confirmed|cancelled|canceled|rescheduled|refunded|created|made|reserved)`;
/** Honest English negatives such as "Nothing has been booked" or "the booking wasn't confirmed". */
const NEGATED_COMPLETION = new RegExp([
	String.raw`\b(?:nothing|none)\b(?:\s+(?:else|yet))?\s+(?:(?:has|have|is|was|were|will|had)\s+)?(?:(?:yet|been|be)\s+)*${COMPLETION_VERB}\b`,
	String.raw`\bno\s+(?:booking|reservation|appointment|payment|refund|cancellation|changes?)\s+(?:(?:has|have|is|was|were|will|had)\s+)?(?:(?:yet|been|be)\s+)*${COMPLETION_VERB}\b`,
	String.raw`\b(?:has|have|had|is|are|was|were|did|do|does)\s*(?:not|n['’]t)\s+(?:(?:yet|been|be|already)\s+)*${COMPLETION_VERB}\b`,
	String.raw`\b(?:isn|aren|wasn|weren|hasn|haven|hadn|didn|won)['’]t\s+(?:(?:yet|been|be|already)\s+)*${COMPLETION_VERB}\b`,
	String.raw`\b(?:not|never)\s+(?:(?:yet|been|be|already)\s+)*${COMPLETION_VERB}\b`
].join('|'), 'giu');

const COMPLETION_REVERSAL = /\b(?:except|besides|other\s+than|apart\s+from|aside\s+from|save\s+for|false|untrue|incorrect|wrong|not\s+true)\b/iu;

/** The guest's own booking, or something "we" did: never read as "those dates are taken". */
const OWN_TRANSACTION = /\b(?:your|yours|you['’](?:re|ve)|you\s+(?:are|have)|for\s+you|I|we|I['’]ve|we['’]ve|(?:booked|reserved)\s+instead|as\s+(?:you\s+)?(?:asked|requested|wanted|agreed|discussed)|all\s+set|congratulations|(?:good|great)\s+news)\b|คุณ|ท่าน(?!อื่น)|ลูกค้า(?=ของเรา)|ให้แล้ว|เรียบร้อย|สำเร็จ|ยืนยัน|ตามที่|ตามคำขอ|고객님|회원님|귀하|확정|성공|대로/iu;
const TAKEN_EN = /\b(?:is|are|was|were|has|have|been|get|gets)\s+(?:(?:already|fully|completely|all|currently|unfortunately|been)\s+)*(?:booked|reserved)\b/iu;
/** Next to "booked", so a "sorry" or "other dates" elsewhere in the reply cannot excuse a false "it's booked". */
const TAKEN_CUE_EN = /\b(?:already|fully|completely)\s+(?:been\s+)?(?:booked|reserved)\b|\b(?:booked|reserved)\s+(?:up|out)\b|\b(?:unfortunately|sorry),?\s+(?!for\b|about\b|to\b)(?:(?!\b(?:so|as|since|because|therefore|now)\b)[^,:—–]){0,60}\b(?:booked|reserved)\b|\b(?:booked|reserved)(?:\s+(?:for|on|from)\s+[^,]{1,40})?,?\s+(?:so\s+)?(?:it\s+is|it['’]s|they\s+are|they['’]re)\s+(?:unavailable|not\s+available|no\s+longer\s+available)\b|\b(?:another|other)\s+guests?\s+(?:has|have)\b|\bsomeone\s+else\s+has\b/iu;
const TAKEN_TH = /ถูกจอง(?:ไป|เต็ม|โดย)|มี(?:คน|ผู้|ลูกค้า|แขก)(?:อื่น)?(?:ท่านอื่น)?จอง|จองเต็ม/u;
/** "ถูกจองแล้ว" alone could be meant as a confirmation; what follows ("แต่ Garden Suite ยังว่าง", "ไม่ว่าง") tells. */
const TAKEN_TH_THEN_FREE = /ถูกจอง[^!?\n]{0,60}(?:แต่[^!?\n]{0,60}ว่าง|ไม่ว่าง)/u;
const TAKEN_KO = /(?:이미|다른\s*(?:고객|손님)).{0,20}예약|예약\s*(?:이\s*)?(?:마감|꽉)/u;
const TAKEN_CUE_KO = /다른\s*(?:고객|손님)|날짜|기간|시간대|불가|마감|꽉|어렵|없(?:습니다|어요|지만|으며)|빌라|스위트|villa|suite/iu;

/** "Pool Villa is already booked for Oct 10–12" says a villa is taken; it claims nothing about the guest's booking. */
function saysTaken(clause: string, content: string) {
	const byOthers = /\b(?:booked|reserved)\s+by\s+(?:another|other|someone)\b/iu.test(clause);
	if (OWN_TRANSACTION.test(clause) && !byOthers) return false;
	if (TAKEN_EN.test(clause)) return byOthers || TAKEN_CUE_EN.test(clause);
	return TAKEN_TH.test(clause) || (/ถูกจอง/u.test(clause) && TAKEN_TH_THEN_FREE.test(content)) || (TAKEN_KO.test(clause) && TAKEN_CUE_KO.test(clause));
}

const PAYMENT_CONDITION = String.raw`(?:once|as\s+soon\s+as|only\s+(?:when|after))\s+(?:(?:the|your|you|we|it|full|have|receive|has|is)\s+)*(?:deposit|payment|balance|pay|paid|reply|confirm)\b`;
/**
 * What will happen after a payment or a yes: "is confirmed once the deposit is paid", "once you pay, your booking is
 * confirmed". Only the completion tied to the condition is excused, and never something "we" already did.
 */
const FUTURE_COMPLETION = new RegExp([
	String.raw`\b(?:is|are|be|gets?)\s+(?:(?:only|then|fully)\s+)*(?:booked|confirmed|reserved)\s+${PAYMENT_CONDITION}`,
	String.raw`^\W*(?:(?:so|then)\s+)?${PAYMENT_CONDITION}(?:\s+(?:is|has|been|paid|received|arrives?|it|the|your|deposit)\b)*\s*,?\s*(?:your|the)\s+(?:\w+\s+){1,3}(?:is|are)\s+(?:(?:then|fully|automatically)\s+)*(?:booked|confirmed|reserved)\b`,
].join('|'), 'giu');

const VERB_TH = '(?:ยืนยัน|จอง|ยกเลิก)';
/** Thai puts no space inside a phrase, except beside a number or a Latin name. "ให้" (for you) means it was done, so no phrase below may hold it. */
const PHRASE_TH = String.raw`(?:(?!ให้)(?:\S|(?<=[\w%฿.)]) (?!${VERB_TH})| (?=[\w฿(])))`;
/** "The confirmed booking" at the end of a sentence, or "of yours", is this guest's own. */
const OWN_BOOKING_TH = String.raw`\s*(?:(?:ของ|สำหรับ)(?:คุณ|ท่าน)|ค่ะ|ครับ|คะ|นะ|[:.!,\n]|$)`;
/**
 * Prices and policy that hold a booking word and "already" (แล้ว, 완료) but say nothing was done. They are taken out before
 * the check below, so whatever is not listed here still counts as a claim.
 */
const NO_CLAIM = new RegExp([
	// "The direct-booking discount (is already taken off)", "the cancellation policy".
	String.raw`(?:ส่วนลด|ราคา|สิทธิ์|โปรโมชั่น|โปรโมชัน|นโยบาย|เงื่อนไข|ค่า)(?:พิเศษ)?(?:สำหรับ|เมื่อ|จาก|ของ|การ)*${VERB_TH}(?:ตรง)?`,
	String.raw`직접\s*예약\s*(?:시\s*)?(?:\d+%\s*)?할인\s*적용(?:이|을)?\s*완료(?:된)?\s*(?:금액|요금|가격)`,
	// "If you have booked", "once the booking is confirmed", "after booking"; not "a moment ago", "on the 5th", "in this case", nor หลัง where it counts villas.
	String.raw`(?:หาก|ถ้า(?!อย่างนั้น|งั้น|เช่นนั้น)|เมื่อ(?!สัก|ครู่|กี้|ตะกี้|วาน|วัน|คืน|เช้า|บ่าย|เย็น|ไม่นาน)|(?<!\d ?|ทั้ง)หลัง(?=จาก|การ|ชำระ|โอน|${VERB_TH})|กรณี(?!นี้)|ทันทีที่)(?:(?!ให้)[^\s,;:!?]| \d+% และ){0,60}?${VERB_TH}${PHRASE_TH}{0,30}?แล้ว`,
	// "Guests who have booked", "bookings already confirmed can be moved".
	String.raw`(?:(?:การจอง|แขก|ลูกค้า|ผู้เข้าพัก)(?:ที่|ซึ่ง)|ผู้ที่?)(?:ได้รับการ|ได้|ถูก)?(?:${VERB_TH}(?:การจอง)?(?:ไว้)?|(?:มี|ชำระ)(?:(?!ให้)\S){0,20}?)แล้ว(?!${OWN_BOOKING_TH})`,
	// "Have you booked yet?", "once booked you will get", "once booked, dates can be moved", "send the booking number and the team will".
	String.raw`${VERB_TH}(?:การจอง)?แล้ว(?:หรือยัง|รึยัง|จะได้รับ|(?:เลื่อน|เปลี่ยน|แก้ไข|ยกเลิก)\S*ได้)`,
	String.raw`(?:เลขที่|หมายเลข|รหัส)(?:การ)?จอง(?:มา)?แล้ว(?=(?:(?!ให้)\S){0,20}จะ)`,
	// "To book", "we will confirm", "you can book", "cancel free of charge"; not "as you wanted, booked".
	String.raw`(?:(?<!ตาม(?:ที่)?(?:คุณ|ท่าน)?)ต้องการ|อยาก|สนใจ|สามารถ|เพื่อ|ก่อน|กด|จะ)(?:ทำการ)?${VERB_TH}`,
	String.raw`${VERB_TH}ได้เลย|ยกเลิก(?:ได้)?ฟรี`,
].join('|'), 'gu');
/** "15:00 น.", "ก.พ.": one or two letters on their own. */
const ABBREVIATION_STOP_TH = /(?<=(?:^|[\s\d.])[ก-ฮ]{1,2})\./gu;
/** Korean "완료" counts, except in a condition: "once complete" (완료되면), "after completion" (완료 후). */
const COMPLETION_TH_KO = new RegExp(String.raw`${VERB_TH}.*แล้ว|(?:예약|취소).*완료(?!\s*(?:(?:후|전|시)(?![가-힣])|전까지|후에|되면|되는|될|되어야|하면|하시면|하려면|하시려면))|예약.*확정되었습니다|취소.*되었습니다`, 'u');

/** Detect positive completion assertions about the guest's booking, preserving guidance, taken dates and honest negatives. */
export function hasTransactionCompletionClaim(content: string) {
	const said = content.replace(NO_CLAIM, ' ');
	// Read twice: "จองนวดเวลา 15:00 น. ให้แล้ว" is one sentence, though a full stop ends its abbreviation.
	return [said, said.replace(ABBREVIATION_STOP_TH, '')].flatMap(text => text.split(/[.!?;\n]+|\b(?:but|and)\b|แต่|และ|하지만/iu)).some(rawClause => {
		// "No booking has been confirmed except yours" or "It is false that nothing was booked" reverse the negative: keep them whole.
		const clause = COMPLETION_REVERSAL.test(rawClause) ? rawClause : rawClause.replace(NEGATED_COMPLETION, ' ').replace(FUTURE_COMPLETION, ' ');
		if (saysTaken(clause, content)) return false;
		if (/(?:^|[,])\s*(?:booked|confirmed|cancelled|canceled|rescheduled|refunded|success)\s*$|\b(?:is|are|was|were|has|have|already|successfully|now|just)\s+(?:been\s+)?(?:booked|confirmed|cancelled|canceled|rescheduled|refunded|created)\b|\b(?:I|we)\s+(?:booked|confirmed|cancelled|canceled|rescheduled|refunded)\b|\b(?:booking|reservation|appointment|payment)\s+(?:booked|confirmed|cancelled|canceled|rescheduled|refunded|created)\b/iu.test(clause)) return true;
		return !/ไม่|ยังไม่|않|아직/iu.test(clause) && COMPLETION_TH_KO.test(clause);
	});
}

export function chatCouponSummary(value: unknown, currency: unknown, locale = 'en'): string {
  if (!value || typeof value !== 'object') return '';
  const coupon = value as { code?: string; status?: string; discount?: number; problem?: { code?: string } };
  if (!coupon.code) return '';
  const amount = chatMoney(coupon.discount ?? 0, currency);
  const lang = locale === 'th' || locale === 'ko' ? locale : 'en';
  if (coupon.status === 'applied') return {
    en: `${coupon.code}: save ${amount}. This replaces the direct discount.`,
    th: `${coupon.code}: ประหยัด ${amount} ใช้แทนส่วนลดจองตรงครับ`,
    ko: `${coupon.code}: ${amount} 할인. 직접 예약 할인 대신 적용됩니다.`
  }[lang];
  if (coupon.status === 'coupon_worse') return {
    en: `${coupon.code} not used: the direct price is already better.`,
    th: `ไม่ได้ใช้ ${coupon.code} เพราะราคาจองตรงดีกว่าอยู่แล้วครับ`,
    ko: `${coupon.code} 미적용: 직접 예약 요금이 더 저렴합니다.`
  }[lang];
  const reasons: Record<string, [string, string, string]> = {
    not_found: ['Code not found', 'ไม่พบรหัสนี้', '코드를 찾을 수 없습니다'],
    not_active: ['Code unavailable', 'รหัสยังไม่พร้อมใช้', '현재 사용할 수 없는 코드입니다'],
    not_started: ['Offer has not started', 'โปรโมชันยังไม่เริ่ม', '아직 시작되지 않은 혜택입니다'],
    expired: ['Offer expired', 'โปรโมชันหมดอายุแล้ว', '만료된 혜택입니다'],
    sold_out: ['No uses left', 'สิทธิ์ถูกใช้ครบแล้ว', '사용 한도에 도달했습니다'],
    budget_used: ['Discount budget used', 'งบส่วนลดถูกใช้ครบแล้ว', '할인 예산이 소진되었습니다'],
    wrong_property: ['Code does not apply to this villa', 'รหัสใช้กับวิลล่านี้ไม่ได้', '이 빌라에는 사용할 수 없습니다'],
    stay_outside_dates: ['Stay dates are outside the offer', 'วันเข้าพักอยู่นอกช่วงโปรโมชัน', '숙박일이 혜택 기간에 해당하지 않습니다'],
    min_nights: ['Stay does not meet the minimum nights', 'จำนวนคืนยังไม่ถึงขั้นต่ำ', '최소 숙박일을 충족하지 않습니다'],
    min_subtotal: ['Stay does not meet the minimum spend', 'ยอดเข้าพักยังไม่ถึงขั้นต่ำ', '최소 결제 금액을 충족하지 않습니다'],
    nothing_eligible: ['Code does not apply to accommodation', 'รหัสนี้ใช้กับที่พักไม่ได้', '숙박에 적용되지 않는 코드입니다']
  };
  const reason = (reasons[coupon.problem?.code ?? ''] ?? reasons.not_active)[lang === 'th' ? 1 : lang === 'ko' ? 2 : 0];
  return `${coupon.code}: ${reason}. ${{ en: 'Direct price shown.', th: 'แสดงราคาจองตรงครับ', ko: '직접 예약 요금이 표시됩니다.' }[lang]}`;
}

export function unverifiedCouponReply(locale = 'en') {
  return locale === 'th'
    ? 'กรุณาส่งรหัสคูปอง วิลล่า และวันเข้าพัก เพื่อให้ผมตรวจสิทธิ์และราคาปัจจุบันก่อนยืนยันส่วนลดครับ'
    : locale === 'ko'
      ? '쿠폰 코드, 빌라 및 숙박일을 알려 주세요. 할인을 안내하기 전에 현재 사용 조건과 요금을 확인하겠습니다.'
      : 'Please share your coupon code, villa and stay dates so I can check the current eligibility and price before quoting a saving.';
}
