import type { BookedThrough } from "convex/shared/bookedThrough";
import { normalizeGuestPhone } from "convex/shared/phone";
import { pastedDates, type PastedDates } from "./pasted-dates";

/**
 * Reads a booking out of text staff copied from a site's email, an agent or a chat, in English or Thai. Rules only, on
 * this device: nothing of the text is sent or kept. `sure` is for what the text labels itself; the rest is a guess that
 * somebody has to look at.
 */
type Found<T> = { value: T; sure: boolean };
export type PastedBooking = {
  name?: Found<string>; phone?: Found<string>; email?: Found<string>; guests?: Found<number>;
  dates?: PastedDates;
  /** In the smallest unit, as every price here. */
  total?: Found<{ amount: number; currency: string }>;
  through?: Found<BookedThrough>;
};

/** More than any confirmation. A longer text is something else, so nothing is read from it. */
export const MAX_PASTE = 20_000;

/** One kind of space, digit, dash and colon; what can't be seen goes. */
const plain = (text: string) => text.normalize("NFKC").replace(/[๐-๙]/g, (digit) => String(digit.charCodeAt(0) - 0x0e50)).replace(/\p{Cf}/gu, "").replace(/[^\S\n]+/g, " ").replace(/\r/g, "")
  // NFKC takes the Thai "ำ" apart, which the words below are written with.
  .replace(/ํา/g, "ำ");

/** "[12/1/27, 10:32] Anna: …" and "10:32 Anna …": when a message was sent is no date of a stay. */
const CHAT_LINE = /^\s*\[?(?:\d{1,4}[/.-]\d{1,2}[/.-]\d{2,4},?\s+)?\d{1,2}[:.]\d{2}(?::\d{2})?(?:\s*[ap]\.?m\.?)?\]?\s*(?:-\s*)?(?:([^:\n\d]{1,40}):\s)?/i;
const CHAT_DAY = /^\s*(?:\d{4}[/.]\d{1,2}[/.]\d{1,2}|\d{1,2}[/.]\d{1,2}[/.]\d{4})\s*\(?\p{L}{1,12}\.?\)?\s*$/u;

function withoutChatTimes(text: string) {
  const senders = new Set<string>();
  const lines = text.split("\n").map((line) => {
    if (CHAT_DAY.test(line)) return "";
    const match = CHAT_LINE.exec(line);
    if (!match) return line;
    // A line that only starts with a time ("14:00 check-in 12 Jan") keeps its words.
    if (match[1]) senders.add(match[1].trim());
    return line.slice(match[0].length);
  });
  return { text: lines.join("\n"), senders: [...senders] };
}

const NAME_LABEL = "(?:guest(?:['’]s)?(?: full)? name|name of (?:the )?guest|lead guest|main guest|primary guest|booker(?: name)?|booked by|reserved by|customer(?: name)?|full name|ชื่อ[- ]?(?:ผู้เข้าพัก|ผู้จอง|ลูกค้า|แขก|นามสกุล|สกุล)?|ผู้เข้าพัก|ผู้จอง|(?<!property |hotel |villa |room |agent |company |host |file |ชื่อ)name|guest)";
const LABELLED_NAME = new RegExp(`(?:^|\\n|[,;|] ?)\\s*${NAME_LABEL}\\s*(?::|-|\\n|(?<=ชื่อ[^\\n:]{0,12}) )\\s*([^\\n]{2,80})`, "iu");
const FIRST_NAME = /first name\s*[:-]?\s*\n?\s*([^\n]{1,50})/i, LAST_NAME = /(?:last name|surname|family name)\s*[:-]?\s*\n?\s*([^\n]{1,50})/i;
const WORD = "(?:\\p{Lu}\\.|\\p{Lu}[\\p{L}\\p{M}'’-]+)", WORDS = `${WORD}(?: ${WORD}){0,3}`;
const SAID_NAME = [
  new RegExp(`\\b(?:Mr|Mrs|Ms|Miss|Dr)\\.? (${WORDS})`, "u"),
  new RegExp(`(?:[Mm]y name is|[Tt]his is|[Ii]['’]?m|[Ii] am|[Nn]ame'?s) (${WORDS})`, "u"),
  new RegExp(`(?:^|\\n|[!.] )(${WORDS}) (?:arrives|is arriving|has booked|booked|will arrive|'s reservation)`, "u"),
  new RegExp(`(?:[Rr]eservation|[Bb]ooking) (?:for|from|by) (${WORDS})`, "u"),
  /(?:ผม|ดิฉัน|หนู|ฉัน)ชื่อ\s*([\u0e00-\u0e7f]{2,30}(?: [\u0e00-\u0e7f]{2,30})?)/u,
  /คุณ\s?([\u0e00-\u0e7f]{2,30}(?: [\u0e00-\u0e7f]{2,30})?)/u,
];
/** Words that follow "Guest:" or "Name:" and are no name. */
const NO_NAME = /^(?:details?|information|info|name|names?|confirmed|reservation|booking|check|arrival|total|guests?|adults?|n\/?a|none|\d.*|ข้อมูล.*|จำนวน.*|กี่.*)$/i;

