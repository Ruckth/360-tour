import { defineTable } from 'convex/server';
import { v } from 'convex/values';
import { activityFields, formFields, formQuestion } from '../shared/visitActivities';
import {
  answerOutcome, answers, byAt, consentHow, consentShown, consentState, erasureFindState, erasureIdentity, erasureKind, erasurePhase, erasureReason, erasureStatus,
  erasureUnsearched, fileAngle, fileKind, fileMark, filePurpose, fileType, formPin, formWording, language, mapFields,
  massageRule, noteFields, readKind, resultKind, resultSource, resultValue, sensitivity, shareWhat, startedWith, startedWithout, stepRecord, unreadAnswer, warningRule, warningSource,
} from './validators';

/**
 * Customer visit page. Owned by visits; assembled only by convex/schema.ts.
 *
 * - `customerId` is the customer as written then. A merge moves no row here: read with
 *   customerIdSet (pos/model), one index range per id.
 * - `date` is a resort calendar date (YYYY-MM-DD).
 * - Answers, results, reviews, consent and reads are append only: a correction is a new row whose
 *   `replaces` names the old one.
 * - `operationKey` makes a retried or double-tapped write land once.
 */
export const visitsTables = {
  /** Settings of an activity, once saved over the built-in one (shared/visitActivities). One per `key`. */
  visitActivities: defineTable({
    key: v.string(), ...activityFields, archivedAt: v.optional(v.number()), revision: v.number(), updatedAt: v.number(), updatedBy: v.string(),
  }).index('by_key', ['key']).index('by_archivedAt_and_order', ['archivedAt', 'order']),

  /** Settings of a form, once saved over the built-in one. One per `key`; its questions are in visitFormVersions. */
  visitForms: defineTable({
    key: v.string(), ...formFields, version: v.number(), archivedAt: v.optional(v.number()), revision: v.number(), updatedAt: v.number(), updatedBy: v.string(),
  }).index('by_key', ['key']).index('by_archivedAt_and_order', ['archivedAt', 'order']),

  /** The questions of one version. Written when saved, or when a visit first uses a built-in form; never changed after. */
  visitFormVersions: defineTable({
    formKey: v.string(), version: v.number(), name: v.string(), questions: v.array(formQuestion), createdAt: v.number(), createdBy: v.string(),
  }).index('by_formKey_and_version', ['formKey', 'version']),

  /**
   * One visit: an appointment, or one day of a stay. Made by the first write (visits/model ensureVisit),
   * never by a query. Holds only what no other record says: the page's own steps and what was missing.
   * Given to another person, day or service it is marked `supersededAt` and a new row begins: an id is
   * never reused, so everything saved under it stays with the person it is about. At most one live row
   * (supersededAt undefined) per appointment, or per booking and day; read it with readVisit.
   */
  visits: defineTable({
    appointmentId: v.optional(v.id('appointments')),
    bookingId: v.optional(v.id('bookings')),
    date: v.string(),
    customerId: v.optional(v.id('customers')),
    serviceId: v.optional(v.id('services')),
    activityKey: v.string(),
    activityRevision: v.number(),
    /** The versions of the activity's forms when the visit began; answers of this visit use these. */
    forms: v.array(formPin),
    steps: v.array(stepRecord),
    startedWithout: v.optional(startedWithout),
    startedWith: v.optional(startedWith),
    /** A Yes from before the start that was read only while the treatment ran (visits/visit:confirmRead). */
    readLate: v.optional(v.array(startedWith)),
    /** Written with the answer, and gone only when it is on record who read it (a start, confirmRead), or when someone who saw that very answer answers again (visits/answers). */
    unread: v.optional(v.array(unreadAnswer)),
    /** When the treatment really began, for the timer. The status itself is appointments.status. */
    startedAt: v.optional(v.number()),
    supersededAt: v.optional(v.number()),
    /** The last saved write, so a retry gets its result back (isRepeat in visits/model). */
    operationKey: v.optional(v.string()),
    /** Hash of who sent it and what (operationOf in visits/model): the same key with anything else is refused. */
    operationContent: v.optional(v.string()),
    revision: v.number(), createdAt: v.number(), createdBy: v.string(), updatedAt: v.number(),
  }).index('by_appointmentId_and_supersededAt', ['appointmentId', 'supersededAt'])
    .index('by_bookingId_and_date_and_supersededAt', ['bookingId', 'date', 'supersededAt'])
    .index('by_customerId_and_date', ['customerId', 'date'])
    // Today's list reads the day's records in one range.
    .index('by_date_and_supersededAt', ['date', 'supersededAt']),

  /** A filled-in form. Append only. */
  visitFormAnswers: defineTable({
    customerId: v.id('customers'), visitId: v.optional(v.id('visits')),
    formKey: v.string(), version: v.number(),
    /** The visit's resort day (the day it was answered when there is no visit); due dates and the start check compare it. */
    date: v.string(),
    /** Every question that needs an answer has one. Only complete answers count as "asked". */
    complete: v.boolean(),
    /** Absent when health answers may not be kept; then `outcome` says all clear or needs care. */
    answers: v.optional(answers),
    /** What was typed after an answer, by question key, kept only where the answer is. The warning's own words may be a later visit's. */
    details: v.optional(v.record(v.string(), v.string())),
    outcome: v.optional(answerOutcome),
    language, signatureFileId: v.optional(v.id('customerFiles')),
    /** Signed forms shown in another language only (private/wording). */
    wording: v.optional(formWording),
    /** The consent row health answers were kept under. */
    consentId: v.optional(v.id('healthConsents')),
    replaces: v.optional(v.id('visitFormAnswers')), operationKey: v.string(), ...byAt,
    /** Questions answered from an earlier day that the person said today are still true. */
    confirmed: v.optional(v.array(v.string())),
  }).index('by_customerId_and_formKey_and_at', ['customerId', 'formKey', 'at'])
    .index('by_customerId_and_at', ['customerId', 'at'])
    .index('by_visitId_and_formKey', ['visitId', 'formKey'])
    .index('by_signatureFileId', ['signatureFileId'])
    .index('by_operationKey', ['operationKey']),

  /** Shown at every visit while open. Closing keeps the row. */
  customerWarnings: defineTable({
    customerId: v.id('customers'), text: v.string(), detail: v.optional(v.string()), sensitivity, source: warningSource, rule: v.optional(warningRule),
    /** Resort days, both included. */
    from: v.string(), until: v.optional(v.string()),
    consentId: v.optional(v.id('healthConsents')),
    open: v.boolean(), operationKey: v.string(), ...byAt,
    closed: v.optional(v.object({ ...byAt, reason: v.optional(v.string()) })),
    revision: v.number(),
    // The list pages by age, the start check reads one rule: neither index can stand in for the other.
  }).index('by_customerId_and_open', ['customerId', 'open'])
    .index('by_customerId_and_open_and_rule', ['customerId', 'open', 'rule'])
    .index('by_operationKey', ['operationKey']),

  /** Body map, pressure and scent: one per visit. The version before each edit is in visitCareEdits. */
  bodyMaps: defineTable({
    customerId: v.id('customers'), visitId: v.id('visits'), date: v.string(), ...mapFields,
    /** Only pressure or scent has been chosen so far: the body map itself was not confirmed. */
    unmapped: v.optional(v.boolean()), operationKey: v.string(), operationContent: v.optional(v.string()), revision: v.number(), ...byAt,
  }).index('by_visitId', ['visitId']).index('by_customerId_and_date', ['customerId', 'date']),

  /** The note of one visit: quick notes and own words. */
  careNotes: defineTable({
    customerId: v.id('customers'), visitId: v.id('visits'), date: v.string(), ...noteFields, operationKey: v.string(), operationContent: v.optional(v.string()), revision: v.number(), ...byAt,
  }).index('by_visitId', ['visitId']).index('by_customerId_and_date', ['customerId', 'date']),

  /** What a body map or note said before an edit, with who had written it. */
  visitCareEdits: defineTable({
    customerId: v.id('customers'), visitId: v.id('visits'), ...byAt,
    before: v.union(v.object({ kind: v.literal('map'), ...mapFields }), v.object({ kind: v.literal('note'), ...noteFields })),
    replacedBy: v.string(), replacedAt: v.number(),
  }).index('by_visitId_and_replacedAt', ['visitId', 'replacedAt']).index('by_customerId_and_replacedAt', ['customerId', 'replacedAt']),

  /**
   * A private photo or file. Storage ids never leave the server. `deletedAt` = in the bin for 30 days,
   * then a job removes the row and the stored files. Live files: eq('deletedAt', undefined).
   */
  customerFiles: defineTable({
    customerId: v.id('customers'), visitId: v.optional(v.id('visits')),
    area: v.string(), kind: fileKind, sensitivity,
    /** What staff search by. It can say something private: never in a log, address or title. */
    name: v.optional(v.string()),
    storageId: v.id('_storage'), thumbStorageId: v.optional(v.id('_storage')), contentType: fileType, size: v.number(),
    angle: v.optional(fileAngle), takenAt: v.number(), takenBy: v.string(), uploadedAt: v.number(),
    marks: v.optional(v.array(fileMark)),
    consentId: v.optional(v.id('healthConsents')),
    deletedAt: v.optional(v.number()), deletedBy: v.optional(v.string()), revision: v.number(),
  }).index('by_customerId_and_deletedAt_and_takenAt', ['customerId', 'deletedAt', 'takenAt'])
    .index('by_customerId_and_deletedAt_and_kind_and_takenAt', ['customerId', 'deletedAt', 'kind', 'takenAt'])
    .index('by_customerId_and_deletedAt_and_area_and_takenAt', ['customerId', 'deletedAt', 'area', 'takenAt'])
    .index('by_visitId', ['visitId'])
    .index('by_storageId', ['storageId'])
    .index('by_deletedAt', ['deletedAt'])
    .index('by_thumbStorageId', ['thumbStorageId'])
    .searchIndex('search_name', { searchField: 'name', filterFields: ['customerId', 'deletedAt'] }),

  /** One upload by one person for one customer. Only the hash of its secret is kept. */
  customerFileTickets: defineTable({
    tokenHash: v.string(), actor: v.string(), customerId: v.id('customers'), purpose: filePurpose,
    expiresAt: v.number(), usedAt: v.optional(v.number()),
    /** Bytes stored but not yet attached to a file; the clean-up removes them. */
    storageIds: v.optional(v.array(v.id('_storage'))), createdAt: v.number(),
    /** When the photo was taken, and the file the ticket made: sending the same upload again answers with it. */
    takenAt: v.optional(v.number()), fileId: v.optional(v.id('customerFiles')),
    /** Hex hashes: the file as received (sending again must be the same bytes), and what is about to be stored. */
    sha256: v.optional(v.string()), hashes: v.optional(v.array(v.string())),
    /** Stores begun and not ended. Above zero after the ticket ran out, bytes may lie there that nothing noted. */
    unfinished: v.optional(v.number()),
  }).index('by_tokenHash', ['tokenHash']).index('by_expiresAt', ['expiresAt']).index('by_customerId', ['customerId']),

  /** Agreed or withdrawn, append only. Which row decides over all of a customer’s ids: consentStanding in visits/model. */
  healthConsents: defineTable({
    customerId: v.id('customers'), state: consentState, wordingVersion: v.string(), language, how: consentHow,
    signatureFileId: v.optional(v.id('customerFiles')), operationKey: v.string(), ...byAt,
    /** Agreements only, from private/consentWords. Rows from before it was kept have none. */
    shown: v.optional(consentShown),
  }).index('by_customerId_and_at', ['customerId', 'at']).index('by_operationKey', ['operationKey'])
    .index('by_signatureFileId', ['signatureFileId']),

  /** Measured results. Append only. */
  healthResults: defineTable({
    /** `visit`: the address it was sent for, also when no record of that visit had begun; a repeat must name the same. */
    customerId: v.id('customers'), visitId: v.optional(v.id('visits')), visit: v.optional(v.string()), kind: resultKind, date: v.string(), values: v.array(resultValue), source: resultSource,
    fileId: v.optional(v.id('customerFiles')), checkedBy: v.optional(v.string()), checkedAt: v.optional(v.number()),
    consentId: v.id('healthConsents'), replaces: v.optional(v.id('healthResults')), operationKey: v.string(), ...byAt,
  }).index('by_customerId_and_kind_and_date', ['customerId', 'kind', 'date'])
    .index('by_customerId_and_date', ['customerId', 'date'])
    .index('by_replaces', ['replaces'])
    .index('by_fileId', ['fileId'])
    .index('by_operationKey', ['operationKey']),

  /** The doctor's review: words for the customer, the next check and the massage rule. Append only. */
  healthReviews: defineTable({
    customerId: v.id('customers'), visitId: v.optional(v.id('visits')), visit: v.optional(v.string()), date: v.string(), summary: v.string(),
    nextCheckMonths: v.optional(v.number()), massageRule, warningId: v.optional(v.id('customerWarnings')),
    consentId: v.id('healthConsents'), replaces: v.optional(v.id('healthReviews')), operationKey: v.string(), ...byAt,
  }).index('by_customerId_and_at', ['customerId', 'at']).index('by_operationKey', ['operationKey']),

  /** A goal per number. A new goal is a new row; the latest per `metric` counts, and `target` null ends it. */
  healthGoals: defineTable({
    customerId: v.id('customers'), metric: v.string(), target: v.union(v.number(), v.null()), unit: v.string(),
    consentId: v.id('healthConsents'), operationKey: v.string(), ...byAt,
  }).index('by_customerId_and_metric_and_at', ['customerId', 'metric', 'at']).index('by_operationKey', ['operationKey']),

  /** Who opened health results or photos of whom, one row per person, day and kind (recordCareRead). The lists refuse without it (requireCareRead). */
  careReads: defineTable({
    customerId: v.id('customers'), viewer: v.string(), day: v.string(), what: readKind, times: v.number(), firstAt: v.number(), lastAt: v.number(),
  }).index('by_customerId_and_viewer_and_day_and_what', ['customerId', 'viewer', 'day', 'what'])
    .index('by_customerId_and_lastAt', ['customerId', 'lastAt']),

  /** The customer's own results page. Only the hash of its secret is kept; a revoked link never works again. */
  resultLinks: defineTable({
    tokenHash: v.string(), customerId: v.id('customers'), what: shareWhat, language, consentId: v.id('healthConsents'),
    expiresAt: v.number(), revokedAt: v.optional(v.number()), openedAt: v.optional(v.number()), operationKey: v.string(), ...byAt,
  }).index('by_tokenHash', ['tokenHash']).index('by_customerId_and_expiresAt', ['customerId', 'expiresAt']).index('by_expiresAt', ['expiresAt'])
    .index('by_operationKey', ['operationKey']),

  /**
   * Erasing one customer (visits/erasure): one row per person. It looks first (`phase` look), waits for the
   * owner (`ready`), then erases table by table, so a stopped job goes on where it was. While
   * `customers.erasingAt` is set the customer is closed to everyone. The row says how much was changed,
   * never what; `identity` is removed when the erasing ends, or a day after a look nobody used.
   */
  careErasureJobs: defineTable({
    customerId: v.id('customers'), customerIds: v.array(v.id('customers')), phase: erasurePhase, status: erasureStatus, stage: v.string(),
    /** Where the stage goes on; null at its start. */
    cursor: v.union(v.null(), v.string()), removed: v.number(), run: v.number(), identity: v.optional(erasureIdentity),
    /** Who the chats this job closed were with, until it is done: replies staff sent from Meta's own app are found by it (private/erasure/echoes). */
    chats: v.optional(v.array(v.string())), error: v.optional(v.string()),
    /** Steps that failed in a row; after MAX_TRIES the job stops and the owner is told. */
    tries: v.optional(v.number()),
    /** Counts the times the rows were gone through: a line with an older `look` was not met again. */
    look: v.number(), lookedAt: v.number(),
    /** Hash of the profiles as the look read them; a change since asks for another look. */
    seen: v.optional(v.string()),
    /** Lines kept, by whether only the name led to them. */
    lines: v.object({ named: v.number(), other: v.number() }),
    /** More was found than the list holds. */
    cut: v.optional(v.boolean()), unsearched: v.array(erasureUnsearched),
    requestedBy: v.string(), operationKey: v.string(), startedAt: v.number(), updatedAt: v.number(), completedAt: v.optional(v.number()),
  }).index('by_customerId_and_startedAt', ['customerId', 'startedAt'])
    .index('by_status_and_updatedAt', ['status', 'updatedAt']).index('by_phase_and_status_and_updatedAt', ['phase', 'status', 'updatedAt'])
    .index('by_phase_and_status_and_lookedAt', ['phase', 'status', 'lookedAt']),

  /**
   * What a look found outside the person's own rows, for the owner to decide. It stays with the job: ids, what
   * kind of row and why, never a name or a number (`mark` is a hash). `done` lines were erased.
   */
  careErasureFinds: defineTable({
    jobId: v.id('careErasureJobs'), table: v.string(), rowId: v.string(), kind: erasureKind, reason: erasureReason, state: erasureFindState,
    /** The row as the look read it (private/erasure/find markOf); blank once the line is done, or its row changed or is gone. */
    mark: v.string(), look: v.number(),
    /** Kind, then reason: the order of the list. Past DONE_PLACE when done. */
    place: v.number(),
    /** A stay or visit that was still to come: ticking all leaves it out. */
    ahead: v.optional(v.boolean()),
    /** The row changed after the owner ticked or left it, so it was not touched. */
    changed: v.optional(v.boolean()),
    /** It arrived after the erasing began. */
    late: v.optional(v.boolean()),
  }).index('by_jobId_and_rowId', ['jobId', 'rowId']).index('by_jobId_and_place', ['jobId', 'place']).index('by_jobId_and_state', ['jobId', 'state']).index('by_state', ['state']),
};
