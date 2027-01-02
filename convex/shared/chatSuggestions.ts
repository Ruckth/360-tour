/** The finite set of question chips shared by browser selection and tracking. */
export const STATIC_SUGGESTION_KEYS = [
	'availability', 'totalPrice', 'direct', 'tour', 'guests', 'contact',
	'couple', 'family', 'cancellation', 'airport', 'amenitiesIncluded', 'location', 'spa', 'times', 'directions'
] as const;

export type StaticSuggestionKey = (typeof STATIC_SUGGESTION_KEYS)[number];


export function normalizeSuggestedQuestion(value: string) {
  return value
    .normalize("NFKC")
    .trim()
    .toLocaleLowerCase()
    .replace(/\bwhat['’`]?s\b/g, "what is")
    .replace(/\bwho['’`]?s\b/g, "who is")
    .replace(/\bwhere['’`]?s\b/g, "where is")
    .replace(/\bwhen['’`]?s\b/g, "when is")
    .replace(/\bhow['’`]?s\b/g, "how is")
    .replace(/['’`]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

