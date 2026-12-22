import { v } from 'convex/values';
import type { Doc, Id } from '../../../_generated/dataModel';
import { isRetiredPolicyFixture } from '../../../shared/retiredPolicyFacts';
import { refuse } from '../../../shared/refuse';
import type { CardRow } from '../../../shared/staffTasks';
import { resortLocalParts } from '../../../shared/time';
import { businessFactText, resolveReportWithFact, saveBusinessFact, setBusinessFactStatus } from '../../businessFacts';
import { reopenUnknownQuestion } from '../../knowledge';
import { scrubValue } from '../../metrics';
import { refuseChangedSince } from '../lifecycle';
import { defineStaffTask, readOnlyCtx, type StaffReadTool, type TaskReadCtx } from '../task';
import type { StaffTaskUndo, TaskExpect } from '../validators';
import { choice, storedId, text } from './marketingParts';

/**
 * Ask AI task: teach guest chat a business fact. It saves an approved fact through the Business facts screen's own save,
 * so guest chat answers from it at once, and can resolve one missing-information report with it. A title already used
 * in the same scope (one villa, or all villas) is refused. Undo archives the fact and reopens that report; redo restores.
 */

const KIND = 'teach_answer';
const SOURCE = 'Taught by the owner in Ask AI';
/** Facts are written by hand; past this many the duplicate check could miss one, so it refuses instead. */
const FACT_SCAN = 500;
const QUESTION_SCAN = 200;
const LISTED = 10;
const VILLA_SCAN = 100;

const args = v.object({
  title: v.string(),
  answer: v.string(),
  search_terms: v.string(),
  villa_id: v.optional(v.id('properties')),
  question_id: v.optional(v.id('chatUnknownQuestions')),
});
type Args = typeof args.type;

const titleKey = (title: string) => title.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();

async function factsOf(ctx: Pick<TaskReadCtx, 'db'>, status: 'approved' | 'draft') {
  const rows = await ctx.db.query('businessFacts').withIndex('by_status_and_updatedAt', q => q.eq('status', status)).order('desc').take(FACT_SCAN + 1);
  return { rows: rows.slice(0, FACT_SCAN).filter(fact => !isRetiredPolicyFixture(fact)), more: rows.length > FACT_SCAN };
}

/** Refuses a title another live fact (approved or draft) already has in the same scope. */
async function requireNewTitle(ctx: TaskReadCtx, title: string, propertyId: Id<'properties'> | undefined, except?: Id<'businessFacts'>) {
  const key = titleKey(title);
  for (const status of ['approved', 'draft'] as const) {
    const { rows, more } = await factsOf(ctx, status);
    const same = rows.find(fact => fact._id !== except && fact.propertyId === propertyId && titleKey(fact.title) === key);
    if (same) {
      refuse('duplicate_fact', `A ${same.status === 'draft' ? 'draft ' : ''}fact titled "${same.title}" already exists ${propertyId ? 'for this villa' : 'for all villas'}. Change it on the Business facts screen instead.`);
    }
    if (more) refuse('too_many_facts', 'There are too many facts to check for a duplicate here. Add this one on the Business facts screen.');
  }
}

async function activeVilla(ctx: Pick<TaskReadCtx, 'db'>, propertyId: Id<'properties'> | undefined) {
  if (!propertyId) return null;
  const villa = await ctx.db.get(propertyId);
  if (!villa || villa.status !== 'active') refuse('villa_inactive', 'Choose an active villa.');
  return villa;
}

/** The report to resolve, only while it is still unanswered and about the same villa as the fact. */
async function openReport(ctx: Pick<TaskReadCtx, 'db'>, id: Id<'chatUnknownQuestions'>, propertyId: Id<'properties'> | undefined) {
  const report = await ctx.db.get(id);
  if (!report) refuse('not_found', 'That question was not found.');
  if (report.status !== 'new') refuse('question_closed', 'That question was already answered or ignored.');
  if (propertyId && report.propertyId !== propertyId) refuse('question_other_villa', 'That question is not about this villa. Save the answer for its villa, or for all villas.');
  return report;
}

const villaRow = (villa: Doc<'properties'> | null): CardRow => ({ label: 'villaScope', value: villa ? text(villa.name) : choice('allVillas') });
const questionText = (report: Doc<'chatUnknownQuestions'>) => text(scrubValue(report.userQuestion));

async function review(ctx: TaskReadCtx, request: Args) {
  const fields = businessFactText({ title: request.title, body: request.answer, searchText: request.search_terms, source: SOURCE });
  const villa = await activeVilla(ctx, request.villa_id);
  const report = request.question_id ? await openReport(ctx, request.question_id, request.villa_id) : null;
  await requireNewTitle(ctx, fields.title, request.villa_id);
  return { fields, villa, report };
}

