import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { refuse } from '../../shared/refuse';
import { resortTodayIso } from '../../shared/time';
import { type FormConfig, type FormQuestion } from '../../shared/visitActivities';
import { allClear, answerProblem, closedByAnswers, DETAIL_MAX, mayReadAnswer, NEEDS_CARE, questionPrivacy, takesAnswer, UNKEPT_KEY, warns, type AnswerValue } from '../../shared/visitAnswers';
import type { UnreadAnswer } from '../validators';
import type { CustomerSubject } from './customerSubject';
import { requireAttachedFile } from './fileRules';
import { openWarnings } from './gate';
import { readFormVersion } from './settings';
import { finishSteps } from './visits';

/** The checks and side effects of saving one filled-in form (visits/answers:save). */

/**
 * Every question that takes an answer has a valid one, a Yes that warns has its reason, and nothing else was sent.
 * `partial`: a set left unfinished (saved before a start); what is there must still be valid.
 */
export function checkAnswers(questions: readonly FormQuestion[], answers: Record<string, AnswerValue>, details: Record<string, string>, partial = false) {
  const asked = new Map(questions.filter(takesAnswer).map(question => [question.key, question]));
  if (Object.keys(answers).some(key => !asked.has(key)) || Object.keys(details).some(key => !asked.has(key))) refuse('invalid_answers', 'This form was changed. Open it again.');
  for (const question of asked.values()) {
    // The message never repeats what was typed.
    if (!(partial && answers[question.key] === undefined) && answerProblem(question, answers[question.key])) refuse('invalid_answers', 'Check the marked boxes.', { question: question.key });
    const detail = details[question.key]?.trim() ?? '';
    if (detail.length > DETAIL_MAX || warns(question) && answers[question.key] === true && !detail) {
      refuse('invalid_answers', 'Write a few words after each Yes.', { question: question.key });
    }
  }
}

/**
 * What a filled-in form stores. Health answers only with `keepsHealth`; without it only whether all is clear.
 * `dropped`: some were left out. `needsCare`: and they are not all clear.
 */
export function keptAnswers(questions: readonly FormQuestion[], { answers, details, partial, carried, confirmed }: {
  answers: Record<string, AnswerValue>; details: Record<string, string>; partial?: boolean; carried: readonly string[]; confirmed: readonly string[];
}, keepsHealth: boolean) {
  const complete = !partial || questions.every(question => !takesAnswer(question) || answers[question.key] !== undefined);
  const kept = (question: FormQuestion) => question.sensitivity !== 'health' || keepsHealth;
  const dropped = questions.filter(question => takesAnswer(question) && !kept(question));
  // Unfinished, only what was answered says whether care is needed; it is never "all clear".
  const clear = allClear(complete ? dropped : dropped.filter(question => answers[question.key] !== undefined), answers);
  const needsCare = !clear && dropped.some(question => complete || answers[question.key] !== undefined);
  const still = questions.filter(question => kept(question) && carried.includes(question.key) && confirmed.includes(question.key)).map(question => question.key);
  const stored = Object.fromEntries(Object.entries(answers).filter(([key]) => !dropped.some(question => question.key === key)));
  const words = Object.entries(details).flatMap(([key, text]) => stored[key] !== undefined && text.trim() ? [[key, text.trim()] as const] : []);
  return {
    dropped: dropped.length > 0, needsCare, given: stored,
    row: {
      complete,
      answers: Object.keys(stored).length || !dropped.length ? stored : undefined,
      details: words.length ? Object.fromEntries(words) : undefined,
      outcome: dropped.length && (complete || needsCare) ? needsCare ? 'care' as const : 'clear' as const : undefined,
      confirmed: still.length ? still : undefined,
    },
  };
}

/**
 * The drawn signature of THIS form: a signature of this customer, just uploaded, never used before, and
 * not taken for another visit. A signature is never copied from an earlier answer.
 */
export async function checkSignature(ctx: QueryCtx, { customerIds }: CustomerSubject, fileId: Id<'customerFiles'>, visitId: Id<'visits'> | undefined) {
  const again = () => refuse('invalid_signature', 'Sign again, then save.');
  const file = await requireAttachedFile(ctx, customerIds, fileId, ['signature'], { purpose: 'new-signature' }).catch(again);
  if (file.visitId !== undefined && file.visitId !== visitId) again();
}

/** This form's open warnings of this person, by question key, newest first. Never one written by a doctor or by hand. */
export async function openFormWarnings(ctx: QueryCtx, customerIds: readonly Id<'customers'>[], formKey: string) {
  const byKey = new Map<string, Doc<'customerWarnings'>[]>();
  for (const warning of (await openWarnings(ctx, customerIds)).warnings) {
    if (warning.source.kind !== 'form' || warning.rule) continue;
    if ((await ctx.db.get(warning.source.answerId))?.formKey !== formKey) continue;
    byKey.set(warning.source.questionKey, [...byKey.get(warning.source.questionKey) ?? [], warning]);
  }
  return byKey;
}

