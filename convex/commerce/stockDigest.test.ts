// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, internal } from '../_generated/api';
import type { Doc } from '../_generated/dataModel';
import type { MutationCtx } from '../_generated/server';
import crons from '../crons';
import schema from '../schema';
import { resortLocalParts } from '../shared/time';
import { asTestOwner, seedTestBranch } from '../testing/staff.test-support';
import { stockSearchFields } from './private/stockCatalog';

const modules = import.meta.glob('/convex/**/*.ts');
const digest = internal.commerce.stockDigest;
const minute = 60_000;
const day = 24 * 60 * minute;
/** 08:00 in Bangkok on 18 Dec 2026: when the cron runs. */
const MORNING = Date.UTC(2026, 11, 18, 1, 0);
const SITE = 'https://resort.example';
const noRoles = { requester: false, approver: false, buyer: false, receiver: false, lead: false };

type Email = { to: string[]; subject: string; html: string };
let sent: { emails: Email[]; line: { to: string; text: string }[] };

beforeEach(() => {
  // Scheduled pages run only when a test drains them; the clock is set per test.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(MORNING);
  vi.stubEnv('RESEND_API_KEY', 're_test_only');
  vi.stubEnv('EMAIL_FROM', 'stock@example.com');
  vi.stubEnv('SITE_URL', `${SITE}/`);
  vi.stubEnv('LINE_CHANNEL_ACCESS_TOKEN', 'line-tok');
  vi.stubEnv('STAFF_LINE_USER_ID', 'U-staff');
  sent = { emails: [], line: [] };
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const href = String(url);
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    if (href.startsWith('https://api.resend.com/')) {
      sent.emails.push(body as unknown as Email);
      return new Response(JSON.stringify({ id: `email-${sent.emails.length}` }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (href.startsWith('https://api.line.me/')) {
      sent.line.push({ to: body.to as string, text: (body.messages as { text: string }[])[0]!.text });
      return new Response('{}', { status: 200 });
    }
    throw new Error(`Unexpected fetch to ${href}`);
  }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

type Item = { sku?: string; onHand?: number; reorderPoint?: number; productStatus?: 'active' | 'archived' };

/** A branch with its stock staff, and a way to add items and lots to it. */
async function fixture(key = 'beach-shop') {
  const t = convexTest(schema, modules);
  const owner = await asTestOwner(t, { email: 'owner@example.com', emailVerified: true, tokenIdentifier: 'owner' });
  const branchId = await t.run(ctx => seedTestBranch(ctx, key));
  const lead = t.withIdentity({ email: 'lead@example.com', emailVerified: true, tokenIdentifier: 'lead@example.com' });
  const categoryId = await t.run(ctx => ctx.db.insert('productCategories', { name: 'Shop', sort: 1 }));

  async function staff(email: string, roles: Partial<typeof noRoles>, grant: Partial<Doc<'staffGrants'>> = {}, at = branchId) {
    return await t.run(async ctx => {
      const staffGrantId = await ctx.db.insert('staffGrants', {
        email, role: 'manager', branchIds: [at], tokenIdentifier: email, createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com', ...grant,
      });
      await ctx.db.insert('stockGrants', { branchId: at, staffGrantId, roles: { ...noRoles, ...roles }, revision: 1, changedBy: 'seed', changedAt: 1 });
      return staffGrantId;
    });
  }

  async function insertItem(ctx: MutationCtx, name: string, label: string, item: Item, at = branchId) {
    const productStatus = item.productStatus ?? 'active';
    const product = { name, status: productStatus };
    const productId = await ctx.db.insert('products', {
      categoryId, ...product, vatProfile: 'standard', options: [], minPrice: 1000, maxPrice: 1000, variantCount: 1, sort: 1, revision: 0,
    });
    const variant = { label, ...(item.sku ? { sku: item.sku } : {}) };
    const variantId = await ctx.db.insert('productVariants', {
      productId, optionValueIds: [], price: 1000, status: 'active', revision: 0, ...variant, ...stockSearchFields(product, variant),
    });
    if (item.onHand !== undefined) await ctx.db.insert('stockLevels', { branchId: at, variantId, productId, onHand: item.onHand, revision: 1 });
    if (item.reorderPoint !== undefined) {
      await ctx.db.insert('stockReorderPoints', { branchId: at, variantId, quantity: item.reorderPoint, revision: 1, changedBy: 'seed', changedAt: 1 });
    }
    return variantId;
  }
  const item = (name: string, label: string, details: Item, at = branchId) => t.run(ctx => insertItem(ctx, name, label, details, at));

  /** A lot-tracked item whose lots (code, expiry, units) hold all its stock at the branch. */
  async function lots(name: string, label: string, rows: [string, number, number][]) {
    return await t.run(async ctx => {
      const onHand = rows.reduce((sum, [, , units]) => sum + units, 0);
      const variantId = await insertItem(ctx, name, label, { onHand });
      await ctx.db.patch(variantId, { lotTracked: true });
      await ctx.db.insert('stockTracking', { variantId, enabledBy: 'seed', enabledAt: 1 });
      for (const [code, expiresAt, units] of rows) {
        const lotId = await ctx.db.insert('stockLots', { variantId, code, expiresAt, receivedAt: MORNING - 200 * day });
        await ctx.db.insert('stockLotBalances', { branchId, variantId, lotId, expiresAt, onHand: units, inStock: true, revision: 1 });
      }
      return variantId;
    });
  }

  const digests = () => t.run(ctx => ctx.db.query('stockDigests').collect());
  /** The 08:00 run, with every scheduled page and send drained. */
  async function runMorning() {
    await t.mutation(digest.start, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);
  }
  return { t, owner, lead, branchId, staff, item, lots, digests, runMorning };
}

/** The usual stock team: a lead and a buyer get it; a receiver, an open invitation and a removed lead don't. */
async function team(f: Awaited<ReturnType<typeof fixture>>) {
  await f.staff('lead@example.com', { lead: true, receiver: true });
  await f.staff('Buyer@Example.com ', { buyer: true });
  await f.staff('receiver@example.com', { receiver: true });
  await f.staff('invited@example.com', { lead: true }, { tokenIdentifier: undefined, inviteExpiresAt: MORNING + day });
  await f.staff('removed@example.com', { lead: true }, { branchIds: [] });
}

/** The branch: one item of each kind the digest reports, and some it must not. */
async function stockedBranch() {
  const f = await fixture();
  await team(f);
  const low = await f.item('Sun cream', 'SPF 50', { sku: 'SUN-50', onHand: 2, reorderPoint: 5 });
  const out = await f.item('After-sun gel', '200 ml', { sku: 'GEL-200', onHand: 0, reorderPoint: 3 });
  const negative = await f.item('Beach towel', 'Blue', { onHand: -2, reorderPoint: 1 });
  await f.item('Flip flops', 'M', { sku: 'FLIP-M', onHand: 10, reorderPoint: 5 });
  await f.item('Sarong', 'Red', { reorderPoint: 4 });
  await f.item('Old hat', 'One size', { sku: 'HAT-1', onHand: 1, reorderPoint: 5, productStatus: 'archived' });
  await f.item('Postcard', 'Sunset', { sku: 'CARD-1', onHand: 0 });
  const lotted = await f.lots('Aloe gel', '100 ml', [['L-EXP', MORNING - day, 2], ['L-SOON', MORNING + 3 * day, 4], ['L-LATER', MORNING + 20 * day, 6]]);
  return { ...f, low, out, negative, lotted };
}

it('runs at 08:00 Bangkok every day', () => {
  const job = (crons as unknown as { crons: Record<string, { name: string; schedule: unknown }> }).crons['stock morning digest'];
  expect(job.schedule).toEqual({ type: 'cron', cron: '0 1 * * *' });
  expect(job.name).toBe('commerce/stockDigest:start');
  expect(resortLocalParts(MORNING)).toMatchObject({ date: '2026-12-18', time: '08:00' });
});

it('sends one digest to the branch leads and buyers, by email and staff LINE, and every line opens its filtered view', async () => {
  const f = await stockedBranch();
  await f.runMorning();

  const [row] = await f.digests();
  expect(await f.digests()).toHaveLength(1);
  expect(row).toMatchObject({
    branchId: f.branchId, day: '2026-12-18', status: 'sent', email: 'sent', line: 'sent',
    recipients: ['buyer@example.com', 'lead@example.com'],
  });
  expect([row!.low.total, row!.out.total, row!.expired.total, row!.expiring.total]).toEqual([1, 2, 1, 1]);
  expect(row!.low.items).toEqual([{ name: 'Sun cream · SPF 50', sku: 'SUN-50', onHand: 2, reorderPoint: 5, href: '/admin/stock/balances?view=low-stock' }]);
  expect(row!.out.items.map(line => [line.name, line.onHand, line.href])).toEqual(expect.arrayContaining([
    ['After-sun gel · 200 ml', 0, '/admin/stock/balances?q=GEL-200'],
    ['Beach towel · Blue', -2, '/admin/stock/balances?q=Beach+towel'],
  ]));
  expect(row!.expired.items).toEqual([{
    name: 'Aloe gel · 100 ml', onHand: 2, lotCode: 'L-EXP', expiresAt: MORNING - day, href: '/admin/stock/expansion?view=lots&expiry=expired',
  }]);
  expect(row!.expiring.items).toMatchObject([{ lotCode: 'L-SOON', onHand: 4, href: '/admin/stock/expansion?view=lots&expiry=week' }]);

  expect(sent.emails).toHaveLength(1);
  const [email] = sent.emails;
  expect(email!.to).toEqual(['buyer@example.com', 'lead@example.com']);
  expect(email!.subject).toBe('Stock at beach-shop, 18 Dec 2026: 2 out, 1 low, 1 expired, 1 expiring');
  expect(sent.line).toEqual([{ to: 'U-staff', text: expect.stringContaining('Morning stock digest · beach-shop · 18 Dec 2026') as unknown as string }]);
  const text = sent.line[0]!.text;
  expect(text).toContain('• Sun cream · SPF 50 (SUN-50): 2 on hand, reorder at 5');
  expect(text).toContain('• Aloe gel · 100 ml: lot L-SOON, 4 on hand, expires 21 Dec 2026');

  // Every line, in the email and on LINE, links to the view it came from, and that view lists it.
  const lines = [row!.low, row!.out, row!.expired, row!.expiring].flatMap(section => section.items);
  for (const line of lines) {
    const link = `${SITE}${line.href}`;
    expect(email!.html).toContain(`<a href="${link.replace(/&/g, '&amp;')}">`);
    expect(text).toContain(link);
    const url = new URL(link);
    if (url.pathname === '/admin/stock/balances') {
      const view = url.searchParams.get('view');
      const search = url.searchParams.get('q');
      const listed = await f.lead.query(api.commerce.stock.listBalances, {
        branchId: f.branchId, includeReorderPoint: true, paginationOpts: { numItems: 25, cursor: null },
        ...(view === 'low-stock' ? { lowOnly: true } : { search: search! }),
      });
      expect(listed.page.map(balance => `${balance.productName} · ${balance.label}`), line.href).toContain(line.name);
    } else {
      expect(url.pathname).toBe('/admin/stock/expansion');
      expect(url.searchParams.get('view')).toBe('lots');
      const window = url.searchParams.get('expiry') as 'expired' | 'week';
      const listed = await f.lead.query(api.commerce.stockExpansion.branchExpiry, { branchId: f.branchId, window, paginationOpts: { numItems: 25, cursor: null } });
      expect(listed.page.map(lot => lot.code), line.href).toContain(line.lotCode);
    }
  }
  // Healthy, never stocked, archived, unwatched and later-expiring stock stays out of it.
  for (const quiet of ['Flip flops', 'Sarong', 'Old hat', 'Postcard', 'L-LATER']) {
    expect(email!.html).not.toContain(quiet);
    expect(text).not.toContain(quiet);
  }
});

it('sends nothing and writes nothing for a branch with nothing to report', async () => {
  const f = await fixture();
  await team(f);
  await f.item('Flip flops', 'M', { sku: 'FLIP-M', onHand: 10, reorderPoint: 5 });
  await f.lots('Aloe gel', '100 ml', [['L-LATER', MORNING + 20 * day, 6]]);
  await f.runMorning();
  expect(await f.digests()).toEqual([]);
  expect(sent).toEqual({ emails: [], line: [] });
});

it('sends nothing new on a rerun the same Bangkok day, and again the next day from midnight Bangkok', async () => {
  const f = await stockedBranch();
  // 06:00 in Bangkok is still the previous day in UTC: the day is Bangkok's, so the 08:00 run finds it done.
  vi.setSystemTime(MORNING - 2 * 60 * minute);
  await f.runMorning();
  expect((await f.digests()).map(row => row.day)).toEqual(['2026-12-18']);
  vi.setSystemTime(MORNING);
  await f.runMorning();
  vi.setSystemTime(Date.UTC(2026, 11, 18, 16, 59, 59)); // 23:59:59 in Bangkok
  await f.runMorning();
  expect(await f.digests()).toHaveLength(1);
  expect([sent.emails.length, sent.line.length]).toEqual([1, 1]);

  vi.setSystemTime(Date.UTC(2026, 11, 18, 17, 0)); // 00:00 on 19 Dec in Bangkok
  await f.runMorning();
  expect((await f.digests()).map(row => row.day)).toEqual(['2026-12-18', '2026-12-19']);
  expect([sent.emails.length, sent.line.length]).toEqual([2, 2]);
});

it('claims the day once when two runs overlap', async () => {
  const f = await stockedBranch();
  await f.t.mutation(digest.start, {});
  await f.t.mutation(digest.start, {});
  await f.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await f.digests()).toHaveLength(1);
  expect(sent.emails).toHaveLength(1);
});

it('lets the owner switch a branch off, and a switched-off branch gets nothing', async () => {
  const f = await stockedBranch();
  const branchId = f.branchId;
  await expect(f.owner.query(api.commerce.stock.access, { branchId })).resolves.toMatchObject({ morningDigest: true, policyRevision: 0 });
  // Only the owner changes it.
  await expect(f.lead.mutation(api.commerce.stockDigest.setMorningDigest, { branchId, enabled: false, expectedRevision: 0 })).rejects.toThrow();
  expect(await f.owner.mutation(api.commerce.stockDigest.setMorningDigest, { branchId, enabled: false, expectedRevision: 0 })).toBe(1);
  await expect(f.owner.mutation(api.commerce.stockDigest.setMorningDigest, { branchId, enabled: true, expectedRevision: 0 }))
    .rejects.toMatchObject({ data: { code: 'STALE_STOCK_POLICY' } });
  // Saving the value it already has changes nothing.
  expect(await f.owner.mutation(api.commerce.stockDigest.setMorningDigest, { branchId, enabled: false, expectedRevision: 1 })).toBe(1);
  await expect(f.lead.query(api.commerce.stock.access, { branchId })).resolves.toMatchObject({ morningDigest: false, policyRevision: 1 });
  const history = await f.t.run(ctx => ctx.db.query('recordChanges')
    .withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', 'stockBranchPolicy').eq('entityId', branchId)).collect());
  expect(history.map(row => [row.kind, row.before, row.after, row.actor])).toEqual([
    ['stock_digest_changed', { morningDigest: true }, { morningDigest: false }, 'owner@example.com'],
  ]);

  await f.runMorning();
  expect(await f.digests()).toEqual([]);
  expect(sent).toEqual({ emails: [], line: [] });

  // Switched back on the same day, the next run sends it.
  expect(await f.owner.mutation(api.commerce.stockDigest.setMorningDigest, { branchId, enabled: true, expectedRevision: 1 })).toBe(2);
  await f.runMorning();
  expect(await f.digests()).toHaveLength(1);
  expect(sent.emails).toHaveLength(1);
});

it('stops a digest whose branch was switched off while its pages ran', async () => {
  const f = await stockedBranch();
  await f.t.mutation(digest.start, {});
  await f.t.run(ctx => ctx.db.insert('stockBranchPolicies', {
    branchId: f.branchId, directOrder: false, directReceipt: false, morningDigest: false, revision: 1, changedBy: 'owner', changedAt: Date.now(),
  }));
  await f.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await f.digests()).toEqual([]);
  expect(sent.emails).toEqual([]);
});

it('skips recipients without a usable email, and the branch when nobody is left', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const f = await fixture();
  await f.staff('not-an-email', { lead: true });
  await f.staff('invited@example.com', { buyer: true }, { tokenIdentifier: undefined, inviteExpiresAt: MORNING + day });
  await f.staff('receiver@example.com', { receiver: true });
  await f.item('Sun cream', 'SPF 50', { sku: 'SUN-50', onHand: 2, reorderPoint: 5 });
  await f.runMorning();
  expect(await f.digests()).toEqual([]);
  expect(sent).toEqual({ emails: [], line: [] });
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('No stock lead or buyer with an email'));

  // A lead with a usable address gets it; the one without is left out.
  await f.staff('lead@example.com', { lead: true });
  await f.runMorning();
  expect((await f.digests()).map(row => row.recipients)).toEqual([['lead@example.com']]);
  expect(sent.emails.map(email => email.to)).toEqual([['lead@example.com']]);
  warn.mockRestore();
});

it('skips the staff LINE when it is not set up, and email when Resend is not, without failing the other', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const f = await stockedBranch();
  vi.stubEnv('STAFF_LINE_USER_ID', '');
  await f.runMorning();
  expect((await f.digests()).map(row => [row.email, row.line])).toEqual([['sent', 'skipped']]);
  expect([sent.emails.length, sent.line.length]).toEqual([1, 0]);

  vi.setSystemTime(Date.UTC(2026, 11, 19, 1, 0));
  vi.stubEnv('STAFF_LINE_USER_ID', 'U-staff');
  vi.stubEnv('RESEND_API_KEY', '');
  await f.runMorning();
  expect((await f.digests()).map(row => [row.day, row.email, row.line])).toEqual([['2026-12-18', 'sent', 'skipped'], ['2026-12-19', 'skipped', 'sent']]);
  expect([sent.emails.length, sent.line.length]).toEqual([1, 1]);

  // Neither channel set up: nothing is claimed, so a later run that day can still send it.
  vi.setSystemTime(Date.UTC(2026, 11, 20, 1, 0));
  vi.stubEnv('STAFF_LINE_USER_ID', '');
  await f.runMorning();
  expect((await f.digests()).map(row => row.day)).toEqual(['2026-12-18', '2026-12-19']);
  warn.mockRestore();
});

