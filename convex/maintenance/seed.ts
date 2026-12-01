import { v } from 'convex/values';
import { internalMutation } from '../_generated/server';
import { branchProfileFields } from '../branches/model';
import { seedScenario } from './scenarios';

/** CLI: bun run convex run maintenance/seed:seedAll '{"scenario":"demo-resort"}' */
export const seedAll = internalMutation({
  args: {
    scenario: v.optional(v.union(v.literal('empty'), v.literal('new-resort'), v.literal('demo-resort'), v.literal('busy-weekend'), v.literal('two-branch'))),
    primaryBranch: v.optional(v.object(branchProfileFields)),
    demoAccess: v.optional(v.boolean()),
  },
  handler: (ctx, { scenario = 'demo-resort', demoAccess, primaryBranch }) => seedScenario(ctx, scenario, demoAccess, primaryBranch),
});
