import { guestCouponFromHistory } from "convex/shared/guestCouponCode";
import { properties } from "@/lib/data/properties";
import { nightsBetweenIso } from "@/lib/booking/dates";

export type ChatBookingContext = {
  hasBookingIntent: boolean;
  checkIn: string;
  checkOut: string;
  propertySlug?: string;
  guests?: number;
  couponCode?: string;
};

export type ChatBookingMissingField = "villa" | "checkIn" | "checkOut";

/** A villa the guest can name in chat. Pass the live (DB) list; the bundled list is the fallback. */
export type ChatVillaRef = { slug: string; name: string };

export type ChatBookingContextInput = {
  latestUserMessage?: string;
  guestMessages?: readonly string[];
  latestAssistantMessage?: string;
  activePropertySlug?: string;
  villas?: ChatVillaRef[];
  now?: Date;
};

const bundledVillas: ChatVillaRef[] = properties.map(({ id, name }) => ({ slug: id, name }));

const EN_MONTHS: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

const TH_MONTHS: Record<string, number> = {
  มกราคม: 1,
  มค: 1,
  กุมภาพันธ์: 2,
  กพ: 2,
  มีนาคม: 3,
  มีค: 3,
  เมษายน: 4,
  เมย: 4,
  พฤษภาคม: 5,
  พค: 5,
  มิถุนายน: 6,
  มิย: 6,
  กรกฎาคม: 7,
  กค: 7,
  สิงหาคม: 8,
  สค: 8,
  กันยายน: 9,
  กย: 9,
  ตุลาคม: 10,
  ตค: 10,
  พฤศจิกายน: 11,
  พย: 11,
  ธันวาคม: 12,
  ธค: 12,
};

const MONTH_LOOKUP = new Map<string, number>(
  Object.entries({ ...EN_MONTHS, ...TH_MONTHS }).map(([name, month]) => [
    normalizeMonthName(name),
    month,
  ]),
);

const MONTH_LABELS = [
  ...Object.keys(EN_MONTHS),
  "มกราคม",
  "ม.ค.",
  "กุมภาพันธ์",
  "ก.พ.",
  "มีนาคม",
  "มี.ค.",
  "เมษายน",
  "เม.ย.",
  "พฤษภาคม",
  "พ.ค.",
  "มิถุนายน",
  "มิ.ย.",
  "กรกฎาคม",
  "ก.ค.",
  "สิงหาคม",
  "ส.ค.",
  "กันยายน",
  "ก.ย.",
  "ตุลาคม",
  "ต.ค.",
  "พฤศจิกายน",
  "พ.ย.",
  "ธันวาคม",
  "ธ.ค.",
];

const MONTH_PATTERN = MONTH_LABELS.map(escapeRegExp).join("|");
const RANGE_SEPARATOR = String.raw`(?:to|until|through|till|[-–—]|ถึง|จนถึง)`;
const DAY_MONTH_RANGE = new RegExp(
  String.raw`\b(\d{1,2})\s+(${MONTH_PATTERN})(?:\s+(\d{2,4}))?\s*${RANGE_SEPARATOR}\s*(\d{1,2})\s+(${MONTH_PATTERN})(?:\s+(\d{2,4}))?`,
  "iu",
);
const MONTH_DAY_RANGE = new RegExp(
  String.raw`\b(${MONTH_PATTERN})\s+(\d{1,2})(?:,?\s+(\d{2,4}))?\s*${RANGE_SEPARATOR}\s*(${MONTH_PATTERN})\s+(\d{1,2})(?:,?\s+(\d{2,4}))?`,
  "iu",
);
/**
 * Words that ask for a stay. English ones count only as whole words ("Facebook" is not one). "คืน" counts
 * only as a number of nights: on its own it is also "refund" and "tonight". Check-in and check-out are
 * not here: they are asked about far more often than booked by (CHECK_IN_ON below takes them with a date).
 */