function cleanName(text: string | undefined): string | undefined {
  if (!text) return undefined;
  const name = text.split(/[,;|(<\t]| - | – |\s{2,}|\b(?:tel|phone|mobile|email|check|from|for|with|and I)\b|โทร|เบอร์|เข้าพัก|จำนวน|ครับ|ค่ะ|คะ|นะ|จะ|ขอ|จอง|\d/i)[0]
    .replace(/^คุณ\s*/, "").replace(/^[\s:.*•-]+|[\s:.*•-]+$/g, "");
  return name.length >= 2 && name.length <= 80 && /\p{L}/u.test(name) && !NO_NAME.test(name) ? name : undefined;
}

function nameIn(text: string, senders: string[]): Found<string> | undefined {
  const first = cleanName(FIRST_NAME.exec(text)?.[1]), last = cleanName(LAST_NAME.exec(text)?.[1]);
  if (first && last) return { value: `${first} ${last}`, sure: true };
  const labelled = cleanName(LABELLED_NAME.exec(text)?.[1]);
  if (labelled) return { value: labelled, sure: true };
  for (const said of SAID_NAME) {
    const name = cleanName(said.exec(text)?.[1]);
    if (name) return { value: name, sure: false };
  }
  // A chat with one name in it is the guest's; with two, one of them is us.
  const sender = senders.length === 1 ? cleanName(senders[0]) : undefined;
  return sender ? { value: sender, sure: false } : undefined;
}

/** The sites' own addresses, not the guest's. A forwarding address made for the guest is the guest's. */
const SITE_MAIL = /^(?:no-?reply|do-?not-?reply|automated|support|service|customer\.?service|reservations?|info|help|express)@|@(?:[\w.-]*\.)?(?:airbnb|agoda|booking|expedia|trip)\.com$/i;
function emailIn(text: string): Found<string> | undefined {
  const all = [...new Set([...text.matchAll(/(?<![\w.+-])[\w.+-]{1,64}@[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63}){1,6}/gi)].map(([email]) => email.replace(/\.$/, "").toLowerCase()))];
  const theirs = all.filter((email) => /@guest\.booking\.com$/.test(email) || !SITE_MAIL.test(email));
  return theirs.length ? { value: theirs[0], sure: theirs.length === 1 } : undefined;
}

