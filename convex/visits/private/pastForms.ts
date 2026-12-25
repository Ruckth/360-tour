import { answeredBookings, opensQuestion } from '../../services/model';
import { resortTodayIso } from '../../shared/time';
import type { CustomerSubject } from './customerSubject';
import type { QueryCtx } from '../../_generated/server';
import { rowFeed } from './rowFeeds';
import { readForms } from './settings';

/** Forms looked at for each profile, and listed. */
const READ = 60;
const LISTED = 40;

export async function listPastForms(ctx: QueryCtx, { actor, customerIds }: CustomerSubject) {
  const [forms, feeds] = await Promise.all([
    readForms(ctx),
    Promise.all(customerIds.map(id => rowFeed(ctx.db.query('visitFormAnswers')
      .withIndex('by_customerId_and_at', q => q.eq('customerId', id)).order('desc'), READ + 1))),
  ]);
  const byKey = new Map(forms.map(form => [form.key, form]));
  const readable = [];
  /** A profile has more forms than are looked at. */
  let cut = false;
  // Newest first over all profiles, until the list is full and one more says there are others.
  while (readable.length <= LISTED) {
    let feed: (typeof feeds)[number] | undefined;
    for (const other of feeds) if (other.next && (!feed || other.next.at > feed.next!.at)) feed = other;
    if (!feed) break;
    const { row, last } = await feed.take();
    cut ||= last;
    const form = byKey.get(row.formKey);
    const need = form?.need ?? 'forms';
    if (!actor.permissions.includes(need) && !actor.permissions.includes('care')) continue;
    readable.push({
      id: row._id, formKey: row.formKey, name: form?.name ?? 'Form', date: resortTodayIso(row.at), complete: row.complete, need,
      health: form?.questions.some(question => question.sensitivity === 'health') ?? false,
    });
  }
  await Promise.all(feeds.map(feed => feed.close()));
  // Answers to a form that was since removed are read with `forms`.
  const everyKind = actor.permissions.includes('care') || ['forms' as const, ...forms.map(form => form.need)].every(need => actor.permissions.includes(need));
  return { everyKind, forms: readable.slice(0, LISTED), more: readable.length > LISTED || cut };
}

/** Answered when booking or before a service. Without `care` only what a treatment of today needs: what they came for before is history. */
export async function listPastBookings(ctx: QueryCtx, { actor, customerIds }: CustomerSubject) {
  const care = actor.permissions.includes('care');
  if (!care && !actor.permissions.includes('treat')) return [];
  return answeredBookings(ctx, customerIds, { opens: opensQuestion(actor), ...(care ? {} : { on: resortTodayIso() }) });
}
