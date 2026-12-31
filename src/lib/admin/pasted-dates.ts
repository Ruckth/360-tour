import { addDaysIso, isIsoDate, MAX_STAY_NIGHTS, nightsBetweenIso } from "convex/shared/dates";

/**
 * The stay's dates in a pasted message, by rules: English and Thai months, Buddhist years, "12-15 Jan", numbers in either
 * order. A date that can be read two ways ("03/04") is never settled here: both readings come back.
 */
export type StayDates = { checkIn: string; checkOut: string };
export type PastedDates = { dates: StayDates; sure: boolean } | { choices: StayDates[] } | null;

type Order = "dmy" | "mdy";
/** One date in the text: written out, or as two numbers whose order the whole text has to settle. */
type Mention = { at: number; end: number; year?: number; weekday?: number } & ({ day: number; month: number } | { pair: [number, number] });

const EN = ["jan(?:uary)?", "feb(?:ruary)?", "mar(?:ch)?", "apr(?:il)?", "may", "june?", "july?", "aug(?:ust)?", "sept?(?:ember)?", "oct(?:ober)?", "nov(?:ember)?", "dec(?:ember)?"];
const TH = [
  "ม\\.?ค\\.?|มกรา(?:คม)?", "ก\\.?พ\\.?|กุมภา(?:พันธ์)?", "มี\\.?ค\\.?|มีนา(?:คม)?", "เม\\.?ย\\.?|เมษา(?:ยน)?", "พ\\.?ค\\.?|พฤษภา(?:คม)?", "มิ\\.?ย\\.?|มิถุนา(?:ยน)?",
  "ก\\.?ค\\.?|กรกฎา(?:คม)?", "ส\\.?ค\\.?|สิงหา(?:คม)?", "ก\\.?ย\\.?|กันยา(?:ยน)?", "ต\\.?ค\\.?|ตุลา(?:คม)?", "พ\\.?ย\\.?|พฤศจิกา(?:ยน)?", "ธ\\.?ค\\.?|ธันวา(?:คม)?",
];
const MONTH = `(?<month>(?:${EN.join("|")})(?![a-z])\\.?|${TH.join("|")})`;
const MONTHS = EN.map((english, index) => new RegExp(`^(?:${english}\\.?|${TH[index]})$`, "i"));
const DAY = "(?<day>\\d{1,2})(?:st|nd|rd|th)?", TO = "\\s*(?:-|–|—|to|until|till|ถึง|จนถึง)\\s*", YEAR = "(?:,?\\s*(?:พ\\.ศ\\.\\s*)?(?<year>\\d{4}|'?\\d{2}(?![\\d:.,]| *(?:nights?|guests?|adults?|คืน|คน|ท่าน))))?";
const NOT_IN_NUMBER = "(?<![\\d.,/:-])";

/** Written forms, the longest first: what one of them took, the next leaves alone. */
const FORMS: RegExp[] = [
  /(?<!\d)(?<year>\d{4})[-/.](?<month2>\d{1,2})[-/.](?<day>\d{1,2})(?!\d)/gi,
  new RegExp(`${NOT_IN_NUMBER}(?<first>\\d{1,2})(?:st|nd|rd|th)?${TO}${DAY}\\s*(?:of\\s+)?${MONTH}${YEAR}`, "gi"),
  new RegExp(`${NOT_IN_NUMBER}(?<first>\\d{1,2})${TO}(?<day>\\d{1,2})\\s*[/.]\\s*(?<month2>\\d{1,2})(?:\\s*[/.]\\s*(?<year>\\d{4}|\\d{2}))?(?![\\d/.])`, "gi"),
  new RegExp(`${MONTH}\\s*(?<first>\\d{1,2})(?:st|nd|rd|th)?${TO}${DAY}(?!\\s*${MONTH.replace("?<month>", "?:")})${YEAR}`, "gi"),
  new RegExp(`${NOT_IN_NUMBER}${DAY}[\\s-]*(?:of\\s+)?${MONTH}[\\s-]*${YEAR}`, "gi"),
  new RegExp(`${MONTH}\\s*${DAY}(?!\\d|:)${YEAR}`, "gi"),
  /(?<![\d./])(?!24\/7)(?<a>\d{1,2})(?<sep>\/)(?<b>\d{1,2})(?:\/(?<year>\d{4}|\d{2}))?(?![\d/]|[.,:]\d)/gi,
  // "5.4" or "4-5" is a number, not a day, unless a year follows.
  /(?<![\d.,/:-])(?<a>\d{1,2})(?<sep>[.-])(?<b>\d{1,2})\k<sep>(?<year>\d{4}|\d{2})(?![\d/]|[.,:]\d)/gi,
];
const WEEKDAYS = ["sun(?:day)?|(?:วัน)?อาทิตย์|อา\\.", "mon(?:day)?|(?:วัน)?จันทร์|จ\\.", "tue(?:s(?:day)?)?|(?:วัน)?อังคาร|อ\\.", "wed(?:nesday)?|(?:วัน)?พุธ|พ\\.", "thu(?:rs(?:day)?)?|(?:วัน)?พฤหัส(?:บดี)?|พฤ\\.", "fri(?:day)?|(?:วัน)?ศุกร์|ศ\\.", "sat(?:urday)?|(?:วัน)?เสาร์|ส\\."];
const WEEKDAY_BEFORE = WEEKDAYS.map((names) => new RegExp(`(?:^|[^\\p{L}])(?:${names})[\\s,(]*(?:ที่\\s*)?$`, "iu"));

