/**
 * The version of the consent wording a customer agrees to (messages/health/<language>.json, `Consent`).
 * Change the version with any change of the English wording: each recorded agreement names it.
 */
export const HEALTH_CONSENT_VERSION = '2026-12-draft-1';

/** The agreement's words in the order they are shown, from one language's `HealthConsent` messages. */
export const consentWords = (text: { title: string; intro: string; kept: string; who: string; no: string; withdraw: string; rights: string; agree: string }) =>
  ({ title: text.title, paragraphs: [text.intro, text.kept, text.who, text.no, text.withdraw, text.rights], agree: text.agree });