const PHONE_LABEL = /(?:phone(?: number)?|telephone|tel|mobile|cell|whatsapp|contact(?: number)?|my number(?: is)?|โทรศัพท์|โทร|เบอร์(?:โทร|ติดต่อ|มือถือ)?|มือถือ)[^\d+\n]{0,20}\n?\s*(\+?\(?\d[\d ().-]{6,20}\d)/gi;
const ANY_PHONE = /(?<![\d.,/-])(\+\d[\d ().-]{7,18}\d|0[1-9](?:[ -]?\d){7,8})(?![\d/])/g;
/** Numbers a site gives a booking look like phones. */
const NOT_A_PHONE = /(?:confirmation|booking|reservation|itinerary|reference|invoice|order|property|account|หมายเลขการจอง|เลขที่|เลขบัญชี|บัญชี)[^\n]{0,30}$/i;
function phoneIn(text: string): Found<string> | undefined {
  for (const [, number] of text.matchAll(PHONE_LABEL)) {
    const value = normalizeGuestPhone(number);
    if (value) return { value, sure: true };
  }
  for (const match of text.matchAll(ANY_PHONE)) {
    const value = NOT_A_PHONE.test(text.slice(Math.max(0, match.index - 60), match.index)) ? undefined : normalizeGuestPhone(match[1]);
    if (value) return { value, sure: false };
  }
  return undefined;
}

function guestsIn(text: string): Found<number> | undefined {
  const count = (pattern: RegExp) => Number(pattern.exec(text)?.slice(1).find(Boolean) ?? 0);
  const adults = count(/adults?\s*:\s*(\d{1,2})/i) || count(/(?<![\d./-])(\d{1,2})\s*adults?|adults?\s*[x-]\s*(\d{1,2})|ผู้ใหญ่\s*:?\s*(\d{1,2})/i);
  const children = count(/(?:child(?:ren)?|kids?)\s*:\s*(\d{1,2})/i) || count(/(?<![\d./-])(\d{1,2})\s*(?:child(?:ren)?|kids?)|child(?:ren)?\s*[x-]\s*(\d{1,2})|เด็ก\s*:?\s*(\d{1,2})(?!\s*(?:ขวบ|ปี))/i);
  // A child may be a baby who doesn't count.
  if (adults) return { value: adults + children, sure: children === 0 };
  const labelled = count(/(?:number of guests|total guests|guests|occupancy|จำนวนผู้เข้าพัก|ผู้เข้าพัก|จำนวน)\s*[:\n]\s*(\d{1,2})(?!\d|\s*(?:nights?|คืน))/i);
  if (labelled) return { value: labelled, sure: true };
  const said = count(/(?<![\d./-])(\d{1,2})\s*(?:guests?|people|persons?|pax|ท่าน|คน)/i) || count(/(?:for|พัก)\s+(\d{1,2})(?=\s*(?:$|[,.!\n]))/i);
  return said ? { value: said, sure: false } : undefined;
}

const CURRENCIES: [RegExp, string][] = [[/฿|\bthb\b|\bbaht\b|บาท/i, "THB"], [/us\$|\busd\b/i, "USD"], [/€|\beur\b/i, "EUR"], [/£|\bgbp\b/i, "GBP"], [/\bsgd\b|s\$/i, "SGD"], [/\baud\b|a\$/i, "AUD"], [/\$/, "USD"]];
const MARK = "(?:฿|US\\$|S\\$|A\\$|\\$|€|£|\\b(?:THB|USD|EUR|GBP|SGD|AUD|Baht)\\b|บาท)";
/** "12,500", "12.500,00", "12 500" and "12'500": what stands between the thousands differs by country. */
const NUMBER = "\\d{1,3}(?:[,. '’]\\d{3})+(?!\\d)(?:[.,]\\d{1,2})?|\\d+(?:[.,]\\d{1,2})?";
const TOTAL_LABEL = "(?:grand total|total(?: price| amount| cost| charge| to pay)?|reference sell rate|amount(?: to collect| due)?|ยอดรวม(?:ทั้งหมด)?|ราคารวม|รวมทั้งหมด|รวมทั้งสิ้น|ทั้งหมด)";
/** Between the word and the amount: brackets, a currency, "(3 nights)"; not another word such as "guests". */
const LABELLED_TOTAL = new RegExp(`${TOTAL_LABEL}\\s*(?:\\([^)\\n]{0,24}\\))?\\s*[:=-]?\\s*\\n?\\s*(${MARK})?\\s*(${NUMBER})\\s*(${MARK})?(?!\\s*(?:nights?|guests?|adults?|people|คืน|คน|ท่าน|%)|[\\d/])`, "giu");
const ANY_AMOUNT = new RegExp(`(?:(${MARK})\\s*(${NUMBER})|(?<![\\d/.,-])(${NUMBER})\\s*(${MARK}))(?!\\s*(?:/|per|a night|ต่อ|\\s*x\\b))`, "giu");

/** The amount in the smallest unit. */
function minor(text: string): number {
  const cents = /[.,](\d{1,2})$/.exec(text), whole = (cents ? text.slice(0, cents.index) : text).replace(/[., '’]/g, "");
  return Number(whole) * 100 + Number((cents?.[1] ?? "0").padEnd(2, "0"));
}
const currencyOf = (mark: string | undefined) => mark ? CURRENCIES.find(([pattern]) => pattern.test(mark))?.[1] : undefined;

function totalIn(text: string): PastedBooking["total"] {
  const labelled = [...text.matchAll(LABELLED_TOTAL)].map((match) => ({ amount: minor(match[2]), currency: currencyOf(match[1] ?? match[3]) ?? currencyOf(/\(([^)\n]{1,8})\)/.exec(match[0])?.[1]), /** Digits or a "k" right behind it: it may be more than what was read. */ whole: !/^(?: ?['’]?\d|k\b)/i.test(text.slice(match.index + match[0].length)) })).filter(({ amount }) => amount > 0);
  if (labelled.length) {
    const [first] = labelled;
    return { value: { amount: first.amount, currency: first.currency ?? "THB" }, sure: first.currency !== undefined && labelled.every(({ amount, whole }) => whole && amount === first.amount) };
  }
  // What a night costs is not what the stay costs.
  const amounts = [...text.matchAll(ANY_AMOUNT)].filter((match) => !/(?:คืนละ|per night|nightly|a night|deposit|มัดจำ|fee|ค่า)[^\d\n]{0,12}$/i.test(text.slice(Math.max(0, match.index - 30), match.index)))
    .map((match) => ({ amount: minor(match[2] ?? match[3]), currency: currencyOf(match[1] ?? match[4])! })).filter(({ amount }) => amount > 0);
  const most = amounts.sort((a, b) => b.amount - a.amount)[0];
  return most ? { value: most, sure: false } : undefined;
}

const SITE_WORDS: [BookedThrough, RegExp][] = [["airbnb", /air\s?bnb|แอร์บีเอ็นบี/gi], ["booking_com", /booking\.com|บุ๊?กกิ้ง\s?ดอทคอม/gi], ["agoda", /agoda|อโกด้า/gi], ["expedia", /expedia/gi], ["trip_com", /(?<![\w.])trip\.com/gi]];
function throughIn(text: string, chat: boolean): Found<BookedThrough> | undefined {
  const named = SITE_WORDS.map(([value, words]) => ({ value, times: [...text.matchAll(words)].length })).filter(({ times }) => times).sort((a, b) => b.times - a.times);
  // A guest who writes that they saw us on a site did not book there.
  if (named.length) return { value: named[0].value, sure: named.length === 1 && !chat && /confirm|reserv|itinerary|ยืนยัน|หมายเลขการจอง/i.test(text) };
  if (/whats\s?app/i.test(text)) return { value: "whatsapp", sure: false };
  return /(?<![\w.])LINE(?![\w.])|ไลน์/.test(text) ? { value: "line", sure: false } : undefined;
}

export function readPastedBooking(raw: string, today: string): PastedBooking {
  const { text, senders } = withoutChatTimes(plain(raw.slice(0, MAX_PASTE)));
  const found: PastedBooking = {
    name: nameIn(text, senders), phone: phoneIn(text), email: emailIn(text), guests: guestsIn(text), dates: pastedDates(text, today) ?? undefined,
    total: totalIn(text), through: throughIn(text, senders.length > 0),
  };
  return Object.fromEntries(Object.entries(found).filter(([, value]) => value !== undefined));
}
