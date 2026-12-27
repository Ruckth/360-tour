// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { describe, expect, it } from 'vitest';
import { api } from './_generated/api';
import { createHarness } from './testing/harness';
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';

const OWNER = { email: 'owner@example.com', emailVerified: true, tokenIdentifier: 'issuer|owner' };
const MANAGER = { email: 'manager@example.com', emailVerified: true, tokenIdentifier: 'issuer|manager' };

describe('Ask AI Tasks menu list', () => {
  it('lists the tasks an owner may prepare, with the facts the page words and nothing else', async () => {
    const t = createHarness(convexTest);
    const owner = await asTestOwner(t, OWNER);
    expect(await owner.query(api.concierge.staffTasks.catalog.list, {})).toEqual([
      { kind: 'resume_waiting_email', op: 'run', impact: 'normal', ownerOnly: true, undo: 'none', typedField: null },
      { kind: 'create_coupon', op: 'create', impact: 'normal', ownerOnly: true, undo: 'reverse', typedField: null },
      { kind: 'change_coupon', op: 'update', impact: 'normal', ownerOnly: true, undo: 'reverse', typedField: null },
      { kind: 'record_ad_spend', op: 'create', impact: 'normal', ownerOnly: true, undo: 'reverse', typedField: null },
      { kind: 'make_tracking_link', op: 'create', impact: 'normal', ownerOnly: true, undo: 'reverse', typedField: null },
      { kind: 'clear_duplicate_sku', op: 'update', impact: 'normal', ownerOnly: true, undo: 'reverse', typedField: null },
      { kind: 'change_cost_method', op: 'update', impact: 'high', ownerOnly: true, undo: 'reverse', typedField: 'approvalRef' },
      // The stock tasks also need the stock role at the branch they name, checked when the card is prepared.
      { kind: 'request_stock', op: 'create', impact: 'normal', ownerOnly: true, undo: 'reverse', typedField: null },
      { kind: 'set_reorder_point', op: 'update', impact: 'normal', ownerOnly: true, undo: 'reverse', typedField: null },
      { kind: 'draft_transfer', op: 'create', impact: 'normal', ownerOnly: true, undo: 'reverse', typedField: null },
      { kind: 'teach_answer', op: 'create', impact: 'normal', ownerOnly: true, undo: 'reverse', typedField: null },
      { kind: 'invite_teammate', op: 'create', impact: 'normal', ownerOnly: true, undo: 'reverse', typedField: null },
      { kind: 'block_villa_dates', op: 'create', impact: 'normal', ownerOnly: true, undo: 'reverse', typedField: null },
      { kind: 'record_time_off', op: 'create', impact: 'normal', ownerOnly: true, undo: 'reverse', typedField: null },
      { kind: 'change_shift', op: 'update', impact: 'normal', ownerOnly: true, undo: 'reverse', typedField: null },
    ]);
  });

  it('refuses a manager and a signed-out caller', async () => {
    const t = createHarness(convexTest);
    await asTestOwner(t, OWNER);
    await t.run(async ctx => {
      const branchId = await seedTestBranch(ctx);
      await ctx.db.insert('staffGrants', { role: 'manager', email: MANAGER.email, tokenIdentifier: MANAGER.tokenIdentifier, branchIds: [branchId], createdAt: Date.now(), updatedAt: Date.now(), updatedByEmail: 'system:test' });
    });
    await expect(t.withIdentity(MANAGER).query(api.concierge.staffTasks.catalog.list, {})).rejects.toThrow('Not authorized');
    await expect(t.query(api.concierge.staffTasks.catalog.list, {})).rejects.toThrow();
  });
});
