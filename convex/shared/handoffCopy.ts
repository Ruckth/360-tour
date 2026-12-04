/**
 * Guest-facing handoff acknowledgement, shared by the web chat notice and concierge replies on
 * every channel. Neutral resort voice: no AI or staff speaker, no personal name, no promise that
 * someone has already been contacted. Show it only after the handoff was accepted.
 */

/** A resort's callback time is 1–72 whole hours; unset (0 here) states no time ("as soon as possible"). */
export const STAFF_REPLY_HOURS_MAX = 72;

type Copy = { within: (hours: number) => string; asap: string };

const plural = (locale: string, hours: number, one: string, other: string) =>
  new Intl.PluralRules(locale).select(hours) === 'one' ? one : other;

const HANDOFF_COPY: Record<string, Copy> = {
  en: {
    within: h => `We’ll ask the right person at the resort to get back to you as soon as possible, within ${h} ${plural('en', h, 'hour', 'hours')}. Sorry for the inconvenience.`,
    asap: 'We’ll ask the right person at the resort to get back to you as soon as possible. Sorry for the inconvenience.',
  },
  th: {
    within: h => `เราจะให้ผู้ที่ดูแลเรื่องนี้ของรีสอร์ตติดต่อกลับโดยเร็วที่สุด ภายใน ${h} ชั่วโมง ขออภัยในความไม่สะดวก`,
    asap: 'เราจะให้ผู้ที่ดูแลเรื่องนี้ของรีสอร์ตติดต่อกลับโดยเร็วที่สุด ขออภัยในความไม่สะดวก',
  },
  'zh-CN': {
    within: h => `我们会请度假村的相关负责人尽快回复您，最迟在 ${h} 小时内。给您带来不便，敬请谅解。`,
    asap: '我们会请度假村的相关负责人尽快回复您。给您带来不便，敬请谅解。',
  },
  ja: {
    within: h => `リゾートの担当者からできるだけ早く、${h}時間以内にご連絡いたします。ご不便をおかけして申し訳ありません。`,
    asap: 'リゾートの担当者からできるだけ早くご連絡いたします。ご不便をおかけして申し訳ありません。',
  },
  ko: {
    within: h => `리조트 담당자가 최대한 빨리, ${h}시간 이내에 연락드리도록 하겠습니다. 불편을 드려 죄송합니다.`,
    asap: '리조트 담당자가 최대한 빨리 연락드리도록 하겠습니다. 불편을 드려 죄송합니다.',
  },
  fr: {
    within: h => `Nous allons demander à la bonne personne du complexe de vous recontacter dès que possible, sous ${h} ${plural('fr', h, 'heure', 'heures')}. Veuillez nous excuser pour la gêne occasionnée.`,
    asap: 'Nous allons demander à la bonne personne du complexe de vous recontacter dès que possible. Veuillez nous excuser pour la gêne occasionnée.',
  },
  de: {
    within: h => `Wir bitten die zuständige Person im Resort, sich so schnell wie möglich bei Ihnen zu melden, innerhalb von ${h} ${plural('de', h, 'Stunde', 'Stunden')}. Entschuldigen Sie die Unannehmlichkeiten.`,
    asap: 'Wir bitten die zuständige Person im Resort, sich so schnell wie möglich bei Ihnen zu melden. Entschuldigen Sie die Unannehmlichkeiten.',
  },
  es: {
    within: h => `Pediremos a la persona adecuada del resort que se ponga en contacto con usted lo antes posible, en un plazo de ${h} ${plural('es', h, 'hora', 'horas')}. Disculpe las molestias.`,
    asap: 'Pediremos a la persona adecuada del resort que se ponga en contacto con usted lo antes posible. Disculpe las molestias.',
  },
  ru: {
    // «в течение» takes the genitive: 1/21 часа, otherwise часов.
    within: h => `Мы попросим нужного специалиста курорта связаться с вами как можно скорее, в течение ${h} ${plural('ru', h, 'часа', 'часов')}. Приносим извинения за неудобства.`,
    asap: 'Мы попросим нужного специалиста курорта связаться с вами как можно скорее. Приносим извинения за неудобства.',
  },
  it: {
    within: h => `Chiederemo alla persona giusta del resort di ricontattarti il prima possibile, entro ${h} ${plural('it', h, 'ora', 'ore')}. Ci scusiamo per il disagio.`,
    asap: 'Chiederemo alla persona giusta del resort di ricontattarti il prima possibile. Ci scusiamo per il disagio.',
  },
  hi: {
    within: h => `हम रिसॉर्ट के सही व्यक्ति से कहेंगे कि वे जल्द से जल्द, ${h} घंटे के भीतर, आपसे संपर्क करें। असुविधा के लिए खेद है।`,
    asap: 'हम रिसॉर्ट के सही व्यक्ति से कहेंगे कि वे जल्द से जल्द आपसे संपर्क करें। असुविधा के लिए खेद है।',
  },
};

export function normalizeStaffReplyHours(hours: unknown): number {
  return typeof hours === 'number' && Number.isInteger(hours) && hours > 0 && hours <= STAFF_REPLY_HOURS_MAX ? hours : 0;
}

/** "We’ll ask the right person at the resort to get back to you…" in the guest's locale (English fallback). */
export function handoffAcceptedReply(locale: string | null | undefined, staffReplyHours: number | null | undefined) {
  const copy = locale && Object.prototype.hasOwnProperty.call(HANDOFF_COPY, locale) ? HANDOFF_COPY[locale] : HANDOFF_COPY.en;
  const hours = normalizeStaffReplyHours(staffReplyHours);
  return hours ? copy.within(hours) : copy.asap;
}

/** Pure lookup over already-loaded properties: the conversation's own resort, or no time when unknown. */
export function staffReplyHoursFor(properties: ReadonlyArray<{ slug: string; staffReplyHours?: number }>, slug: string | undefined) {
  return normalizeStaffReplyHours(slug ? properties.find(property => property.slug === slug)?.staffReplyHours : undefined);
}

const CALLBACK_LABELS: Record<string, string> = {
  en: 'Request a callback', th: 'ขอให้ติดต่อกลับ', de: 'Um Rückmeldung bitten', es: 'Solicitar que me contacten',
  fr: 'Demander à être recontacté', hi: 'वापस संपर्क करने का अनुरोध करें', it: 'Chiedi di essere ricontattato',
  ja: '折り返しの連絡を依頼', ko: '회신 요청', ru: 'Попросить связаться со мной', 'zh-CN': '请联系我',
};

export function callbackRequestLabel(locale: string) {
  return Object.prototype.hasOwnProperty.call(CALLBACK_LABELS, locale) ? CALLBACK_LABELS[locale] : CALLBACK_LABELS.en;
}
