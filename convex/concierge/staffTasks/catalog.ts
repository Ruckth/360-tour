import { v } from 'convex/values';
import { staffQuery } from '../../auth/model';
import { staffTaskOp } from '../../shared/staffTasks';
import { tasksFor } from './registry';

/**
 * The Ask AI Tasks menu: which tasks this person may prepare, from the server's own registry. The browser only
 * words and draws them (and offers a task only if it has a form for it); it never decides who may run what.
 */
export const list = staffQuery({
  capability: 'manageTeam',
  args: {},
  returns: v.array(v.object({
    kind: v.string(),
    op: staffTaskOp,
    impact: v.union(v.literal('normal'), v.literal('high')),
    ownerOnly: v.boolean(),
    undo: v.union(v.literal('reverse'), v.literal('none')),
    typedField: v.union(v.string(), v.null()),
  })),
  handler: async (ctx) => tasksFor(ctx.staff).map(task => ({
    kind: task.kind,
    op: task.op,
    impact: task.impact,
    ownerOnly: task.ownerOnly,
    /** `reverse`: every change can be undone while its records are unchanged; `none`: it has no undo. */
    undo: task.reverse ? ('reverse' as const) : ('none' as const),
    typedField: task.impact === 'high' ? task.typedField : null,
  })),
});