/**
 * One open warning per customer, form and question, shown at every visit: a later Yes updates it, a later
 * No closes it (the row stays). When answers may not be kept and are not all clear, one warning says only
 * that care is needed (CONTRACTS 7). Answers which question wrote which warning.
 */
export async function writeFormWarnings(ctx: MutationCtx, { subject, formKey, questions, answers, details, answerId, operationKey, keepsHealth, needsCare, consentId }: {
  subject: CustomerSubject; formKey: string; questions: readonly FormQuestion[]; answers: Record<string, AnswerValue>; details: Record<string, string>;
  answerId: Id<'visitFormAnswers'>; operationKey: string; keepsHealth: boolean;
  /** Answers were dropped and they are not all clear. */
  needsCare: boolean;
  consentId: Id<'healthConsents'> | undefined;
}): Promise<{ questionKey: string; warningId: Id<'customerWarnings'> }[]> {
  const { actor, customer, customerIds } = subject;
  const now = Date.now(), by = actor.email, today = resortTodayIso(now);
  const open = await openFormWarnings(ctx, customerIds, formKey);
  const close = (warning: Doc<'customerWarnings'>, reason: string) =>
    ctx.db.patch(warning._id, { open: false, closed: { by, at: now, reason }, revision: warning.revision + 1 });
  for (const key of closedByAnswers(questions, answers, keepsHealth)) {
    for (const warning of open.get(key) ?? []) await close(warning, `Answered No on ${today}`);
  }
  const written: { questionKey: string; warningId: Id<'customerWarnings'> }[] = [];
  const put = async (questionKey: string, fields: Pick<Doc<'customerWarnings'>, 'text' | 'sensitivity' | 'detail' | 'consentId'>) => {
    const row = { ...fields, source: { kind: 'form' as const, answerId, questionKey }, operationKey: `${operationKey}:${questionKey}`, by, at: now };
    const [current, ...extra] = open.get(questionKey) ?? [];
    for (const warning of extra) await close(warning, 'Answered again');
    if (current) {
      await ctx.db.patch(current._id, { ...row, revision: current.revision + 1 });
      written.push({ questionKey, warningId: current._id });
    } else written.push({ questionKey, warningId: await ctx.db.insert('customerWarnings', { customerId: customer._id, ...row, from: today, open: true, revision: 1 }) });
  };
  for (const question of questions) {
    const health = question.sensitivity === 'health';
    if (!warns(question) || answers[question.key] !== true || health && !keepsHealth) continue;
    await put(question.key, {
      text: question.warning!, sensitivity: health ? 'health' : 'care', detail: details[question.key].trim(), consentId: health ? consentId : undefined,
    });
  }
  if (needsCare) await put(UNKEPT_KEY, { text: NEEDS_CARE, sensitivity: 'care', detail: undefined, consentId: undefined });
  return written;
}

/**
 * What a new set makes of the Yes answers still to be read. `gone`: the ones of the very set it was filled in
 * over (`seen`) that it answers again, when whoever saves could read that Yes; not from a form in the guest's
 * hands. A Yes given again takes the old one's place either way. `late`: the questions whose old Yes held up
 * the finish of a running treatment, so the new one does too.
 */
export async function answeredAgain(ctx: QueryCtx, { actor }: Pick<CustomerSubject, 'actor'>, { form, unread, warned, complete, answers, seen, handedOver, health }: {
  form: FormConfig; unread: readonly UnreadAnswer[]; warned: readonly { questionKey: string }[]; complete: boolean; answers: Record<string, AnswerValue>;
  seen: Id<'visitFormAnswers'> | null; handedOver: boolean | undefined;
  /** Whether health records are open now (healthOpen): the form then opens health answers by itself for who may see them. */
  health: boolean;
}) {
  const mine = unread.filter(entry => entry.answerId === seen);
  const again = (entry: UnreadAnswer) => warned.some(({ questionKey }) => questionKey === entry.questionKey);
  const gone = new Set(mine.filter(again));
  const row = !handedOver && mine.length && seen ? await ctx.db.get(seen) : null;
  if (row) {
    const asked = (await readFormVersion(ctx, form.key, row.version))?.questions ?? [];
    for (const entry of mine) {
      const question = asked.find(({ key }) => key === entry.questionKey);
      // One that wasn't kept says only "Needs care", for who reads care notes.
      const privacy = question ? questionPrivacy(form.key, question, form.questions) : 'care';
      if ((complete || answers[entry.questionKey] !== undefined) && mayReadAnswer(privacy, actor.permissions, form.need, health)) gone.add(entry);
    }
  }
  return { gone, late: new Set(mine.filter(entry => again(entry) && !entry.whileRunning).map(({ questionKey }) => questionKey)) };
}

/** The form steps of the visit's activity that this form fills in become done. */
export const stepsAfterAnswer = (ctx: QueryCtx, visit: Doc<'visits'>, formKey: string, by: string) =>
  finishSteps(ctx, visit, step => step.kind === 'form' && step.formKey === formKey, by);
