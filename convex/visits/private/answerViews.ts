import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { mayReadAnswer, questionPrivacy, takesAnswer } from '../../shared/visitAnswers';
import type { FormConfig, FormQuestion } from '../../shared/visitActivities';
import { requireCareRead } from './careReads';
import type { CustomerSubject } from './customerSubject';
import { healthOpen } from './health';
import { readFormVersion, readForms } from './settings';
import { staffNames } from './staffNames';

/** Stored answers as one person may read them: what they may not see leaves only its question key in `hidden`. */

/** The newest answers to one form over all of the customer's ids. */
export async function answerRows(ctx: QueryCtx, customerIds: readonly Id<'customers'>[], formKey: string, limit: number) {
  const rows = (await Promise.all(customerIds.map(id => ctx.db.query('visitFormAnswers')
    .withIndex('by_customerId_and_formKey_and_at', q => q.eq('customerId', id).eq('formKey', formKey)).order('desc').take(limit + 1)))).flat()
    .sort((a, b) => b.at - a.at);
  return { rows: rows.slice(0, limit), more: rows.length > limit };
}

export async function answerViews(ctx: QueryCtx, { actor, customer, customerIds }: CustomerSubject, formKey: string, rows: readonly Doc<'visitFormAnswers'>[], opts: { labelsOnlyWithAnswers?: boolean } = {}) {
  const form: FormConfig | undefined = (await readForms(ctx)).find(item => item.key === formKey);
  // Health values only for someone who opened them today; otherwise they stay out, and the form still opens.
  const health = !!await healthOpen(ctx, customerIds) && await requireCareRead(ctx, actor, customerIds, 'health').then(() => true, () => false);
  const need = form?.need ?? 'forms';
  const versions = new Map<number, Promise<{ name: string; questions: FormQuestion[] } | null>>();
  const name = staffNames(ctx);
  // Who answered, and when, is for people who work with forms.
  const signedBy = actor.permissions.includes('forms');
  return Promise.all(rows.map(async row => {
    if (!versions.has(row.version)) versions.set(row.version, readFormVersion(ctx, formKey, row.version));
    const asked = await versions.get(row.version)!;
    const questions = asked?.questions ?? [];
    const answers: Record<string, string | number | boolean> = {};
    const hidden: string[] = [];
    for (const question of questions) {
      if (!takesAnswer(question)) continue;
      const value = row.answers?.[question.key];
      const privacy = questionPrivacy(formKey, question, form?.questions);
      // Never kept: still say it was asked, so nothing looks answered "No".
      if (value === undefined) { hidden.push(question.key); continue; }
      if (!mayReadAnswer(privacy, actor.permissions, need, health)) { hidden.push(question.key); continue; }
      answers[question.key] = value;
    }
    const mayOpen = actor.permissions.includes(need) || actor.permissions.includes('care');
    // With nothing of a set to read, the questions themselves are not sent either: their words can say enough.
    const closed = !Object.keys(answers).length && hidden.length > 0;
    return {
      id: row._id, formKey, formName: asked?.name ?? form?.name ?? formKey, version: row.version, questions: closed && opts.labelsOnlyWithAnswers ? [] : questions,
      date: signedBy ? row.date : null, at: signedBy ? row.at : null, by: signedBy ? await name(row.by)! : null, complete: row.complete, language: row.language,
      answers, hidden: closed && opts.labelsOnlyWithAnswers ? [] : hidden, outcome: mayOpen ? row.outcome ?? null : null,
      signed: !!row.signatureFileId,
      signer: row.signatureFileId && mayOpen ? customer.name : null,
      signatureFileId: actor.permissions.includes('forms') ? row.signatureFileId ?? null : null,
      wording: mayOpen && !(closed && opts.labelsOnlyWithAnswers) ? row.wording ?? null : null,
      replaces: row.replaces ?? null,
    };
  }));
}
