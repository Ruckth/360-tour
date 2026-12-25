/** The person's own words, and finding them inside other text. */
import { asciiPhoneText, phoneMatchDigits } from '../../../shared/phone';

/** What rows that must stay call the person. */
export const ERASED_NAME = 'Erased customer';

export type Contacts = { phones: string[]; emails: string[] };
export type Words = Contacts & { names: string[] };
/**
 * Kept on the job only until the erasing ends. `names`, `phones` and `emails` are from the profile, now
 * and before: they say what is theirs on a row of their own. `now` and `before` are what other rows are
 * searched with; a number or address that is somebody else's too is in neither (others.ts).
 */
export type Identity = Words & {
  now: Contacts;
  before: Contacts;
  /** Invite codes: they begin with the person's first name. */
  codes: string[];
  /** Addresses of theirs that are also a staff member's, a partner's, a supplier's or the resort's own. */
  resort?: string[];
};

const emptyWords = (): Words => ({ names: [], phones: [], emails: [] });
export const emptyIdentity = (): Identity => ({ ...emptyWords(), now: { phones: [], emails: [] }, before: { phones: [], emails: [] }, codes: [] });

/** Polite forms written before a Thai name, longest first. */
const HONORIFIC = 'นางสาว|คุณ|นาย|นาง';
const LEADING_HONORIFIC = new RegExp(`^(?:${HONORIFIC})\\s*(?=.{2})`, 'u');
/** Latin letters without their accents, one for one, so every character keeps its place. The text is in its composed form (NFC). */
const plainLetters = (text: string) => text.replace(/\p{Script=Latin}/gu, letter => letter.length === 1 ? letter.normalize('NFD')[0] : letter);
/** A name as names are compared: "José" and "Jose" are one. */
export const cleanName = (name: unknown) => typeof name === 'string' ? plainLetters(name.normalize('NFC')).trim().replace(/\s+/g, ' ').toLowerCase().replace(LEADING_HONORIFIC, '') : '';
export const cleanEmail = (email: unknown) => typeof email === 'string' && email.includes('@') ? email.trim().toLowerCase() : '';

/** Thai digits as Western ones, long dashes and no-break spaces as plain ones; every character keeps its place. */
const plainPhone = (text: string) => asciiPhoneText(text).replace(/[๐-๙]/g, digit => String(digit.charCodeAt(0) - 0x0e50));

/** Every digit form one number is stored or written in; none for something too short to be a whole number. */
export const phoneForms = (phone: unknown): string[] => {
  if (typeof phone !== 'string') return [];
  const digits = plainPhone(phone).replace(/\D/g, '');
  return digits.length < 8 ? [] : [...new Set([digits, ...phoneMatchDigits(plainPhone(phone))])];
};

const push = (into: string[], values: readonly string[]) => { for (const value of values) if (!into.includes(value)) into.push(value); };
export function addContacts(into: Contacts, from: { phone?: unknown; email?: unknown }) {
  push(into.phones, phoneForms(from.phone));
  push(into.emails, [cleanEmail(from.email)].filter(Boolean));
}
export function addWords(into: Words, from: { name?: unknown; phone?: unknown; email?: unknown }) {
  const name = cleanName(from.name);
  if (name.length >= 2 && name !== ERASED_NAME.toLowerCase()) push(into.names, [name]);
  addContacts(into, from);
}

/** The same person's name written shorter or longer: one holds every word of the other. */
export function nameFits(name: unknown, names: readonly string[]) {
  const words = cleanName(name).split(' ').filter(Boolean);
  if (!words.length) return false;
  return names.some(known => {
    const own = known.split(' ');
    return words.every(word => own.includes(word)) || own.every(word => words.includes(word));
  });
}

/** The whole of one of the names is in there, in any order; a name of one word only when nothing else is. */
export function holdsName(written: readonly unknown[], names: readonly string[]) {
  const values = written.map(cleanName).filter(Boolean);
  const words = new Set(values.flatMap(value => value.split(/[\s,]+/)));
  return names.some(name => name.includes(' ') ? name.split(' ').every(word => words.has(word)) : values.includes(name));
}

export const hasPhone = (value: unknown, words: Contacts) => phoneForms(value).some(form => words.phones.includes(form));
export const hasEmail = (value: unknown, words: Contacts) => words.emails.includes(cleanEmail(value));

// ---------------------------------------------------------------- words inside free text