const BOOKING_WORDS = /\b(?:book(?:ing|ed)?s?|reserv(?:e|ed|ation)s?|availab(?:le|ility)|dates|nights)\b|จอง|ว่าง|วันที่|(?:\d|หนึ่ง|สอง|สาม|สี่|ห้า)\s*คืน(?!เงิน)/i;
/** "Check in 30 October": the words name a stay only together with a date. */
const CHECK_IN_ON = new RegExp(
  String.raw`(?:check[ -]?(?:in|out)|เช็[คก](?:อิน|เอา))[^?？]{0,20}?(?:\b\d{1,2}\s*(?:${MONTH_PATTERN})|\b(?:${MONTH_PATTERN})\s*\d{1,2}|\d{4}-\d{2}-\d{2})`,
  "iu",
);
/** Money back, cancelling and "what time": each has its own answer, in every language we speak. */
const ASKS_ABOUT_RULES = /what time|กี่โมง|refund|money back|cancel|คืนเงิน|เงินคืน|ยกเลิก|rückerstatt|erstattet|storn|reembols|devuelv|devol|rembours|annul|rimbors|disdi|возврат|вернут|верните|отмен|返金|払い戻|キャンセル|退款|退钱|退订|取消|환불|취소|वापस|रिफंड|रद्द/i;
/** Something else that is asked for or booked: a treatment, a car, a table, a meal. */
const BOOKS_SOMETHING_ELSE = /massage|\bspa\b|\btreatment|\bfacial\b|\bscrub\b|aromatherapy|haircut|\byoga\b|\btransfer\b|\btaxi\b|\bscooter|\bmotorbike|\bbikes?\b|parking|\bwi-?fi\b|\bboat\b|\btable\b|\bbreakfast\b|\blunch\b|\bdinner\b|late check|masaje|massaggi|массаж|マッサージ|スパ|按摩|水疗|마사지|스파|मसाज|स्पा|นวด|สปา|โยคะ|รถรับส่ง|สนามบิน|ที่จอดรถ|ทัวร์|ร้านอาหาร|อาหารเช้า|จองโต๊ะ/i;

/**
 * A wish for a villa, a room or some nights, in each language we speak: it gets the villa form whatever
 * else the message mentions. `verbLast` marks languages where "cancel" follows what is cancelled, and
 * `onADate` the "free on the 13th?" shapes, which name no villa and so yield to anything named before them.
 */