const expectOf = (request: Args): TaskExpect => ({
  title: titleKey(request.title), villa: request.villa_id ?? null, question: request.question_id ?? null,
});

type FactStatus = 'approved' | 'archived';
type Change = { factId: Id<'businessFacts'>; revision: number; to: FactStatus; questionId: Id<'chatUnknownQuestions'> | null };

/** The payload that puts a fact (and the report it resolved) into `to`. */
const factUndo = (factId: Id<'businessFacts'>, revisionAfter: number, to: FactStatus, question: string | null): StaffTaskUndo =>
  ({ type: 'fields', targets: [{ table: 'businessFacts', id: factId, revisionAfter, before: { status: to, question } }] });

function readUndo(ctx: Pick<TaskReadCtx, 'db'>, undo: StaffTaskUndo): Change {
  const target = undo.type === 'fields' && undo.targets.length === 1 ? undo.targets[0] : undefined;
  const to = target?.before.status;
  const question = target?.before.question;
  if (target?.table !== 'businessFacts' || (to !== 'approved' && to !== 'archived') || (question !== null && typeof question !== 'string')) {
    refuse('invalid_args', 'This undo does not match its change.');
  }
  return {
    factId: storedId(ctx, 'businessFacts', target.id), revision: target.revisionAfter, to,
    questionId: question === null ? null : storedId(ctx, 'chatUnknownQuestions', question),
  };
}

/** The fact and its report as they are now, refusing when either moved since the change. */
async function reviewReverse(ctx: TaskReadCtx, undo: StaffTaskUndo) {
  const change = readUndo(ctx, undo);
  const fact = await ctx.db.get(change.factId);
  if (!fact || fact.revision !== change.revision) refuseChangedSince();
  const report = change.questionId ? await ctx.db.get(change.questionId) : null;
  if (change.questionId) {
    const unmoved = change.to === 'archived' ? report?.status === 'resolved' && report.resolvedFactId === fact._id : report?.status === 'new';
    if (!unmoved) refuseChangedSince();
  }
  const villa = fact.propertyId ? await ctx.db.get(fact.propertyId) : null;
  if (change.to === 'approved') {
    await activeVilla(ctx, fact.propertyId);
    await requireNewTitle(ctx, fact.title, fact.propertyId, fact._id);
  }
  return { change, fact, villa, report };
}

// ---------- Read tools ----------

const READ_FLAGS = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

const listUnansweredQuestions: StaffReadTool = {
  name: 'list_unanswered_questions',
  description: 'Recent questions guest chat could not answer, newest first (up to 10, repeats of the same question counted together). Each: question_id, question, times_asked, last_asked, and villa_id and villa when it was asked about one villa. No guest names or contact details.',
  annotations: READ_FLAGS,
  args: v.object({}),
  toolParameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
  async read(ctx) {
    const rows = await ctx.db.query('chatUnknownQuestions')
      .withIndex('by_status_and_createdAt', q => q.eq('status', 'new')).order('desc').take(QUESTION_SCAN);
    const groups = new Map<string, { latest: Doc<'chatUnknownQuestions'>; times: number }>();
    for (const row of rows) {
      const key = `${row.propertyId ?? ''}|${row.normalizedQuestion}`;
      const group = groups.get(key);
      if (group) group.times++;
      else groups.set(key, { latest: row, times: 1 });
    }
    const listed = [...groups.values()].slice(0, LISTED);
    const questions = await Promise.all(listed.map(async ({ latest, times }) => {
      const villa = latest.propertyId ? await ctx.db.get(latest.propertyId) : null;
      return {
        question_id: latest._id, question: scrubValue(latest.userQuestion).slice(0, 300), times_asked: times,
        last_asked: resortLocalParts(latest.createdAt).date, ...(villa ? { villa_id: villa._id, villa: villa.name } : {}),
      };
    }));
    return { questions, more: groups.size > LISTED || rows.length === QUESTION_SCAN };
  },
};

