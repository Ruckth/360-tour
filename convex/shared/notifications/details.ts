import { detectReplyLocale } from '../conciergeCopy';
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

/**
 * The language of a chat: what the guest wrote when it reads as another language than English (Latin text
 * with no telling letters reads as English), else the site language of the page they chat on, else English
 * if they wrote words, else the browser's. Undefined when nothing says.
 */
export function chatLanguage(chat: { words: string; path?: string; browserLanguage?: string }): MessageLanguage | undefined {
	const written = /\p{L}/u.test(chat.words) ? detectReplyLocale(chat.words) : undefined;
	if (written && written !== 'en') return supported(written);
	const page = supported(chat.path?.split('/')[1]);
	if (page) return page;
	return written ? 'en' : browserLocale(chat.browserLanguage);
}

/** Whether two stored phone numbers are different numbers (not one number typed differently). A WhatsApp yes is for one number. */
export function phoneChanged(before: string, after: string): boolean {
	const key = (phone: string) => canonicalPhone(phone) ?? phone.replace(/\D/g, '');
	return key(before) !== key(after);
}
