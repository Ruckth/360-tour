import { v, type Infer } from 'convex/values';
import { messageLanguage } from '../shared/guestProfileOptions';
import { answerValue, sensitivity, STEP_KINDS } from '../shared/visitActivities';

/** Stored shapes of the customer visit page, shared by its tables and its endpoints' arguments and answers. */

const oneOf = <T extends string>(...values: T[]) => v.union(...values.map(value => v.literal(value)));

// ---------------------------------------------------------------- shared small shapes

/** Who did it, as staff read it. Emails stay in the tables; endpoints answer with a name. */
export const byAt = { by: v.string(), at: v.number() };
export const language = messageLanguage;
/** What maskContact (shared/phone) leaves of a phone or email. */
export const maskedContact = v.union(
  v.object({ kind: v.literal('phone'), last4: v.string() }), v.object({ kind: v.literal('email'), masked: v.string() }),
  v.object({ kind: v.literal('phoneOnFile') }), v.object({ kind: v.literal('none') }),
);
export const formPin = v.object({ formKey: v.string(), version: v.number() });
export const stepRecord = v.object({ id: v.string(), state: oneOf('done', 'skipped'), ...byAt });
/** Form keys missing when staff started anyway (D1): never what an answer said. */
export const startedWithout = v.object({ missing: v.array(v.string()), ...byAt });
/** The new answers of this visit that whoever started it had read (visits/visit:start), and the warnings that hold their words. */
export const startedWith = v.object({ warningIds: v.array(v.id('customerWarnings')), answerIds: v.optional(v.array(v.id('visitFormAnswers'))), ...byAt });
/** A Yes answered on this visit that nobody has read yet: which answer, whose words are shown, and the warning it wrote. */
export const unreadAnswer = v.object({
  formKey: v.string(), questionKey: v.string(), answerId: v.id('visitFormAnswers'), warningId: v.id('customerWarnings'),
  /** Answered while the treatment was running: it doesn't hold up the finish. Gone when a treatment starts again (recordStart). */
  whileRunning: v.optional(v.literal(true)),
});
export type UnreadAnswer = Infer<typeof unreadAnswer>;
export const stepKind = v.union(...STEP_KINDS.map(kind => v.literal(kind)));

/**
 * Sent with every write on a visit: what the page was showing. `customerId` null = no customer linked;
 * `booking`: its day and service (bookingOf, a word of the server's own); `revision` 0 = nothing saved yet.
 * requireVisitWrite checks the person and the booking, ensureVisit the revision.
 */
export const seen = v.object({ customerId: v.union(v.id('customers'), v.null()), booking: v.string(), revision: v.number() });
export type Seen = Infer<typeof seen>;

// ---------------------------------------------------------------- answers and warnings

export const answers = v.record(v.string(), answerValue);
/** All a form keeps when its health answers may not be stored (CONTRACTS 7). */
export const answerOutcome = oneOf('clear', 'care');
export const warningRule = oneOf('gentle', 'hold');
export const warningSource = v.union(
  v.object({ kind: v.literal('manual') }),
  v.object({ kind: v.literal('form'), answerId: v.id('visitFormAnswers'), questionKey: v.string() }),
  v.object({ kind: v.literal('review'), reviewId: v.id('healthReviews') }),
);
export { sensitivity };

// ---------------------------------------------------------------- body map and notes

export const bodySpot = v.object({ side: oneOf('front', 'back'), zone: v.string(), mark: oneOf('focus', 'avoid') });
export const pressure = oneOf('gentle', 'medium', 'firm');
export const mapFields = { spots: v.array(bodySpot), pressure: v.optional(pressure), scent: v.optional(v.string()), note: v.optional(v.string()) };
export const noteFields = { text: v.string(), quick: v.array(v.string()) };

// ---------------------------------------------------------------- files

