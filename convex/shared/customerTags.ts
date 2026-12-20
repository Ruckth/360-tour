import { v, type Infer } from 'convex/values';

/**
 * Customer tags (Customers redesign PR 2): the rules the browser and the server share, so the picker
 * says what the server will refuse before staff try. Tags are staff-only; guests never see them.
 */

/** Most tags one customer can carry; a customer merge keeps to it too. */
export const TAGS_PER_CUSTOMER = 20;
/** Most tags the resort can have, archived ones included (merge two tags to free a place). */
export const TAGS_TOTAL = 300;
/** Longest tag name, in characters after trimming. */
export const TAG_NAME_MAX = 32;

/** The 8 tag colours. The browser maps each to a light and a dark token (src/components/ui/tag-chip). */
export const TAG_COLORS = ['grey', 'rose', 'orange', 'amber', 'green', 'teal', 'blue', 'violet'] as const;
export type TagColor = (typeof TAG_COLORS)[number];
export const tagColorValidator = v.union(
	v.literal('grey'), v.literal('rose'), v.literal('orange'), v.literal('amber'),
	v.literal('green'), v.literal('teal'), v.literal('blue'), v.literal('violet'),
);
// The validator and the list name the same colours.
const sameColors: Infer<typeof tagColorValidator> extends TagColor ? TagColor extends Infer<typeof tagColorValidator> ? true : never : never = true;
void sameColors;

/** A tag name as staff typed it, tidied: trimmed, with runs of spaces made one. */
export function tagName(raw: string) {
	return raw.normalize('NFC').trim().replace(/\s+/g, ' ');
}

/** What makes two names the same tag: "Sea view", " sea  VIEW " and "SEA VIEW" share one key. */
export function tagNameKey(raw: string) {
	return tagName(raw).toLowerCase();
}

/** Why this name can't be a tag, in words staff can act on; null when it can. */
export function tagNameProblem(raw: string): string | null {
	const name = tagName(raw);
	if (!name) return 'Enter a tag name.';
	// Code points, so an emoji or a Thai combining mark counts as the characters staff see it as.
	if ([...name].length > TAG_NAME_MAX) return `Keep tag names to ${TAG_NAME_MAX} characters.`;
	return null;
}

export const TAG_CAP_CUSTOMER = `A customer can have up to ${TAGS_PER_CUSTOMER} tags. Remove one first.`;
export const TAG_CAP_TOTAL = `You have ${TAGS_TOTAL} tags, the most allowed. Merge two tags to make room.`;
