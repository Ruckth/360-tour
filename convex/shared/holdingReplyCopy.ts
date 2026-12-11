/**
 * Holding replies shown while a slow AI turn is still running ("One moment please…"), on the web
 * chat and on Messenger, Instagram and WhatsApp.
 *
 * Writing rules: say what is happening without naming a step the AI may not take (no "checking the
 * calendar"), promise no wait time, keep it to one short line in the concierge voice (Thai ends in
 * ค่ะ). Every locale has the same number of variants, so one index means the same thing in every
 * language. English and Thai are the source; the other locales are translations of them.
 */
const HOLDING_REPLIES: Record<string, readonly string[]> = {
  en: [
    'One moment please, I’m checking that for you…',
    'Just a moment, I’m looking into this now…',
    'Thanks for waiting, I’m going through the details…',
    'Bear with me, I’m checking our information…',
    'Let me check that for you, one moment…',
  ],
  th: [
    'รอสักครู่นะคะ กำลังตรวจสอบให้ค่ะ…',
    'ขอเวลาสักครู่นะคะ กำลังดูข้อมูลให้อยู่ค่ะ…',
    'ขอบคุณที่รอนะคะ กำลังเช็กรายละเอียดให้ค่ะ…',
    'สักครู่นะคะ ขอตรวจสอบข้อมูลก่อนค่ะ…',
    'ขอเช็กให้ก่อนนะคะ รอสักครู่ค่ะ…',
  ],
  'zh-CN': [
    '请稍等，我正在为您查询…',
    '稍等一下，我正在查看相关信息…',
    '感谢您的耐心等待，我正在整理详细信息…',
    '请稍候，我正在核对我们的资料…',
    '我帮您查一下，请稍等…',
  ],
  ja: [
    '少々お待ちください。ただいま確認しております…',
    '恐れ入りますが少々お待ちください。お調べしております…',
    'お待たせしております。詳細を確認しております…',
    '少々お待ちください。情報を確認しております…',
    'お調べいたしますので、少々お待ちください…',
  ],
  ko: [
    '잠시만 기다려 주세요. 지금 확인하고 있습니다…',
    '잠시만요, 바로 살펴보고 있습니다…',
    '기다려 주셔서 감사합니다. 자세한 내용을 확인하고 있습니다…',
    '잠시만 기다려 주세요. 관련 정보를 확인하고 있습니다…',
    '확인해 드릴게요. 잠시만 기다려 주세요…',
  ],
  fr: [
    'Un instant, s’il vous plaît, je vérifie cela pour vous…',
    'Un petit moment, je regarde cela tout de suite…',
    'Merci de patienter, je recherche les détails…',
    'Merci de patienter, je vérifie nos informations…',
    'Je vérifie cela pour vous, un instant…',
  ],
  de: [
    'Einen Moment bitte, ich prüfe das gerade für Sie…',
    'Einen Augenblick, ich sehe mir das gleich an…',
    'Danke für Ihre Geduld, ich suche die Details heraus…',
    'Einen Moment bitte, ich prüfe unsere Informationen…',
    'Ich prüfe das für Sie, einen Moment bitte…',
  ],
  es: [
    'Un momento, por favor, lo estoy comprobando…',
    'Un instante, lo estoy revisando ahora…',
    'Gracias por esperar, estoy buscando los detalles…',
    'Un momento, estoy consultando nuestra información…',
    'Voy a comprobarlo, un momento…',
  ],
  ru: [
    'Минутку, пожалуйста, я это проверяю…',
    'Секунду, сейчас посмотрю…',
    'Спасибо за ожидание, я уточняю детали…',
    'Подождите немного, я сверяюсь с нашей информацией…',
    'Сейчас проверю для вас, минутку…',
  ],
  it: [
    'Un momento, per favore, sto verificando…',
    'Solo un attimo, sto controllando adesso…',
    'Grazie per l’attesa, sto recuperando i dettagli…',
    'Un attimo, sto controllando le nostre informazioni…',
    'Lascia che controlli, un momento…',
  ],
  hi: [
    'कृपया एक पल रुकें, आपके लिए जाँच की जा रही है…',
    'बस एक पल, जानकारी देखी जा रही है…',
    'इंतज़ार के लिए धन्यवाद, विवरण देखे जा रहे हैं…',
    'कृपया थोड़ा रुकें, हमारी जानकारी जाँची जा रही है…',
    'एक पल, आपके लिए यह जाँचा जा रहा है…',
  ],
};

export const HOLDING_REPLY_LOCALES = Object.keys(HOLDING_REPLIES);
export const HOLDING_REPLY_COUNT = 5;

/** A random variant index that never repeats `previous` (the last one this guest saw). */
export function nextHoldingReplyIndex(previous?: number, random: () => number = Math.random): number {
  const avoid = Number.isInteger(previous) && previous! >= 0 && previous! < HOLDING_REPLY_COUNT ? previous! : undefined;
  const choices = avoid === undefined ? HOLDING_REPLY_COUNT : HOLDING_REPLY_COUNT - 1;
  const pick = Math.min(choices - 1, Math.floor(random() * choices));
  return avoid !== undefined && pick >= avoid ? pick + 1 : pick;
}

/** The holding reply for a locale, falling back to English for a locale without copy. */
export function holdingReply(locale: string | undefined, index: number): string {
  const replies = locale && Object.prototype.hasOwnProperty.call(HOLDING_REPLIES, locale) ? HOLDING_REPLIES[locale]! : HOLDING_REPLIES.en!;
  return replies[((index % replies.length) + replies.length) % replies.length]!;
}