/** Passport and ID pictures have no kind: they are never stored (D7). Signatures can't be deleted from the page. */
export const fileKind = oneOf('photo', 'scan', 'lab', 'document', 'signature');
export const fileAngle = oneOf('front', 'back', 'left', 'right', 'close');
export const fileType = oneOf('image/jpeg', 'image/png', 'image/webp', 'application/pdf');
const point = v.object({ x: v.number(), y: v.number() });
/** Drawn over a picture, in fractions of its width and height; the picture itself never changes. */
export const fileMark = v.object({ tool: oneOf('pen', 'line', 'circle', 'arrow', 'text'), color: v.string(), points: v.array(point), text: v.optional(v.string()) });
export const filePurpose = v.object({
  kind: fileKind,
  /** The activity the file belongs to. */
  area: v.string(),
  angle: v.optional(fileAngle),
  /** The visit's address (shared/visitKey); its record may not exist yet. */
  visit: v.optional(v.string()),
  /** With `visit`: the day and service the page showed (bookingOf). */
  booking: v.optional(v.string()),
  name: v.optional(v.string()),
  sensitivity,
});

// ---------------------------------------------------------------- health

export const consentState = oneOf('agreed', 'withdrawn');
export const consentHow = oneOf('signed', 'said_in_person', 'written_form');
export const resultKind = oneOf('vitals', 'scan', 'lab');
/** One number as measured. Low and high are the range printed by the lab, never our own opinion. */
export const resultValue = v.object({
  key: v.string(), label: v.string(), value: v.union(v.number(), v.string()), unit: v.string(),
  low: v.optional(v.number()), high: v.optional(v.number()),
});
export const resultSource = oneOf('typed', 'printout', 'lab_report');
export const massageRule = oneOf('any', 'gentle', 'hold');
export const shareWhat = v.object({ resultIds: v.array(v.id('healthResults')), reviewId: v.optional(v.id('healthReviews')), goalIds: v.optional(v.array(v.id('healthGoals'))) });
export const readKind = oneOf('health', 'photos');

// ---------------------------------------------------------------- erasing

/** `look` only makes the owner's list; `erase` carries out what they decided, and looks again later. */
export const erasurePhase = oneOf('look', 'erase');
/** `ready`: looked, waiting for the owner. `expired`: that look's words are gone, look again. */
export const erasureStatus = oneOf('running', 'ready', 'expired', 'completed', 'failed');
/** The person's own words, held on the job until the erasing ends (private/erasure/identity). */
const contactWords = { phones: v.array(v.string()), emails: v.array(v.string()) };
export const erasureIdentity = v.object({ names: v.array(v.string()), ...contactWords, now: v.object(contactWords), before: v.object(contactWords), codes: v.array(v.string()), resort: v.optional(v.array(v.string())) });
export const erasureKind = oneOf('chat', 'lead', 'consent', 'stay', 'visit', 'bill', 'registration', 'waiting', 'customer', 'note');
export type ErasureKind = Infer<typeof erasureKind>;
/**
 * Why a row is listed: their number or address now, one they had before, somebody else's record counted for them, their
 * invitation, another name on a record of theirs, or only the same name.
 */
export const erasureReason = oneOf('numberNow', 'numberBefore', 'counted', 'invite', 'anotherName', 'sameName');
export type ErasureReason = Infer<typeof erasureReason>;
export const erasureFindState = oneOf('open', 'ticked', 'done');
/** Why a number or address was not searched with: another customer has it too, it is the resort's own, or the number is too short to be a whole one. */
export const erasureUnsearched = oneOf('shared', 'resort', 'short');

/**
 * The words a signer read in another language than the form's own: the form's name, then one line for
 * every question and paragraph, named by its `key`; `choices` by the value an answer stores ("yes" and
 * "no" for a yes/no question). Written once with the signature and never changed.
 */
export const formWording = v.object({
  name: v.string(),
  lines: v.array(v.object({ key: v.string(), text: v.string(), choices: v.optional(v.array(v.object({ value: v.string(), text: v.string() }))) })),
});

/** The health agreement's words as the customer was shown them, in the row's language. Written once and never changed. */
export const consentShown = v.object({ title: v.string(), paragraphs: v.array(v.string()), agree: v.string() });