const findFacts: StaffReadTool = {
  name: 'find_facts',
  description: "Searches the saved business facts guest chat answers from (approved) and drafts, by words in the title, answer or search terms; with no query, the newest. Up to 10, each: title, answer, status and villa (none: all villas). Also lists the active villas with their villa_id.",
  annotations: READ_FLAGS,
  args: v.object({ query: v.optional(v.string()) }),
  toolParameters: {
    type: 'object', properties: { query: { type: 'string', description: 'Words to look for, e.g. pool heating.' } }, required: [], additionalProperties: false,
  },
  async read(ctx, _actor, search) {
    const words = typeof search.query === 'string' ? titleKey(search.query.slice(0, 200)).split(' ').filter(Boolean) : [];
    const [approved, drafts] = [await factsOf(ctx, 'approved'), await factsOf(ctx, 'draft')];
    const found = [...approved.rows, ...drafts.rows].filter(fact => {
      const haystack = titleKey(`${fact.title} ${fact.body} ${fact.searchText}`);
      return words.every(word => haystack.includes(word));
    }).sort((a, b) => b.updatedAt - a.updatedAt);
    const villas = (await ctx.db.query('properties').take(VILLA_SCAN)).filter(villa => villa.status === 'active');
    const facts = await Promise.all(found.slice(0, LISTED).map(async fact => {
      const villa = fact.propertyId ? await ctx.db.get(fact.propertyId) : null;
      return { title: fact.title, answer: fact.body.slice(0, 400), status: fact.status, ...(villa ? { villa: villa.name } : {}) };
    }));
    return {
      facts, more: found.length > LISTED || approved.more || drafts.more,
      villas: villas.map(villa => ({ villa_id: villa._id, name: villa.name })),
    };
  },
};

export const teachAnswer = defineStaffTask({
  kind: KIND,
  op: 'create',
  capability: 'manageTeam',
  ownerOnly: true,
  impact: 'normal',
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  offeredToAi: true,
  description: 'Teach guest chat an answer: save an approved business fact it answers from at once, for all villas or one, and optionally mark an unanswered guest question as answered. Look for an existing fact with find_facts first, and unanswered questions with list_unanswered_questions. Use only what the owner told you; never make up an answer.',
  notFor: 'Never replies to a guest, and never changes prices, booking policies or settings.',
  args,
  toolParameters: {
    type: 'object',
    properties: {
      title: { type: 'string', description: 'A short subject, e.g. Pool heating. Up to 160 characters.' },
      answer: { type: 'string', description: "The fact guest chat answers with, in the owner's words. Up to 2,400 characters." },
      search_terms: { type: 'string', description: 'English words a guest question would use, e.g. pool heated warm water. Up to 1,200 characters.' },
      villa_id: { type: 'string', description: 'The villa it is true for (from find_facts or list_unanswered_questions). Leave it out for all villas.' },
      question_id: { type: 'string', description: 'The unanswered question this answers (from list_unanswered_questions). Leave it out for none.' },
    },
    required: ['title', 'answer', 'search_terms'],
    additionalProperties: false,
  },
  readTools: [listUnansweredQuestions, findFacts],
  async preview(ctx, _actor, request) {
    const { fields, villa, report } = await review(ctx, request);
    const rows: CardRow[] = [
      { label: 'factTitle', value: text(fields.title) },
      { label: 'factAnswer', value: text(fields.body) },
      { label: 'factSearchTerms', value: text(fields.searchText) },
      villaRow(villa),
      ...(report ? [{ label: 'resolvesQuestion', value: questionText(report) }] : []),
    ];
    return { rows, expect: expectOf(request) };
  },
  async run(ctx, actor, request) {
    const { fields } = await review(readOnlyCtx(ctx), request);
    const factId = await saveBusinessFact(ctx, actor.email, {
      ...fields, propertyId: request.villa_id, status: 'approved', unknownQuestionId: request.question_id,
    });
    return {
      result: { rows: [{ label: 'factTitle', value: text(fields.title) }, { label: 'factStatus', value: choice('approved') }] },
      undo: factUndo(factId, 1, 'archived', request.question_id ?? null),
    };
  },
  reverse: {
    async preview(ctx, _actor, undo) {
      const { change, fact, villa, report } = await reviewReverse(ctx, undo);
      const rows: CardRow[] = [
        { label: 'factTitle', value: text(fact.title) },
        villaRow(villa),
        { label: 'factStatus', before: choice(fact.status), value: choice(change.to) },
        ...(report ? [
          { label: 'resolvesQuestion', value: questionText(report) },
          { label: 'questionState', value: choice(change.to === 'approved' ? 'answered' : 'reopened') },
        ] : []),
      ];
      return { rows, expect: { revision: fact.revision, to: change.to, question: change.questionId } };
    },
    async run(ctx, actor, undo) {
      const { change, fact } = await reviewReverse(readOnlyCtx(ctx), undo);
      const after = await setBusinessFactStatus(ctx, actor.email, fact, change.to);
      if (change.questionId) {
        if (change.to === 'approved') await resolveReportWithFact(ctx, change.questionId, fact._id);
        else await reopenUnknownQuestion(ctx, change.questionId);
      }
      return {
        result: { rows: [{ label: 'factTitle', value: text(fact.title) }, { label: 'factStatus', value: choice(change.to) }] },
        undo: factUndo(fact._id, after.revision, change.to === 'approved' ? 'archived' : 'approved', change.questionId),
      };
    },
  },
});
