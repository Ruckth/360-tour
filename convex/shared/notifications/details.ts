import { canonicalPhone } from '../phone';
import { MESSAGE_LANGUAGES, type MessageLanguage } from '../guestProfileOptions';

const supported = (tag: string | undefined) => MESSAGE_LANGUAGES.find((locale) => locale === tag);

/** A browser's first language (`de-DE, de, en`) as one of ours. Only simplified Chinese is written. */
function browserLocale(browserLanguage: string | undefined): MessageLanguage | undefined {
	const tag = browserLanguage?.split(',')[0]?.trim();
	if (!tag) return undefined;
	if (/^zh(-(CN|SG|Hans).*)?$/i.test(tag)) return 'zh-CN';
	return supported(tag.split('-')[0]?.toLowerCase());
}

/** Traditional forms that simplified Chinese never writes; we have no traditional texts. */
const TRADITIONAL = /[們這個嗎請訂預間時麼還會來對說幾錢謝問臺灣樓點過後為無與體]/u;

/** The language of a script nothing else is written in, when most of the letters are in it. Accents say nothing. */
function scriptLanguage(words: string): MessageLanguage | undefined {
	const letters = words.match(/\p{L}/gu)?.length ?? 0;
	const most = (script: RegExp) => (words.match(script)?.length ?? 0) * 2 > letters;
	if (most(/(?=\p{L})\p{Script=Thai}/gu)) return 'th';
	if (most(/(?=\p{L})\p{Script=Devanagari}/gu)) return 'hi';
	if (most(/(?=\p{L})\p{Script=Cyrillic}/gu)) return 'ru';
	if (most(/(?=\p{L})\p{Script=Hangul}/gu)) return 'ko';
	if (!most(/(?=\p{L})[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]/gu)) return undefined;
	if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(words)) return 'ja';
	return TRADITIONAL.test(words) ? undefined : 'zh-CN';
}

/** Words common in English chats and not in our other Latin-script languages. */
const ENGLISH = /\b(the|is|are|you|and|please|yes|hello|hi|thanks|thank|my|what|how|with|for|can|would|like|have|book)\b/i;

/**
 * A hint at a chat's language, for `noticedLocale`: an unmistakable script the guest mostly wrote in, else
 * the site language in the page path, else undefined or the browser's.
 */
export function chatLanguage(chat: { words: string; path?: string; browserLanguage?: string }): MessageLanguage | undefined {
	const written = scriptLanguage(chat.words) ?? supported(chat.path?.split(/[?#]/)[0]?.split('/')[1]);
	if (written) return written;
	// A page without a language in its path is the English site, which visitors with any browser get: trust
	// the browser only when the guest's own words don't say they are writing English.
	return ENGLISH.test(chat.words) ? undefined : browserLocale(chat.browserLanguage);
}

/** The language the new booking messages are written in: chosen, else noticed, else English. Nothing sends them yet. */
export function messageLocale(record: { guestLocale?: MessageLanguage; noticedLocale?: MessageLanguage }): MessageLanguage {
	return record.guestLocale ?? record.noticedLocale ?? 'en';
}

/** Whether two stored phone numbers are different numbers (not one number typed differently). A WhatsApp yes is for one number. */
export function phoneChanged(before: string, after: string): boolean {
	const key = (phone: string) => canonicalPhone(phone) ?? phone.replace(/\D/g, '');
	return key(before) !== key(after);
}
