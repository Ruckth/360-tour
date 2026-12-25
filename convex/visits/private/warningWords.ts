import type { Doc, Id } from '../../_generated/dataModel';
import type { QueryCtx } from '../../_generated/server';
import { canCustomer, type CustomerActor } from '../../auth/model';
import { NEEDS_CARE, questionPrivacy } from '../../shared/visitAnswers';
import { requireCareRead } from './careReads';
import type { UnreadAnswer } from '../validators';
import { fromHealth, healthOpen, RULE_TEXT } from './health';
import { readForms, readFormVersion } from './settings';

/** A warning's words for one person with `care`, and the new answers of a visit. */

const PLAIN_DOCTOR = RULE_TEXT.hold;
const PLAIN_OTHER = 'Ask the customer before treatment';

export async function warningWords(ctx: QueryCtx, actor: CustomerActor, customerIds: readonly Id<'customers'>[]) {
  const readable = !!await healthOpen(ctx, customerIds);
  // The words of a health answer also need `healthSee` and a recorded reading today.
  const opened = readable && canCustomer(actor, 'healthSee')
    && await requireCareRead(ctx, actor, [...customerIds], 'health').then(() => true, () => false);
  return (row: Pick<Doc<'customerWarnings'>, 'text' | 'detail' | 'sensitivity' | 'consentId' | 'source' | 'rule'>) => {
    const hidden = fromHealth(row) && !readable;
    return {
      text: hidden ? row.rule || row.source.kind === 'review' ? PLAIN_DOCTOR : PLAIN_OTHER : row.text,
      detail: hidden || row.sensitivity === 'health' && !opened ? null : row.detail ?? null,
    };
  };
}

/** The new answers of a visit for whoever is to start it (visits.unread), in the words of that very answer. Without `care`: that there is something to ask about, never what. */
export async function unreadViews(ctx: QueryCtx, actor: CustomerActor, customerIds: readonly Id<'customers'>[], unread: readonly UnreadAnswer[]) {
  if (!unread.length) return [];
  const words = canCustomer(actor, 'care') ? await warningWords(ctx, actor, customerIds) : null;
  const forms = words ? await readForms(ctx) : [];
  return Promise.all(unread.map(async ({ answerId, formKey, questionKey }) => {
    const row = words && await ctx.db.get(answerId);
    const question = row && (await readFormVersion(ctx, formKey, row.version))?.questions.find(({ key }) => key === questionKey);
    // Of an answer that wasn't kept there is no more to say either.
    if (!words || !question?.warning) return { answerId, formKey, text: NEEDS_CARE, detail: null };
    const sensitivity = questionPrivacy(formKey, question, forms.find(form => form.key === formKey)?.questions);
    return { answerId, formKey, ...words({ text: question.warning, detail: row!.details?.[questionKey], sensitivity, source: { kind: 'form', answerId, questionKey } }) };
  }));
}