const STAY_WISHES: readonly { words: RegExp; verbLast?: true; onADate?: true }[] = [
  { words: /\b(?:book|reserve|rent)\b[^.?!\n]{0,40}?\b(?:villas?|rooms?|suites?|residences?|bungalows?|house)\b/iu },
  { words: /\b(?:villas?|rooms?|suites?|residences?)\s+(?:(?:is|are)\s+)?(?:still\s+)?(?:available|free)\b|\b(?:available|free)\s+(?:villas?|rooms?)\b|\b(?:have|any)\s+(?:(?:a|an|any|free)\s+)?(?:villas?|rooms?)\b[^.?!\n]{0,20}?(?:\d|tonight|tomorrow|weekend|next|avail)/iu },
  { words: /\bavailab\w*\s+(?:on|from)\s+(?:the\s+)?\d/iu, onADate: true },
  { words: /(?:จอง|เช่า|พัก)[^?\n]{0,14}?(?:วิลล่า|วิลลา|ห้อง(?!อาหาร|น้ำ|ประชุม|นวด)|บ้านพัก|ที่พัก)|(?:วิลล่า|วิลลา|ห้อง(?!อาหาร|น้ำ|ประชุม|นวด)|บ้านพัก)[^?\n]{0,14}?ว่าง/u },
  { words: /ว่าง\s*(?:ช่วง)?(?:วันที่|คืนนี้)/u, onADate: true },
  { words: /(?:villa|zimmer|haus|suite)\b[^.?!\n]{0,40}?(?:buchen|reservieren|mieten|frei\b|verfügbar)|\b(?:buche|reserviere|miete)\b[^.?!\n]{0,30}?(?:villa|zimmer|haus|suite)/iu },
  { words: /(?:reservar|alquilar)[^.?!\n]{0,30}?(?:villa|habitaci[oó]n|casa|suite)|(?:villa|habitaci[oó]n)\s+(?:libre|disponible)/iu },
  { words: /(?:réserver|louer)[^.?!\n]{0,30}?(?:villa|chambre|maison|suite)|(?:villa|chambre)\s+(?:libre|disponible)/iu },
  { words: /(?:prenotare|affittare)[^.?!\n]{0,30}?(?:villa|camera|stanza|casa|suite)|(?:villa|camera|stanza)\s+(?:libera|disponibile)/iu },
  { words: /(?:заброни|бронир|снять|арендова)[^.?!\n]{0,30}?(?:вилл|номер|комнат|дом)|(?:вилл|номер|комнат)[^.?!\n]{0,30}?(?:свободн|заброни)/iu },
  { words: /(?:ヴィラ|ビラ|部屋|客室)[^。？！\n]{0,20}?(?:予約|空[いき]|泊まり)/u, verbLast: true },
  { words: /(?:预订|预定|订|訂|租)[^。？！\n]{0,8}?(?:别墅|別墅|房间|房間|客房|房)|(?:别墅|別墅|房间|房間|客房)[^。？！\n]{0,8}?(?:预订|预定|订|有空|空房)/u },
  { words: /(?:빌라|객실|방(?=[을은이에\s]))[^.?!\n]{0,20}?(?:예약|비어|빈)/u, verbLast: true },
  { words: /(?:विला|कमर[ाे])[^।.?!\n]{0,25}?(?:बुक|आरक्षि|खाली|उपलब्ध)/u, verbLast: true },
];
/** A number of nights together with a word for booking or staying. */
const NIGHTS = /(?:\d+|\b(?:one|two|three|four|five)\b|หนึ่ง|สอง|สาม|สี่|ห้า)\s*(?:nights?\b|คืน(?!เงิน)|nächte|noches|nuits|notti|ноч|泊|晚|박|रात)/iu;
const BOOK_OR_STAY = /\b(?:book|reserve|stay)\b|จอง|พัก|buchen|bleiben|reservar|quedar|réserver|rester|prenot|soggiorn|брон|остаться|予約|泊まり|预订|预定|订|住|예약|숙박|बुक|रुक/iu;
/** "In my room", "from the villa": where something else happens, not what is wanted. */
const PLACE_BEFORE = /(?:\b(?:in|at|to|from|for|im|ins|aufs?|en|dans|au|nella|nel|alla)\s+(?:(?:my|the|our|a|your|meine[mn]?|dem|das|mi|la|el|ma|mon)\s+)?(?:[\p{L}-]+\s+)?|(?:^|\s)(?:à|в)\s+(?:(?:ma|la|мой|наш|свой)\s+)?|ใน|ที่|在|到)$/iu;
const PLACE_AFTER = /^(?:で|에서|\s*में)/u;
const PLACE_WORD = /villas?|rooms?|suites?|residences?|วิลล่า|วิลลา|ห้อง|บ้านพัก|zimmer|habitaci[oó]n|chambres?|camer[ae]|stanz[ae]|вилл\p{L}*|номер\p{L}*|комнат\p{L}*|ヴィラ|ビラ|部屋|客室|别墅|別墅|房间|房間|客房|房|빌라|객실|방|विला|कमर[ाे]/iu;

/** Sentences, and Thai questions, which end in a word and a space rather than a mark. */
const sentences = (text: string) => text.split(/(?<=[.?!])\s+|(?<=[。？！])|\n|;|(?<=ไหม|มั้ย|ครับ|ค่ะ|คะ)\s+/u);

function sentenceAsksForStay(sentence: string, villas: ChatVillaRef[] | undefined) {
  const somethingElse = BOOKS_SOMETHING_ELSE.test(sentence);
  const wished = (match: RegExpExecArray | null, verbLast?: boolean, onADate?: boolean) => {
    if (!match) return false;
    const before = sentence.slice(0, match.index);
    // "Cancel my villa booking" wishes for no villa.
    if (ASKS_ABOUT_RULES.test(before) || ASKS_ABOUT_RULES.test(match[0])) return false;
    if (verbLast && ASKS_ABOUT_RULES.test(sentence.slice(match.index + match[0].length, match.index + match[0].length + 10))) return false;
    if (!somethingElse) return true;
    if (onADate) return !BOOKS_SOMETHING_ELSE.test(before);
    const place = PLACE_WORD.exec(match[0]);
    if (!place) return true;
    const at = match.index + place.index;
    return !PLACE_BEFORE.test(sentence.slice(0, at)) && !PLACE_AFTER.test(sentence.slice(at + place[0].length));
  };
  if (STAY_WISHES.some(({ words, verbLast, onADate }) => wished(words.exec(sentence), verbLast, onADate))) return true;
  if (!BOOK_OR_STAY.test(sentence)) return false;
  // A villa of ours by name is as good as the word "villa".
  return wished(NIGHTS.exec(sentence)) || Boolean(inferChatPropertySlug(sentence, undefined, villas)) && !somethingElse && !ASKS_ABOUT_RULES.test(sentence);
}