it('records a failed send without retrying it', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const f = await stockedBranch();
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ message: 'down' }), { status: 500, headers: { 'Content-Type': 'application/json' } })));
  await f.runMorning();
  expect((await f.digests()).map(row => [row.status, row.email, row.line])).toEqual([['sent', 'failed', 'failed']]);
  await f.runMorning();
  expect(await f.digests()).toHaveLength(1);
  error.mockRestore();
});

it('reads a branch of many watched items in scheduled pages and lists the first ten with the total', async () => {
  const f = await fixture();
  await team(f);
  await f.t.run(async ctx => {
    for (let index = 0; index < 205; index++) {
      const categoryId = (await ctx.db.query('productCategories').first())!._id;
      const product = { name: `Soap ${String(index).padStart(3, '0')}`, status: 'active' as const };
      const productId = await ctx.db.insert('products', {
        categoryId, ...product, vatProfile: 'standard', options: [], minPrice: 100, maxPrice: 100, variantCount: 1, sort: index, revision: 0,
      });
      const variantId = await ctx.db.insert('productVariants', {
        productId, optionValueIds: [], price: 100, status: 'active', revision: 0, label: 'Bar', ...stockSearchFields(product, { label: 'Bar' }),
      });
      await ctx.db.insert('stockLevels', { branchId: f.branchId, variantId, productId, onHand: 1, revision: 1 });
      await ctx.db.insert('stockReorderPoints', { branchId: f.branchId, variantId, quantity: 2, revision: 1, changedBy: 'seed', changedAt: 1 });
    }
  });
  await f.t.mutation(digest.start, {});
  await f.t.finishAllScheduledFunctions(vi.runAllTimers);
  const pages = await f.t.run(ctx => ctx.db.system.query('_scheduled_functions').collect());
  expect(pages.filter(job => job.name === 'commerce/stockDigest:collect')).toHaveLength(2);
  const [row] = await f.digests();
  expect(row!.low).toMatchObject({ total: 205, capped: false });
  expect(row!.low.items).toHaveLength(10);
  expect(sent.emails[0]!.html).toContain('Low stock (205)');
  expect(sent.emails[0]!.html).toContain('And 195 more.');
  expect(sent.line[0]!.text).toContain('And 195 more.');
});

