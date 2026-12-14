/** Unpaired surrogates, which Convex rejects in a stored or returned string (what `String#toWellFormed` replaces; not in our ES2021 lib). */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** At most `max` UTF-16 units. Never ends inside a surrogate pair (an emoji at the boundary is dropped whole), and always well-formed. */
export function clipText(value: string, max: number): string {
  const end = value.length > max && /[\uD800-\uDBFF]/.test(value.charAt(max - 1)) ? max - 1 : max;
  return value.slice(0, end).replace(LONE_SURROGATE, '�');
}
