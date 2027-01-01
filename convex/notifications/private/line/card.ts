/** A booking message on LINE as one picture card, made from the lines of its text: the same facts and the same links, nothing more. */
import { guestSiteBase } from '../../../bookings/model';
import { signedMessagingImage, usableMessagingImage } from '../../../messaging/model';
import { LINE_CARD_GREEN, type LineCard } from '../../../shared/notifications/lineCard';
import type { Content } from '../content';

/** LINE's limits (Messaging API, Flex Message): the words of a notification or an old phone, a button's label, a link. */
const ALT_MAX = 1500, LABEL_MAX = 40, LINK_MAX = 2000;

/** One line of a message. `dates`: beside the villa's name in `text`. `url`: after the words in `text`, or alone. */
export type Line = { text: string; dates?: string; url?: string };

export const asText = (lines: readonly Line[]) => lines.map(({ text, dates, url }) => dates ? `${text} · ${dates}` : url ? text ? `${text}: ${url}` : url : text).join('\n');

/**
 * Null when the text has to go: no picture of the one villa it is about, too long, or a link the email has no button for.
 * The buttons stand in the email's order, so the one that matters is the first here too.
 */
export function lineCard([title, ...lines]: readonly Line[], content: Pick<Content, 'photo' | 'blocks'>, link: (href: string) => string): LineCard | null {
	const site = guestSiteBase(), photo = site && content.photo && usableMessagingImage(content.photo, site);
	if (!photo || asText([title, ...lines]).length > ALT_MAX) return null;
	const urls = new Set(lines.flatMap(({ url }) => url ?? []));
	const buttons = content.blocks.flatMap((block) => block.type === 'button' ? [{ label: block.label, url: link(block.href) }] : [])
		.filter((button, index, all) => urls.has(button.url) && all.findIndex((one) => one.url === button.url) === index);
	if (buttons.length !== urls.size || buttons.some(({ label, url }) => label.length > LABEL_MAX || url.length > LINK_MAX)) return null;
	const facts = lines.flatMap(({ text, dates, url }): LineCard['facts'] => url ? [] : dates
		// The title mostly names the villa already.
		? [...(title.text.includes(text) ? [] : [{ text }]), { text: dates, large: true }]
		: text.split('\n').filter(Boolean).map((line) => ({ text: line })));
	return { photo, title: title.text, facts, buttons };
}

/** What LINE is sent for it; null when its picture can't be signed. The text is what a notification and an old phone show. */
export async function cardMessage(card: LineCard, altText: string) {
	const site = guestSiteBase(), url = site && await signedMessagingImage(card.photo, site);
	if (!url) return null;
	return {
		type: 'flex', altText,
		contents: {
			type: 'bubble', size: 'mega',
			hero: { type: 'image', url, size: 'full', aspectRatio: '20:13', aspectMode: 'cover' },
			body: { type: 'box', layout: 'vertical', spacing: 'md', contents: [
				{ type: 'text', text: card.title, weight: 'bold', size: 'md', wrap: true },
				...card.facts.map(({ text, large }) => large ? { type: 'text', text, weight: 'bold', size: 'xl', wrap: true } : { type: 'text', text, size: 'sm', color: '#555555', wrap: true }),
			] },
			...(card.buttons.length ? { footer: { type: 'box', layout: 'vertical', spacing: 'sm', contents: card.buttons.map(({ label, url: uri }, index) => ({
				type: 'button', style: index === 0 ? 'primary' : 'link', color: LINE_CARD_GREEN, action: { type: 'uri', label, uri },
			})) } } : {}),
		},
	};
}