const asksForStay = (text: string, villas?: ChatVillaRef[]) => sentences(text).some((sentence) => sentenceAsksForStay(sentence, villas));

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeMonthName(value: string) {
  return value.toLocaleLowerCase().replace(/[.\s]/g, "");
}

function monthNumber(value: string) {
  return MONTH_LOOKUP.get(normalizeMonthName(value)) ?? 0;
}

function normalizeYear(value?: string) {
  if (!value) return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return undefined;
  if (parsed > 2400) return parsed - 543;
  if (parsed < 100) return 2000 + parsed;
  return parsed;
}

function toIso(year: number, month: number, day: number) {
  const date = new Date(year, month - 1, day);
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    return "";
  }

  return [
    String(year).padStart(4, "0"),
    String(month).padStart(2, "0"),
    String(day).padStart(2, "0"),
  ].join("-");
}

function compareIso(left: string, right: string) {
  return left.localeCompare(right);
}

function todayStart(now: Date) {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

function inferStartYear(day: number, month: number, yearText: string | undefined, now: Date) {
  const explicitYear = normalizeYear(yearText);
  if (explicitYear) return explicitYear;

  const thisYear = now.getFullYear();
  const candidate = new Date(thisYear, month - 1, day);
  return candidate < todayStart(now) ? thisYear + 1 : thisYear;
}

function inferEndYear(
  day: number,
  month: number,
  yearText: string | undefined,
  startIso: string,
  startYear: number,
) {
  const explicitYear = normalizeYear(yearText);
  if (explicitYear) return explicitYear;

  let year = startYear;
  const firstTry = toIso(year, month, day);
  if (firstTry && compareIso(firstTry, startIso) <= 0) year += 1;
  return year;
}

function validRange(checkIn: string, checkOut: string) {
  return Boolean(checkIn && checkOut && nightsBetweenIso(checkIn, checkOut) > 0);
}

function dateRangeFromParts({
  startDay,
  startMonth,
  startYearText,
  endDay,
  endMonth,
  endYearText,
  now,
}: {
  startDay: number;
  startMonth: number;
  startYearText?: string;
  endDay: number;
  endMonth: number;
  endYearText?: string;
  now: Date;
}) {
  const startYear = inferStartYear(startDay, startMonth, startYearText, now);
  const checkIn = toIso(startYear, startMonth, startDay);
  const endYear = inferEndYear(endDay, endMonth, endYearText, checkIn, startYear);
  const checkOut = toIso(endYear, endMonth, endDay);

  return validRange(checkIn, checkOut) ? { checkIn, checkOut } : { checkIn: "", checkOut: "" };
}

function parseIsoDateRanges(text: string) {
  const matches = [...text.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)];
  if (matches.length < 2) return null;

  const [first, second] = matches;
  const checkIn = toIso(normalizeYear(first[1]) ?? 0, Number(first[2]), Number(first[3]));
  const checkOut = toIso(normalizeYear(second[1]) ?? 0, Number(second[2]), Number(second[3]));
  return validRange(checkIn, checkOut) ? { checkIn, checkOut } : null;
}

function parseNamedMonthDateRanges(text: string, now: Date) {
  const dayMonth = DAY_MONTH_RANGE.exec(text);
  if (dayMonth) {
    return dateRangeFromParts({
      startDay: Number(dayMonth[1]),
      startMonth: monthNumber(dayMonth[2]),
      startYearText: dayMonth[3],
      endDay: Number(dayMonth[4]),
      endMonth: monthNumber(dayMonth[5]),
      endYearText: dayMonth[6],
      now,
    });
  }

  const monthDay = MONTH_DAY_RANGE.exec(text);
  if (monthDay) {
    return dateRangeFromParts({
      startDay: Number(monthDay[2]),
      startMonth: monthNumber(monthDay[1]),
      startYearText: monthDay[3],
      endDay: Number(monthDay[5]),
      endMonth: monthNumber(monthDay[4]),
      endYearText: monthDay[6],
      now,
    });
  }

  return null;
}