it('starts every active branch and only those', async () => {
  const f = await stockedBranch();
  const other = await f.t.run(async ctx => {
    const hill = await seedTestBranch(ctx, 'hill-shop');
    const closed = await seedTestBranch(ctx, 'old-shop');
    await ctx.db.patch(closed, { state: 'suspended' });
    return { hill, closed };
  });
  // Hill shop has a low item and a buyer; the suspended shop has both too, but is not running.
  await f.staff('hill@example.com', { buyer: true }, {}, other.hill);
  await f.staff('closed@example.com', { buyer: true }, {}, other.closed);
  await f.item('Sun hat', 'L', { sku: 'HAT-L', onHand: 1, reorderPoint: 2 }, other.hill);
  await f.item('Sun hat', 'S', { sku: 'HAT-S', onHand: 1, reorderPoint: 2 }, other.closed);
  await f.runMorning();
  const rows = await f.digests();
  expect(rows.map(row => [row.branchId, row.recipients])).toEqual(expect.arrayContaining([
    [f.branchId, ['buyer@example.com', 'lead@example.com']], [other.hill, ['hill@example.com']],
  ]));
  expect(rows).toHaveLength(2);
  expect(sent.emails.map(email => email.subject).sort()).toEqual([
    'Stock at beach-shop, 18 Dec 2026: 2 out, 1 low, 1 expired, 1 expiring',
    'Stock at hill-shop, 18 Dec 2026: 1 low',
  ]);
});
