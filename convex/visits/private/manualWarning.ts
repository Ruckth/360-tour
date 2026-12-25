import type { Infer } from 'convex/values';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { canCustomer, requireCustomerFeature, type CustomerActor } from '../../auth/model';
import { refuse } from '../../shared/refuse';
import { resortTodayIso } from '../../shared/time';
import type { sensitivity, warningRule } from '../validators';
import { checkedDate, repeated, requireHealthConsent, RULE_TEXT } from './health';

/**
 * A warning written by hand, in the caller's transaction. A `rule` needs `healthAdd`, and its own text is
 * always the plain rule: words written beside it are a health reason, kept only with health records on and
 * the customer's agreement, and shown only to who may read health words. Without a rule it is a care note.
 */
export async function writeManualWarning(
  ctx: MutationCtx,
  { actor, customer, customerIds }: { actor: CustomerActor; customer: Pick<Doc<'customers'>, '_id'>; customerIds: readonly Id<'customers'>[] },
  args: { text: string; detail?: string; sensitivity: Infer<typeof sensitivity>; rule?: Infer<typeof warningRule>; until?: string; operationKey: string },
): Promise<Id<'customerWarnings'>> {
  if (args.rule && !canCustomer(actor, 'healthAdd')) refuse('not_authorized', 'Not authorized');
  let text = args.text.trim(), detail = args.detail?.trim(), kind = args.sensitivity;
  if (!text && !args.rule || text.length > 200) refuse('invalid_input', 'Write the warning in up to 200 letters.');
  if (detail && detail.length > 1000) refuse('invalid_input', 'Keep the details under 1,000 letters.');
  if (args.rule) {
    detail = [text === RULE_TEXT[args.rule] ? '' : text, detail].filter(Boolean).join('\n') || undefined;
    text = RULE_TEXT[args.rule];
    kind = detail ? 'health' : 'care';
  }
  const done = repeated(await ctx.db.query('customerWarnings').withIndex('by_operationKey', q => q.eq('operationKey', args.operationKey)).first(), customerIds, actor.email,
    { text, detail: detail || undefined, sensitivity: kind, rule: args.rule, until: args.until });
  if (done) return done._id;
  let consentId;
  if (kind === 'health') {
    requireCustomerFeature('health');
    consentId = (await requireHealthConsent(ctx, customerIds))._id;
  }
  const at = Date.now();
  return await ctx.db.insert('customerWarnings', {
    customerId: customer._id, text, ...(detail ? { detail } : {}), sensitivity: kind, source: { kind: 'manual' }, ...(args.rule ? { rule: args.rule } : {}),
    from: resortTodayIso(at), ...(args.until ? { until: checkedDate(args.until, { future: true }) } : {}), ...(consentId ? { consentId } : {}),
    open: true, operationKey: args.operationKey, by: actor.email, at, revision: 1,
  });
}
