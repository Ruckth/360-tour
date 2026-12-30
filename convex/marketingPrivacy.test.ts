// @vitest-environment edge-runtime
import { asTestOwner, seedTestBranch } from './testing/staff.test-support';
import { convexTest } from 'convex-test';
import { expect, it } from 'vitest';
import { api } from './_generated/api';
import schema from './schema';

const modules = import.meta.glob('./**/*.ts');
it.each(['viewer', 'marketer', 'finance', 'manager', 'admin'] as const)('protects live partner notes and credit history for %s', async role => {
  const t = convexTest(schema, modules);
  const admin = await asTestOwner(t, { emailVerified: true, email: 'private-actor@example.com', tokenIdentifier: 'admin' });
  const reader = role === 'admin' ? admin : t.withIdentity({ emailVerified: true, email: 'reader@example.com', tokenIdentifier: 'reader' });
  const full = ['admin', 'finance', 'manager'].includes(role);
  if (role !== 'admin') await t.run(ctx => ctx.db.insert('marketingGrants', {
    email: 'reader@example.com', tokenIdentifier: 'reader', role, createdAt: 1, updatedAt: 1, updatedByEmail: 'private-actor@example.com'
  }));
  const campaignId = await admin.mutation(api.marketing.commands.saveCampaign.saveCampaign, { name: 'Partner campaign', source: 'partner', medium: 'affiliate' });
  const affiliateId = await admin.mutation(api.marketing.commands.saveAffiliate.saveAffiliate, {
    name: 'Partner', slug: 'private-partner', campaignId, contactEmail: 'private-partner@example.com', notes: 'Guest private-guest@example.com +66811112222'
  });
  const creditId = await t.run(async ctx => {
    const id = await ctx.db.insert('affiliateCredits', {
      sourceKey: 'privacy-test', snapshot: { capturedAt: 1, candidates: [{ affiliateId, name: 'Partner', slug: 'private-partner', origin: 'link', eligible: true, contactEmail: 'private-partner@example.com' }], flags: [] },
      affiliateId, state: 'pending', eligibleNet: 10000, approvedNet: 0, eligible: true, revision: 1, createdAt: 1, updatedAt: 1, reason: 'Guest private-guest@example.com'
    });
    await ctx.db.insert('affiliateCreditChanges', { creditId: id, revision: 1, actor: 'private-actor@example.com', kind: 'created', reason: 'Guest private-guest@example.com', state: 'pending', eligibleNet: 10000, approvedNet: 0, affiliateId, recordedAt: 1 });
    return id;
  });
  const partners = await reader.query(api.marketing.affiliates.listAffiliates, {});
  const detail = await reader.query(api.marketing.affiliates.getCredit, { creditId });
  const credits = await reader.query(api.marketing.affiliates.listCredits, {});
  if (full) {
    expect(partners.rows[0]).toMatchObject({ contactEmail: 'private-partner@example.com', notes: 'Guest private-guest@example.com +66811112222', updatedByEmail: 'private-actor@example.com' });
    expect(detail?.history[0]).toMatchObject({ actor: 'private-actor@example.com', reason: 'Guest private-guest@example.com' });
  } else {
    for (const result of [partners, detail, credits]) {
      const json = JSON.stringify(result);
      expect(json).not.toContain('private-partner@example.com');
      expect(json).not.toContain('private-guest@example.com');
      expect(json).not.toContain('private-actor@example.com');
      expect(json).not.toContain('+66811112222');
    }
    expect(detail?.history[0]).toMatchObject({ actor: 'Staff', reason: null, reasonHidden: true });
  }
});

const contacts = { contactEmail: 'desk@example.com', contactPhone: '+66811112222', lineId: 'desk.line', notes: 'Pays monthly' };
/** A Marketing manager whose own staff list opens no customer details (`limited`), or all of them. */
async function partnerManager(limited: boolean) {
  const t = convexTest(schema, modules);
  const admin = await asTestOwner(t, { emailVerified: true, email: 'owner@example.com', tokenIdentifier: 'owner' });
  await t.run(async ctx => {
    await ctx.db.insert('staffGrants', { email: 'm@example.com', tokenIdentifier: 'm', role: 'manager', branchIds: [await seedTestBranch(ctx)], displayName: null, ...(limited ? { customerAccess: ['book', 'money'] as const } : {}), createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com' } as never);
    await ctx.db.insert('marketingGrants', { email: 'm@example.com', tokenIdentifier: 'm', role: 'manager', createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com' });
  });
  const campaignId = await admin.mutation(api.marketing.commands.saveCampaign.saveCampaign, { name: 'Partners', source: 'partner', medium: 'affiliate' });
  const saved = { name: 'Desk Example', slug: 'desk', campaignId };
  const id = await admin.mutation(api.marketing.commands.saveAffiliate.saveAffiliate, { ...saved, ...contacts });
  return { t, admin, campaignId, saved, id, manager: t.withIdentity({ emailVerified: true, email: 'm@example.com', tokenIdentifier: 'm' }), stored: async () => (await t.run(ctx => ctx.db.get(id)))! };
}
const { saveAffiliate } = api.marketing.commands.saveAffiliate;

it.each([['left out', {}], ['empty', { contactEmail: '', contactPhone: '', lineId: '', notes: '' }], ['made up', { contactEmail: 'x@example.com', notes: 'Mine' }]])('keeps partner contacts and notes this person is not shown, sent %s', async (_, sent) => {
  const { manager, saved, id, stored } = await partnerManager(true);
  const seen = (await manager.query(api.marketing.affiliates.listAffiliates, {})).rows[0]!;
  expect([seen.notes, seen.contactEmail, seen.contactPhone, seen.lineId]).toEqual([undefined, undefined, undefined, undefined]);
  await manager.mutation(saveAffiliate, { ...saved, ...sent, id, name: 'Desk Renamed', expectedUpdatedAt: seen.updatedAt });
  expect(await stored()).toMatchObject({ name: 'Desk Renamed', ...contacts });
});

it('lets a person who is shown partner contacts and notes clear them', async () => {
  const { manager, saved, id, stored } = await partnerManager(false);
  await manager.mutation(saveAffiliate, { ...saved, id });
  const after = await stored();
  expect([after.notes, after.contactEmail, after.contactPhone, after.lineId]).toEqual([undefined, undefined, undefined, undefined]);
});

it.each([true, false])('keeps an ad spend note only for a person who is not shown it (limited: %s)', async limited => {
  const { t, admin, manager, campaignId } = await partnerManager(limited);
  const spend = { campaignId, amount: 10_000, from: '2026-12-01', to: '2026-12-02' };
  const id = await admin.mutation(api.marketing.report.saveSpend, { ...spend, note: 'Invoice 7' });
  await manager.mutation(api.marketing.report.saveSpend, { ...spend, id, amount: 20_000 });
  const stored = (await t.run(ctx => ctx.db.get(id)))!;
  expect([stored.amount, stored.note]).toEqual([20_000, limited ? 'Invoice 7' : undefined]);
});