const CHECK_IN = /check(?:ing)?[\s-]?in|arriv(?:al|e|es|ing)|เช[็]?[คก][\s-]?อิน|เข้าพัก|วันเข้า|วันที่เข้า|ถึงวันที่/gi;
const CHECK_OUT = /check(?:ing)?[\s-]?out|depart(?:ure|s|ing)?|leav(?:e|es|ing)|เช[็]?[คก][\s-]?เอ[า]?[ทต]์?|วันออก|วันที่ออก|ออกวันที่|กลับ/gi;
/** Dates that are something else: when it was booked, paid or can still be cancelled, or somebody's birthday. */
const OTHER = /book(?:ed|ing)\s*(?:on|date|made)|reserv(?:ed|ation)\s*(?:on|date|made)|received|created|printed|issued|sent|cancel|refund|paid|payment|charge|birth|valid|จองเมื่อ|วันที่จอง|วันจอง|ยกเลิก|ชำระ|โอน|วันเกิด|พิมพ์/i;

/** 2570 and 70 are Buddhist years; 27 is 2027. */
const fullYear = (text: string | undefined) => {
  if (!text) return undefined;
  const year = Number(text.replace("'", ""));
  return year >= 2400 ? year - 543 : year >= 100 ? year : year >= 60 ? 1957 + year : 2000 + year;
};
const isBuddhist = (text: string | undefined) => Boolean(text) && (Number(text) >= 2400 || Number(text) >= 60 && Number(text) < 100);
const iso = (year: number, month: number, day: number) => `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;

function mentionsIn(text: string): Mention[] {
  const found: Mention[] = [];
  let left = text;
  for (const form of FORMS) {
    for (const match of left.matchAll(form)) {
      const groups = match.groups!, at = match.index, end = at + match[0].length, year = fullYear(groups.year);
      const before = text.slice(Math.max(0, at - 16), at), named = WEEKDAY_BEFORE.findIndex((names) => names.test(before));
      const weekday = named < 0 ? undefined : named;
      const month = groups.month ? MONTHS.findIndex((name) => name.test(groups.month)) + 1 : groups.month2 ? Number(groups.month2) : 0;
      const spot = { at, end, ...(year ? { year } : {}), ...(weekday === undefined ? {} : { weekday }) };
      if (groups.a) {
        const pair: [number, number] = [Number(groups.a), Number(groups.b)];
        if (isBuddhist(groups.year)) found.push({ ...spot, day: pair[0], month: pair[1] });
        else found.push({ ...spot, pair });
      } else {
        if (month < 1 || month > 12) continue;
        if (groups.first) found.push({ ...spot, end: at + 1, day: Number(groups.first), month }, { ...spot, weekday: undefined, at: at + 1, day: Number(groups.day), month });
        else found.push({ ...spot, day: Number(groups.day), month });
      }
      left = left.slice(0, at) + " ".repeat(end - at) + left.slice(end);
    }
  }
  return found.sort((a, b) => a.at - b.at);
}

/** The day a mention names, or nothing when it can't be one. Without a year it is the next such day. */
function dayOf(mention: Mention, order: Order, from: string): string | null {
  const [day, month] = "pair" in mention ? order === "dmy" ? mention.pair : [mention.pair[1], mention.pair[0]] : [mention.day, mention.month];
  const years = mention.year ? [mention.year] : [0, 1].map((more) => Number(from.slice(0, 4)) + more);
  const days = years.map((year) => iso(year, month, day)).filter(isIsoDate);
  const date = mention.year ? days[0] : days.find((candidate) => candidate >= from);
  if (!date) return null;
  return mention.weekday !== undefined && new Date(`${date}T00:00:00Z`).getUTCDay() !== mention.weekday ? null : date;
}

const NIGHTS = /(?<![\d.,/-])(\d{1,3})\s*(?:-\s*)?(?:nights?|nts?|คืน)(?!\p{L}*\s*ละ)/iu;

export function pastedDates(text: string, today: string): PastedDates {
  const all = mentionsIn(text);
  const labels = [...[...text.matchAll(CHECK_IN)].map((match) => ({ at: match.index, end: match.index + match[0].length, out: false })), ...[...text.matchAll(CHECK_OUT)].map((match) => ({ at: match.index, end: match.index + match[0].length, out: true }))].sort((a, b) => a.at - b.at);
  // What stands just before a date says what it is; "Check-in" after "Booked on" wins again.
  const dates = all.filter((mention) => {
    const start = Math.max(text.lastIndexOf("\n", mention.at - 1) + 1, mention.at - 60), said = text.slice(start, mention.at), other = said.search(OTHER);
    return other < 0 || labels.some((label) => label.at >= start + other && label.at < mention.at);
  });
  const after = (label: { end: number } | undefined) => label && dates.find((mention) => mention.at >= label.end && mention.at - label.end < 80);
  const next = (mention: Mention | undefined): Mention | undefined => mention && dates[dates.indexOf(mention) + 1];
  /** Which two dates could be the stay's, the likeliest first: every "check-in" with every "check-out", then without words. */
  const pairs = labels.filter((label) => !label.out).flatMap((into) => labels.filter((label) => label.out).map((out) => {
    const first = after(into), last = after(out);
    if (first !== last) return { first, last, labelled: true };
    // "Check-in  Check-out" over two dates side by side.
    return into.at < out.at ? { first, last: next(first), labelled: true } : { first: next(first), last: first, labelled: true };
  })).filter(({ first, last }) => first && last);
  const alone = { into: labels.find((label) => !label.out && after(label)), out: labels.find((label) => label.out && after(label)) };
  if (alone.into) pairs.push({ first: after(alone.into), last: next(after(alone.into)), labelled: false });
  else if (alone.out) pairs.push({ first: dates[dates.indexOf(after(alone.out)!) - 1], last: after(alone.out), labelled: false });
  pairs.push({ first: dates[0], last: dates[1], labelled: false });
  const nightsSaid = Number(NIGHTS.exec(text)?.[1] ?? 0);

  for (const { first, last, labelled } of pairs) {
    if (!first) continue;
    const read = (order: Order): StayDates | null => {
      const checkIn = dayOf(first, order, today);
      if (!checkIn) return null;
      const checkOut = last ? dayOf(last, order, addDaysIso(checkIn, 1)) : nightsSaid ? addDaysIso(checkIn, nightsSaid) : null;
      return checkOut && checkOut > checkIn && nightsBetweenIso(checkIn, checkOut) <= MAX_STAY_NIGHTS ? { checkIn, checkOut } : null;
    };
    const readings = [read("dmy"), read("mdy")].filter((one): one is StayDates => one !== null);
    const different = readings.filter((one, index) => readings.findIndex((other) => other.checkIn === one.checkIn && other.checkOut === one.checkOut) === index);
    const fits = (one: StayDates) => !nightsSaid || nightsBetweenIso(one.checkIn, one.checkOut) === nightsSaid;
    if (!different.length) continue;
    if (different.length === 1) return { dates: different[0], sure: labelled && Boolean(first.year && last?.year) && fits(different[0]) };
    // As many nights as the text says settles it, though it stays a guess; otherwise a person says which.
    const fitting = nightsSaid ? different.filter(fits) : [];
    return fitting.length === 1 ? { dates: fitting[0], sure: false } : { choices: different };
  }
  return null;
}