type Span = [start: number, end: number];
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Scripts written without spaces between words: a name in them has no edge to look for. */
const UNSPACED = /[\p{Script=Thai}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

const spans = (text: string, patterns: readonly RegExp[]): Span[] =>
  patterns.flatMap(pattern => [...text.matchAll(pattern)].map((match): Span => [match.index, match.index + match[0].length]));

/** A number however it is spaced or punctuated, also glued to letters, never part of a longer run of digits. */
const phonePattern = (phone: string) => new RegExp(`(?<!\\d)(?:\\+\\s?)?\\(?${phone.replace(/\D/g, '').split('').join('[ \\t().\\-/]{0,3}')}(?!\\d)`, 'g');
const emailPattern = (email: string) => new RegExp(`(?<![\\w.+-])${escape(email)}(?![\\w-])`, 'gi');
/** The ways one name is written: in order, "Last, First", with a polite form in front, Thai without spaces. */
function namePattern(name: string) {
  const words = name.split(' ').map(escape);
  const unspaced = UNSPACED.test(name);
  const gap = unspaced ? '\\s*' : '\\s+';
  const forms = [words.join(gap), ...words.length > 1 ? [`${words[words.length - 1]}\\s*,\\s*${words.slice(0, -1).join(gap)}`] : []].join('|');
  const body = `(?:(?:${HONORIFIC})\\s*)?(?:${forms})`;
  return new RegExp(unspaced ? body : `(?<![\\p{Script=Latin}\\p{M}\\p{N}])${body}(?![\\p{Script=Latin}\\p{M}\\p{N}])`, 'giu');
}
const codePattern = (code: string) => new RegExp(`(?<![\\w-])${escape(code)}(?![\\w-])`, 'gi');

const contactSpans = (contacts: Contacts) => {
  const phones = contacts.phones.filter(phone => /\d{8}/.test(phone.replace(/\D/g, ''))).map(phonePattern), emails = contacts.emails.map(emailPattern);
  return (text: string) => [...spans(text, emails), ...phones.length && /[\d๐-๙]/.test(text) ? spans(plainPhone(text), phones) : []];
};

/** Finds and takes out one person's words; its patterns are built once for a whole step. */
export type Finder = ReturnType<typeof finder>;
export function finder(identity: Identity) {
  const known = contactSpans({ phones: [...new Set([...identity.phones, ...identity.now.phones, ...identity.before.phones])], emails: [...new Set([...identity.emails, ...identity.now.emails, ...identity.before.emails])] });
  const now = contactSpans(identity.now), before = contactSpans(identity.before);
  const patterns = identity.names.filter(name => name.length >= 2).map(namePattern), codes = identity.codes.map(codePattern);
  const names = (text: string) => spans(plainLetters(text), patterns);
  const signed = identity.emails.filter(email => !identity.resort?.includes(email)).map(emailPattern);
  const signedSearched = [...identity.now.emails, ...identity.before.emails].map(emailPattern);
  const searched = (text: string) => [...now(text), ...before(text), ...names(text), ...spans(text, codes)];
  const taken = (find: (text: string) => Span[]) => (value: string) => {
    const text = value.normalize('NFC'), found = find(text);
    return found.length ? replaced(text, found) : value;
  };
  return {
    now: (text: string) => now(text.normalize('NFC')).length > 0,
    before: (text: string) => before(text.normalize('NFC')).length > 0,
    name: (text: string) => names(text.normalize('NFC')).length > 0,
    code: (text: string) => spans(text, codes).length > 0,
    /** Text on a row of theirs without their numbers, addresses, names and codes; the very same text when none is in it. */
    without: taken(text => [...known(text), ...names(text), ...spans(text, codes)]),
    /** The same on anybody else's row: a number that is somebody else's too stays. */
    withoutSearched: taken(searched),
    /** Where it says who acted: only their own address goes, and never one of the resort's staff. */
    withoutAddress: taken(text => spans(text, signed)),
    /** The same on anybody else's row. */
    withoutSearchedAddress: taken(text => spans(text, signedSearched)),
    /** The words around the first of theirs in the text, for the owner to judge by. */
    around: (value: string) => {
      const text = value.normalize('NFC'), [first] = searched(text).sort((a, b) => a[0] - b[0]);
      if (!first) return null;
      const from = Math.max(0, first[0] - 40), to = Math.min(text.length, first[1] + 40);
      return `${from ? '…' : ''}${text.slice(from, to).trim()}${to < text.length ? '…' : ''}`;
    },
  };
}

function replaced(text: string, found: Span[]) {
  const merged: Span[] = [];
  for (const span of [...found].sort((a, b) => a[0] - b[0])) {
    const last = merged[merged.length - 1];
    if (last && span[0] <= last[1]) last[1] = Math.max(last[1], span[1]);
    else merged.push([...span]);
  }
  let out = '', from = 0;
  for (const [start, end] of merged) { out += text.slice(from, start) + ERASED_NAME; from = end; }
  return out + text.slice(from);
}