export function parseChatDateRange(text: string, now = new Date()) {
  return parseIsoDateRanges(text) ?? parseNamedMonthDateRanges(text, now) ?? { checkIn: "", checkOut: "" };
}

export function inferChatPropertySlug(
  text: string,
  activePropertySlug?: string,
  villas: ChatVillaRef[] = bundledVillas,
) {
  if (activePropertySlug) return activePropertySlug;

  const normalized = text.toLocaleLowerCase();
  for (const villa of villas.length ? villas : bundledVillas) {
    const aliases = [
      villa.slug,
      villa.name,
      villa.name.replace(/\s+/g, ""),
      villa.slug.replace(/-/g, " "),
    ].map((value) => value.toLocaleLowerCase());
    if (aliases.some((alias) => alias && normalized.includes(alias))) return villa.slug;
  }

  return undefined;
}

export function inferChatGuestCount(text: string) {
  const patterns = [
    /\b(\d{1,2})\s*(?:guests?|people|persons?|adults?)\b/i,
    /\b(?:for|hosts?|sleeps?|รองรับ(?:ได้)?|อยู่ได้)\s*(\d{1,2})\b/i,
    /(\d{1,2})\s*คน/i,
  ];

  for (const pattern of patterns) {
    const match = pattern.exec(text);
    const value = match ? Number(match[1]) : 0;
    if (value > 0 && value <= 30) return value;
  }

  return undefined;
}

/** Booking words that no other subject in the same message explains. */
const asksToBook = (text: string) => (BOOKING_WORDS.test(text) || CHECK_IN_ON.test(text)) && !ASKS_ABOUT_RULES.test(text) && !BOOKS_SOMETHING_ELSE.test(text);

export function hasChatBookingIntent(text: string) {
  return asksForStay(text) || asksToBook(text);
}

export function extractChatBookingContext({
  latestUserMessage = "",
  guestMessages = [],
  latestAssistantMessage = "",
  activePropertySlug,
  villas,
  now = new Date(),
}: ChatBookingContextInput): ChatBookingContext {
  const combined = `${latestUserMessage}\n${latestAssistantMessage}`;
  const range = parseChatDateRange(combined, now);
  const hasDates = Boolean(range.checkIn && range.checkOut);
  // What the guest asked decides: an answer that mentions booking must not bring up the form.
  const asked = latestUserMessage || latestAssistantMessage;
  const hasBookingIntent = hasDates || asksForStay(asked, villas)
    || (asksToBook(combined) && !ASKS_ABOUT_RULES.test(asked) && !BOOKS_SOMETHING_ELSE.test(asked));

  return {
    hasBookingIntent,
    checkIn: range.checkIn,
    checkOut: range.checkOut,
    propertySlug: inferChatPropertySlug(combined, activePropertySlug, villas),
    guests: inferChatGuestCount(combined),
    couponCode: guestCouponFromHistory([...guestMessages, latestUserMessage]),
  };
}

export function getMissingChatBookingFields(
  context: Pick<ChatBookingContext, "checkIn" | "checkOut" | "propertySlug">,
): ChatBookingMissingField[] {
  const missing: ChatBookingMissingField[] = [];
  if (!context.propertySlug) missing.push("villa");
  if (!context.checkIn) missing.push("checkIn");
  if (!context.checkOut) missing.push("checkOut");
  return missing;
}

export function getBookingPromptKey(
  context: Pick<ChatBookingContext, "checkIn" | "checkOut" | "propertySlug">,
) {
  const missing = getMissingChatBookingFields(context);
  const missingDates = missing.includes("checkIn") || missing.includes("checkOut");

  if (!missing.length) return "bookingPromptReady";
  if (missing.includes("villa") && missingDates) return "bookingPromptMissingVillaAndDates";
  if (missing.includes("villa")) return "bookingPromptMissingVilla";
  if (missing.includes("checkIn") && missing.includes("checkOut")) return "bookingPromptMissingDates";
  if (missing.includes("checkIn")) return "bookingPromptMissingCheckIn";
  return "bookingPromptMissingCheckOut";
}
