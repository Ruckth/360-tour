import { v, type Infer } from 'convex/values';
import { canCustomer, customerMutation, customerQuery } from '../auth/model';
import { refuse } from '../shared/refuse';
import { resortTodayIso } from '../shared/time';
import { requireCustomerSubject } from './model';
import { openWarnings, ruleRuns } from './private/gate';
import { requireRowSubject } from './private/customerSubject';
import { warningsInEffect } from './private/gate';
import { writeManualWarning } from './private/manualWarning';
import { staffNames } from './private/staffNames';
import { warningWords } from './private/warningWords';
import { sensitivity, warningRule } from './validators';

/** Warnings, also the ones written by hand. Part D owns this file; openWarnings and visitGate (visits/model) already read them. */

const warningView = v.object({
  id: v.id('customerWarnings'), text: v.string(),
  /** Null when there is none, or when this person may not read it. */
  detail: v.union(v.null(), v.string()),
  rule: v.union(v.null(), warningRule), source: v.union(v.literal('manual'), v.literal('form'), v.literal('review')),
  from: v.string(), until: v.union(v.null(), v.string()), by: v.string(), at: v.number(), revision: v.number(), canClose: v.boolean(),
});

const rulesResult = v.object({ hold: v.boolean(), gentle: v.boolean() });
/** Only which rules run today, for someone who treats without `care`: no text, no reason, not even that there are other warnings. */
export const rules = customerQuery({
  permission: 'treat',
  args: { customerId: v.id('customers') },
  returns: rulesResult,
  handler: async (ctx, args) => {
    const { customerIds } = await requireCustomerSubject(ctx, 'treat', args.customerId);
    // eslint-disable-next-line convex-queries/no-clock -- the server's day decides which rules run; the visit page asks again each day through `seenOn`
    const today = resortTodayIso();
    const [hold, gentle] = await Promise.all([ruleRuns(ctx, customerIds, 'hold', [today]), ruleRuns(ctx, customerIds, 'gentle', [today])]);
    return { hold, gentle };
  },
});

const listResult = v.object({ warnings: v.array(warningView), more: v.boolean() });
/** The newest 100 open ones (openWarnings). It never refuses for being long, so old ones can always be closed. */
export const list = customerQuery({
  permission: 'care',
  /** `today`: only the ones in effect today, strictest first, as the page's header counts them. */
  args: { customerId: v.id('customers'), today: v.optional(v.boolean()) },
  returns: listResult,
  handler: async (ctx, args): Promise<Infer<typeof listResult>> => {
    const { actor, customerIds } = await requireCustomerSubject(ctx, 'care', args.customerId);
    const [{ warnings: open, more }, words] = await Promise.all([openWarnings(ctx, customerIds), warningWords(ctx, actor, customerIds)]);
    // eslint-disable-next-line convex-queries/no-clock -- the server's day decides which are in effect; the visit page asks again each day through `seenOn`
    const warnings = args.today ? warningsInEffect(open, resortTodayIso()) : open;
    const name = staffNames(ctx);
    const close = canCustomer(actor, 'note'), doctor = canCustomer(actor, 'healthAdd');
    return {
      more,
      warnings: await Promise.all(warnings.map(async row => {
        return {
          id: row._id, ...words(row),
          rule: row.rule ?? null, source: row.source.kind, from: row.from, until: row.until ?? null,
          by: await name(row.by), at: row.at, revision: row.revision, canClose: row.rule ? doctor : close,
        };
      })),
    };
  },
});

const openResult = v.object({ warningId: v.id('customerWarnings') });
/** A warning written by hand (private/manualWarning). */
export const open = customerMutation({
  permission: 'note',
  args: {
    customerId: v.id('customers'), text: v.string(), detail: v.optional(v.string()), sensitivity, rule: v.optional(warningRule),
    until: v.optional(v.string()), operationKey: v.string(),
  },
  returns: openResult,
  handler: async (ctx, args): Promise<Infer<typeof openResult>> => {
    const subject = await requireCustomerSubject(ctx, 'note', args.customerId);
    return { warningId: await writeManualWarning(ctx, subject, args) };
  },
});

/** Closes a warning; the row stays. A doctor's rule needs `healthAdd`, a care note `note`. */
export const close = customerMutation({
  permission: 'any',
  args: { warningId: v.id('customerWarnings'), expectedRevision: v.number(), reason: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.warningId);
    const { actor } = await requireRowSubject(ctx, 'any', row);
    if (!row) return null;
    if (!canCustomer(actor, row.rule ? 'healthAdd' : 'note')) refuse('not_authorized', 'Not authorized');
    if (!row.open) return null;
    if (row.revision !== args.expectedRevision) refuse('conflict', 'Someone else changed this warning. Check it and try again.');
    const reason = args.reason?.trim().slice(0, 200);
    await ctx.db.patch(row._id, { open: false, revision: row.revision + 1, closed: { by: actor.email, at: Date.now(), ...(reason ? { reason } : {}) } });
    return null;
  },
});
