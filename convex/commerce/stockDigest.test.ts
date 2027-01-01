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
import { legacyUnattributedLotCode, PLACEHOLDER_LOT_EXPIRES_AT } from './private/stockExpansionLedger';

const modules = import.meta.glob('/convex/**/*.ts');
const digest = internal.commerce.stockDigest;
const minute = 60_000;
const day = 24 * 60 * minute;
/** 08:00 in Bangkok on 18 Dec 2026: when the cron runs. */
const MORNING = Date.UTC(2026, 11, 18, 1, 0);
const SITE = 'https://resort.example';
const noRoles = { requester: false, approver: false, buyer: false, receiver: false, lead: false };

type Email = { to: string; subject: string; html: string; key: string | null; validation: string | null };
let sent: { emails: Email[]; line: { to: string; text: string }[] };
/** Addresses Resend refuses in a batch (permissive validation: the rest still go). */
let refused: Set<string>;
/** What LINE's quota endpoints answer: no monthly limit unless a test sets one. */
let lineQuota: { quota: Record<string, unknown>; usage: number };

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
  refused = new Set();
  lineQuota = { quota: { type: 'none' }, usage: 0 };
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const href = String(url);
    const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (href === 'https://api.line.me/v2/bot/message/quota') return json(lineQuota.quota);
    if (href === 'https://api.line.me/v2/bot/message/quota/consumption') return json({ totalUsage: lineQuota.usage });
    const body = JSON.parse(String(init?.body)) as unknown;
    if (href.startsWith('https://api.resend.com/emails')) {
      const headers = new Headers(init?.headers);
      const [key, validation] = [headers.get('Idempotency-Key'), headers.get('x-batch-validation')];
      const emails = (Array.isArray(body) ? body : [body]) as Omit<Email, 'key' | 'validation'>[];
      const errors = emails.flatMap((email, index) => (refused.has(email.to) ? [{ index, message: `Invalid \`to\` field: ${email.to}` }] : []));
      sent.emails.push(...emails.filter(email => !refused.has(email.to)).map(email => ({ ...email, key, validation })));
      if (!Array.isArray(body)) return json({ id: 'email-1' });
      return json({ data: emails.filter(email => !refused.has(email.to)).map((_, index) => ({ id: `email-${index}` })), errors });
    }
    if (href === 'https://api.line.me/v2/bot/message/push') {
      const push = body as { to: string; messages: { text: string }[] };
      sent.line.push({ to: push.to, text: push.messages[0]!.text });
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

type Item = {
  sku?: string; onHand?: number; reorderPoint?: number; productStatus?: 'active' | 'archived';
  stockUnit?: string; purchasePack?: { label: string; size: number };
};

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
      ...(item.stockUnit ? { stockUnit: item.stockUnit } : {}), ...(item.purchasePack ? { purchasePack: item.purchasePack } : {}),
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
      const lotIds = [];
      for (const [code, expiresAt, units] of rows) {
        const lotId = await ctx.db.insert('stockLots', { variantId, code, expiresAt, receivedAt: MORNING - 200 * day });
        await ctx.db.insert('stockLotBalances', { branchId, variantId, lotId, expiresAt, onHand: units, inStock: true, revision: 1 });
        lotIds.push(lotId);
      }
      return { variantId, lotIds };
    });
  }
  /** Units returned before lot tracking began: the placeholder lot, with its stand-in date. */
  const untracked = (name: string, label: string, units: number) =>
    lots(name, label, [[legacyUnattributedLotCode, PLACEHOLDER_LOT_EXPIRES_AT, units]]);

  const digests = () => t.run(ctx => ctx.db.query('stockDigests').collect());
  /** The 08:00 run, with every scheduled page and send drained. */
  async function runMorning() {
    await t.mutation(digest.start, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);
  }
  return { t, owner, lead, branchId, staff, item, lots, untracked, digests, runMorning };
}

/**
 * The usual stock team: a lead (who may also raise requests) and a buyer get it; a receiver, an open invitation and a
 * removed lead don't.
 */
async function team(f: Awaited<ReturnType<typeof fixture>>) {
  await f.staff('lead@example.com', { lead: true, receiver: true, requester: true });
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

const amp = (url: string) => url.replace(/&/g, '&amp;');
const TEAM = [{ email: 'buyer@example.com' }, { email: 'lead@example.com', act: 'request' }];
const emailTo = (address: string) => sent.emails.find(email => email.to === address)!;
const subjectOf = (branch: string, counts: string) => `${branch} stock, 18 Dec: ${counts}`;

it('runs at 08:00 Bangkok every day', () => {
  const job = (crons as unknown as { crons: Record<string, { name: string; schedule: unknown }> }).crons['stock morning digest'];
  expect(job.schedule).toEqual({ type: 'cron', cron: '0 1 * * *' });
  expect(job.name).toBe('commerce/stockDigest:start');
  expect(resortLocalParts(MORNING)).toMatchObject({ date: '2026-12-18', time: '08:00' });
});

it('sends one digest to each branch lead and buyer and the staff LINE, and every link opens its view at the branch', async () => {
  const f = await stockedBranch();
  await f.runMorning();

  const [row] = await f.digests();
  expect(await f.digests()).toHaveLength(1);
  expect(row).toMatchObject({
    branchId: f.branchId, day: '2026-12-18', status: 'done', email: 'sent', line: 'sent',
    recipients: TEAM,
  });
  expect([row!.expired.total, row!.out.total, row!.low.total, row!.expiring.total, row!.untracked.total]).toEqual([1, 2, 1, 1, 0]);
  expect(row!.low.items).toEqual([{ variantId: f.low, name: 'Sun cream · SPF 50', sku: 'SUN-50', onHand: 2, reorderPoint: 5 }]);
  // Most urgent first: below zero before none.
  expect(row!.out.items.map(line => [line.name, line.onHand])).toEqual([['Beach towel · Blue', -2], ['After-sun gel · 200 ml', 0]]);
  expect(row!.expired.items).toEqual([{
    variantId: f.lotted.variantId, name: 'Aloe gel · 100 ml', onHand: 2, lotId: f.lotted.lotIds[0], lotCode: 'L-EXP', expiresAt: MORNING - day,
  }]);
  expect(row!.expiring.items).toMatchObject([{ lotCode: 'L-SOON', onHand: 4, lotId: f.lotted.lotIds[1] }]);
  expect(row!.requestVariantIds).toEqual([f.negative, f.out, f.low]);

  // One email per person: nobody sees who else got it. Resend can't send the batch twice, and one bad address
  // doesn't stop the rest.
  expect(sent.emails.map(email => email.to)).toEqual(['buyer@example.com', 'lead@example.com']);
  expect(new Set(sent.emails.map(email => email.key))).toEqual(new Set([`stock-digest/${row!._id}`]));
  expect(new Set(sent.emails.map(email => email.validation))).toEqual(new Set(['permissive']));
  const email = emailTo('lead@example.com');
  expect(email.subject).toBe(subjectOf('beach-shop', '1 expired · 2 out · 1 low · 1 expiring soon'));
  expect(email.html).toContain('Morning stock report · beach-shop');
  expect(email.html).toContain('below zero (−2) · count it · reorder point 1');
  expect(email.html).toContain('lot L-SOON · 4 on hand · expires Mon 21 Dec (in 3 days)');
  expect(email.html).toContain('lot L-EXP · 2 on hand · expired Thu 17 Dec (yesterday)');
  const text = sent.line[0]!.text;
  expect(sent.line).toHaveLength(1);
  expect(text.split('\n')[0]).toBe('Morning stock report · beach-shop · Fri 18 Dec 2026');
  expect(text).toContain('• Sun cream · SPF 50 (SUN-50): 2 on hand · reorder point 5');

  // Every section heading links to its view at this branch, and that view lists every line of the section.
  const branch = f.branchId;
  const views = {
    expired: `/admin/stock/expansion?view=lots&expiry=expired&branch=${branch}`,
    reorder: `/admin/stock/balances?view=low-stock&branch=${branch}`,
    expiring: `/admin/stock/expansion?view=lots&expiry=week&branch=${branch}`,
  };
  expect(email.html).toContain(`<a href="${amp(SITE + views.expired)}">Expired: take off the shelf (1)</a>`);
  expect(email.html).toContain(`<a href="${amp(SITE + views.reorder)}">Out of stock: reorder now (2)</a>`);
  expect(email.html).toContain(`<a href="${amp(SITE + views.reorder)}">Low: reorder soon (1)</a>`);
  expect(email.html).toContain(`<a href="${amp(SITE + views.expiring)}">Expiring within 7 days: use first (1)</a>`);
  for (const view of Object.values(views)) expect(text).toContain(`All at beach-shop: ${SITE}${view}&openExternalBrowser=1`);
  const page = { paginationOpts: { numItems: 25, cursor: null } };
  const lowView = await f.lead.query(api.commerce.stock.listBalances, { branchId: branch, includeReorderPoint: true, lowOnly: true, ...page });
  expect(lowView.page.map(balance => `${balance.productName} · ${balance.label}`).sort())
    .toEqual([...row!.out.items, ...row!.low.items].map(line => line.name).sort());
  for (const window of ['expired', 'week'] as const) {
    const listed = await f.lead.query(api.commerce.stockExpansion.branchExpiry, { branchId: branch, window, ...page });
    expect(listed.page.map(lot => lot.code)).toEqual([window === 'expired' ? 'L-EXP' : 'L-SOON']);
  }
  // A lot line opens that item's lots, at the lot; a reorder line has no page of its own, so it isn't a link.
  for (const lotId of f.lotted.lotIds.slice(0, 2)) {
    expect(email.html).toContain(`<a href="${amp(`${SITE}/admin/stock/expansion?view=lots&variantId=${f.lotted.variantId}&lotId=${lotId}&branch=${branch}`)}">Aloe gel · 100 ml</a>`);
  }
  const lotView = await f.lead.query(api.commerce.stockExpansion.lotBalances, { branchId: branch, variantId: f.lotted.variantId });
  expect(lotView.lots.map(lot => lot.lotId)).toEqual(expect.arrayContaining(f.lotted.lotIds.slice(0, 2)));
  expect(email.html).not.toContain('>Sun cream · SPF 50 (SUN-50)</a>');
  // Out and Low end with one purchase request for their items, most urgent first: for the lead, who may raise one.
  const request = `/admin/stock/purchasing?tab=requests&new=1&variants=${encodeURIComponent([f.negative, f.out, f.low].join(','))}&branch=${branch}`;
  expect(email.html).toContain(`<a href="${amp(SITE + request)}">Start a purchase request for these 3 items →</a>`);
  expect(emailTo('buyer@example.com').html).not.toContain('Start a purchase');
  expect(text).toContain(`Start a purchase request for these 3 items: ${SITE}${request}&openExternalBrowser=1`);
  expect(email.html.indexOf('Start a purchase request')).toBeGreaterThan(email.html.indexOf('Low: reorder soon'));
  expect(email.html.indexOf('Start a purchase request')).toBeLessThan(email.html.indexOf('Expiring within 7 days'));

  // Healthy, never stocked, archived, unwatched and later-expiring stock stays out of it.
  for (const quiet of ['Flip flops', 'Sarong', 'Old hat', 'Postcard', 'L-LATER']) {
    expect(email.html).not.toContain(quiet);
    expect(text).not.toContain(quiet);
  }
});

it('gives quantities their unit', async () => {
  const f = await fixture();
  await team(f);
  await f.item('Massage oil', 'Lavender', { onHand: 1_500, reorderPoint: 2_000, stockUnit: 'ml', purchasePack: { label: 'Bottle', size: 500 } });
  await f.item('Candle', 'Tall', { onHand: 1, reorderPoint: 3, purchasePack: { label: 'Box', size: 12 } });
  await f.item('Soap', 'Bar', { onHand: 2, reorderPoint: 4 });
  await f.runMorning();
  const html = sent.emails[0]!.html;
  expect(html).toContain('Massage oil · Lavender: 1,500 ml on hand · reorder point 2,000 ml');
  expect(html).toContain('Candle · Tall: 1 unit on hand · reorder point 3 units');
  expect(html).toContain('Soap · Bar: 2 on hand · reorder point 4');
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

it('never counts stock returned before lot tracking as expired, and lists it only when the digest goes out anyway', async () => {
  const f = await fixture();
  await team(f);
  const returned = await f.untracked('Body lotion', '250 ml', 3);
  await f.runMorning();
  expect(await f.digests()).toEqual([]);
  expect(sent).toEqual({ emails: [], line: [] });

  vi.setSystemTime(MORNING + day);
  await f.item('Sun cream', 'SPF 50', { onHand: 2, reorderPoint: 5 });
  await f.runMorning();
  const [row] = await f.digests();
  expect([row!.expired.total, row!.untracked.total]).toEqual([0, 1]);
  expect(row!.untracked.items).toEqual([{ variantId: returned.variantId, name: 'Body lotion · 250 ml', onHand: 3, lotId: returned.lotIds[0] }]);
  const email = sent.emails[0]!;
  expect(email.subject).toBe('beach-shop stock, 19 Dec: 1 low');
  expect(email.html).toContain('Returned before lot tracking (1)');
  expect(email.html).toContain('Body lotion · 250 ml</a>: returned before lot tracking · 3 on hand · write off or count into a lot');
  expect(email.html).not.toContain('Expired');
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
  expect([sent.emails.length, sent.line.length]).toEqual([2, 1]);

  vi.setSystemTime(Date.UTC(2026, 11, 18, 17, 0)); // 00:00 on 19 Dec in Bangkok
  await f.runMorning();
  expect((await f.digests()).map(row => row.day)).toEqual(['2026-12-18', '2026-12-19']);
  expect([sent.emails.length, sent.line.length]).toEqual([4, 2]);
});

it('claims the day once when two runs overlap', async () => {
  const f = await stockedBranch();
  await f.t.mutation(digest.start, {});
  await f.t.mutation(digest.start, {});
  await f.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await f.digests()).toHaveLength(1);
  expect(sent.emails).toHaveLength(2);
  expect(sent.line).toHaveLength(1);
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
    ['morning_digest_changed', { morningDigest: true }, { morningDigest: false }, 'owner@example.com'],
  ]);

  await f.runMorning();
  expect(await f.digests()).toEqual([]);
  expect(sent).toEqual({ emails: [], line: [] });

  // Switched back on the same day, the next run sends it.
  expect(await f.owner.mutation(api.commerce.stockDigest.setMorningDigest, { branchId, enabled: true, expectedRevision: 1 })).toBe(2);
  await f.runMorning();
  expect(await f.digests()).toHaveLength(1);
  expect(sent.emails).toHaveLength(2);
});

it('tells the owner how many people the email reaches, or that email is not set up', async () => {
  const f = await stockedBranch();
  expect(await f.owner.query(api.commerce.stockDigest.audience, { branchId: f.branchId })).toEqual({ emailConfigured: true, count: 2 });
  await expect(f.lead.query(api.commerce.stockDigest.audience, { branchId: f.branchId })).rejects.toThrow();
  vi.stubEnv('RESEND_API_KEY', '');
  expect(await f.owner.query(api.commerce.stockDigest.audience, { branchId: f.branchId })).toEqual({ emailConfigured: false, count: 0 });
});

it('shows the owner the message as the staff LINE gets it that morning, and nothing on a day without news', async () => {
  const f = await stockedBranch(), { branchId } = f;
  const shown = await f.owner.query(api.commerce.stockDigest.preview, { branchId });
  await expect(f.lead.query(api.commerce.stockDigest.preview, { branchId })).rejects.toThrow();
  await f.runMorning();
  expect(sent.line.map(message => message.text)).toEqual([shown]);

  const quiet = await fixture('quiet-shop');
  await quiet.item('Sun cream', 'SPF 50', { onHand: 9, reorderPoint: 5 });
  expect(await quiet.owner.query(api.commerce.stockDigest.preview, { branchId: quiet.branchId })).toBeNull();
});

it('gives each reader the purchasing link their roles allow, and the staff LINE the request link', async () => {
  const f = await fixture();
  await f.staff('requester@example.com', { lead: true, requester: true });
  await f.staff('buyer@example.com', { buyer: true });
  await f.staff('lead@example.com', { lead: true });
  const soap = await f.item('Soap', 'Bar', { onHand: 1, reorderPoint: 4 });
  const start = (tab: string) => `${SITE}/admin/stock/purchasing?tab=${tab}&new=1&variants=${soap}&branch=${f.branchId}`;
  await f.runMorning();
  // Without direct ordering at the branch, a buyer can't start either.
  expect((await f.digests())[0]!.recipients).toEqual([
    { email: 'buyer@example.com' }, { email: 'lead@example.com' }, { email: 'requester@example.com', act: 'request' },
  ]);
  expect(emailTo('requester@example.com').html).toContain(`<a href="${amp(start('requests'))}">Start a purchase request for this item →</a>`);
  expect(emailTo('buyer@example.com').html).not.toContain('Start a purchase');
  expect(emailTo('lead@example.com').html).not.toContain('Start a purchase');
  expect(sent.line[0]!.text).toContain(`Start a purchase request for this item: ${start('requests')}&openExternalBrowser=1`);

  // Where buyers may order directly, the buyer's email starts an order for the same items instead.
  vi.setSystemTime(MORNING + day);
  sent = { emails: [], line: [] };
  await f.t.run(ctx => ctx.db.insert('stockBranchPolicies', {
    branchId: f.branchId, directOrder: true, directReceipt: false, revision: 1, changedBy: 'owner', changedAt: Date.now(),
  }));
  await f.runMorning();
  expect((await f.digests())[1]!.recipients).toEqual([
    { email: 'buyer@example.com', act: 'order' }, { email: 'lead@example.com' }, { email: 'requester@example.com', act: 'request' },
  ]);
  expect(emailTo('buyer@example.com').html).toContain(`<a href="${amp(start('orders'))}">Start a purchase order for this item →</a>`);
  expect(emailTo('requester@example.com').html).toContain('Start a purchase request for this item →');
  expect(emailTo('lead@example.com').html).not.toContain('Start a purchase');
});

it('sends to the rest when Resend refuses one address, and logs which without the address', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const f = await stockedBranch();
  refused = new Set(['buyer@example.com']);
  await f.runMorning();
  expect((await f.digests()).map(row => [row.status, row.email])).toEqual([['done', 'sent']]);
  expect(sent.emails.map(email => email.to)).toEqual(['lead@example.com']);
  expect(error).toHaveBeenCalledWith('morning stock digest email: 1 of 2 messages were refused (batch positions 0)');
  expect(JSON.stringify(error.mock.calls)).not.toContain('buyer@example.com');

  // Every address refused: the email failed.
  vi.setSystemTime(MORNING + day);
  refused = new Set(['buyer@example.com', 'lead@example.com']);
  await f.runMorning();
  expect((await f.digests()).map(row => row.email)).toEqual(['sent', 'failed']);
  error.mockRestore();
});

/** A day already claimed for the branch, waiting for its send: one low item, one lead. */
const claimed = (f: Awaited<ReturnType<typeof stockedBranch>>) => f.t.run(ctx => ctx.db.insert('stockDigests', {
  branchId: f.branchId, day: '2026-12-18', createdAt: MORNING, status: 'queued', recipients: [{ email: 'lead@example.com' }],
  expired: { total: 0, capped: false, items: [] }, out: { total: 0, capped: false, items: [] }, expiring: { total: 0, capped: false, items: [] },
  untracked: { total: 0, capped: false, items: [] }, requestVariantIds: [],
  low: { total: 1, capped: false, items: [{ variantId: f.low, name: 'Sun cream · SPF 50', onHand: 2, reorderPoint: 5 }] },
}));
const scheduledSends = (f: Awaited<ReturnType<typeof stockedBranch>>) => f.t.run(async ctx =>
  (await ctx.db.system.query('_scheduled_functions').collect()).filter(job => job.name === 'commerce/stockDigest:send' && job.state.kind === 'pending'));

it('holds a claimed digest through maintenance and sends it on its own once maintenance ends', async () => {
  const f = await stockedBranch();
  const digestId = await claimed(f);
  vi.stubEnv('ARCH_RESET_PAUSED', '1');
  await f.t.action(digest.send, { digestId });
  expect((await f.digests()).map(row => row.status)).toEqual(['queued']);
  expect(sent).toEqual({ emails: [], line: [] });
  // It tries again later by itself.
  expect((await scheduledSends(f)).map(job => job.scheduledTime)).toEqual([MORNING + 15 * minute]);

  vi.stubEnv('ARCH_RESET_PAUSED', '');
  await f.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect((await f.digests()).map(row => [row.status, row.email, row.line])).toEqual([['done', 'sent', 'sent']]);
  expect(sent.emails.map(email => email.to)).toEqual(['lead@example.com']);
  expect(sent.line).toHaveLength(1);
});

it('never goes to someone whose own permission list has no till, when choosing the people and again when sending', async () => {
  const f = await stockedBranch();
  const visitTeam = { role: 'cashier' as const, customerAccess: ['care' as const] };
  await f.staff('nurse@example.com', { lead: true, buyer: true }, visitTeam);
  await f.staff('desk@example.com', { lead: true }, { role: 'cashier', customerAccess: ['book', 'money'] });
  expect(await f.owner.query(api.commerce.stockDigest.audience, { branchId: f.branchId })).toEqual({ emailConfigured: true, count: 3 });
  await f.runMorning();
  expect((await f.digests())[0]!.recipients.map(row => row.email)).toEqual(['buyer@example.com', 'desk@example.com', 'lead@example.com']);
  expect(sent.emails.map(email => email.to)).toEqual(['buyer@example.com', 'desk@example.com', 'lead@example.com']);

  // The next day's digest is chosen while they still have the till, and sent after they lost it.
  const later = await stockedBranch();
  const digestId = await claimed(later);
  sent.emails = [];
  await later.t.run(async ctx => {
    const lead = (await ctx.db.query('staffGrants').withIndex('by_email', q => q.eq('email', 'lead@example.com')).unique())!;
    await ctx.db.patch(lead._id, visitTeam);
  });
  await later.t.action(digest.send, { digestId });
  await later.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(sent.emails).toEqual([]);
  expect((await later.digests()).map(row => [row.status, row.line])).toEqual([['done', 'sent']]);
});

it('drops a claimed digest that maintenance held past its Bangkok day, unsent', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const f = await stockedBranch();
  const digestId = await claimed(f);
  vi.stubEnv('ARCH_RESET_PAUSED', '1');
  await f.t.action(digest.send, { digestId });
  // Maintenance runs until after midnight in Bangkok.
  vi.setSystemTime(Date.UTC(2026, 11, 18, 17, 30));
  vi.stubEnv('ARCH_RESET_PAUSED', '');
  await f.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect((await f.digests()).map(row => [row.status, row.email, row.line])).toEqual([['failed', undefined, undefined]]);
  expect(sent).toEqual({ emails: [], line: [] });
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('for 2026-12-18 was still unsent when the day ended'));
  warn.mockRestore();
});

it('claims nothing while maintenance is on, even for a run that started before it', async () => {
  const f = await stockedBranch();
  await f.t.mutation(digest.start, {});
  vi.stubEnv('ARCH_RESET_PAUSED', '1');
  await f.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await f.digests()).toEqual([]);
  expect(sent).toEqual({ emails: [], line: [] });
});

it('logs, without addresses, when more leads and buyers have email than one digest goes to', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const f = await fixture();
  await f.t.run(async ctx => {
    for (let index = 0; index < 52; index++) {
      const email = `lead${String(index).padStart(2, '0')}@example.com`;
      const staffGrantId = await ctx.db.insert('staffGrants', {
        email, role: 'manager', branchIds: [f.branchId], tokenIdentifier: email, createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com',
      });
      await ctx.db.insert('stockGrants', { branchId: f.branchId, staffGrantId, roles: { ...noRoles, lead: true }, revision: 1, changedBy: 'seed', changedAt: 1 });
    }
  });
  await f.item('Sun cream', 'SPF 50', { onHand: 2, reorderPoint: 5 });
  await f.runMorning();
  expect((await f.digests())[0]!.recipients).toHaveLength(50);
  expect(sent.emails).toHaveLength(50);
  expect(warn).toHaveBeenCalledWith(`Morning stock digest at branch ${f.branchId}: 2 stock leads and buyers left out, past the 50-address limit`);
  expect(JSON.stringify(warn.mock.calls)).not.toContain('@example.com');
  warn.mockRestore();
});

it('stops a digest whose branch was switched off while its pages ran', async () => {
  const f = await stockedBranch();
  await f.t.mutation(digest.start, {});
  await f.t.run(ctx => ctx.db.insert('stockBranchPolicies', {
    branchId: f.branchId, directOrder: false, directReceipt: false, morningDigest: false, revision: 1, changedBy: 'owner', changedAt: Date.now(),
  }));
  await f.t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await f.digests()).toEqual([]);
  expect(sent).toEqual({ emails: [], line: [] });
});

it('skips recipients without a usable email, and still tells the staff LINE when nobody is left', async () => {
  const f = await fixture();
  await f.staff('not-an-email', { lead: true });
  await f.staff('invited@example.com', { buyer: true }, { tokenIdentifier: undefined, inviteExpiresAt: MORNING + day });
  await f.staff('receiver@example.com', { receiver: true });
  await f.item('Sun cream', 'SPF 50', { sku: 'SUN-50', onHand: 2, reorderPoint: 5 });
  await f.runMorning();
  expect((await f.digests()).map(row => [row.recipients, row.status, row.email, row.line])).toEqual([[[], 'done', 'skipped', 'sent']]);
  expect([sent.emails.length, sent.line.length]).toEqual([0, 1]);

  // The next day a lead with a usable address gets it too; the one without is still left out.
  vi.setSystemTime(MORNING + day);
  await f.staff('lead@example.com', { lead: true });
  await f.runMorning();
  expect((await f.digests()).map(row => row.recipients)).toEqual([[], [{ email: 'lead@example.com' }]]);
  expect(sent.emails.map(email => email.to)).toEqual(['lead@example.com']);
});

it('finds every lead and buyer however many other stock roles the branch has', async () => {
  const f = await fixture();
  await f.t.run(async ctx => {
    for (let index = 0; index < 210; index++) {
      const staffGrantId = await ctx.db.insert('staffGrants', {
        email: `counter${index}@example.com`, role: 'manager', branchIds: [f.branchId], tokenIdentifier: `counter${index}`,
        createdAt: 1, updatedAt: 1, updatedByEmail: 'owner@example.com',
      });
      await ctx.db.insert('stockGrants', { branchId: f.branchId, staffGrantId, roles: { ...noRoles, receiver: true }, revision: 1, changedBy: 'seed', changedAt: 1 });
    }
  });
  await f.staff('late-lead@example.com', { lead: true });
  await f.staff('late-buyer@example.com', { buyer: true });
  await f.item('Sun cream', 'SPF 50', { onHand: 2, reorderPoint: 5 });
  await f.runMorning();
  expect((await f.digests()).map(row => row.recipients)).toEqual([[{ email: 'late-buyer@example.com' }, { email: 'late-lead@example.com' }]]);
});

it('skips the staff LINE when it is not set up or its quota is low, and email when Resend is not, without failing the other', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const f = await stockedBranch();
  vi.stubEnv('STAFF_LINE_USER_ID', '');
  await f.runMorning();
  expect((await f.digests()).map(row => [row.email, row.line])).toEqual([['sent', 'skipped']]);
  expect([sent.emails.length, sent.line.length]).toEqual([2, 0]);

  vi.setSystemTime(Date.UTC(2026, 11, 19, 1, 0));
  vi.stubEnv('STAFF_LINE_USER_ID', 'U-staff');
  vi.stubEnv('RESEND_API_KEY', '');
  await f.runMorning();
  expect((await f.digests()).map(row => [row.day, row.recipients.length, row.email, row.line]))
    .toEqual([['2026-12-18', 2, 'sent', 'skipped'], ['2026-12-19', 0, 'skipped', 'sent']]);
  expect([sent.emails.length, sent.line.length]).toEqual([2, 1]);

  // Under 10% of this month's LINE pushes left: guest replies keep them, the digest goes by email only.
  vi.setSystemTime(Date.UTC(2026, 11, 20, 1, 0));
  vi.stubEnv('RESEND_API_KEY', 're_test_only');
  lineQuota = { quota: { type: 'limited', value: 200 }, usage: 190 };
  await f.runMorning();
  expect((await f.digests()).find((row) => row.day === '2026-12-20')).toMatchObject({ email: 'sent', line: 'skipped' });
  expect([sent.emails.length, sent.line.length]).toEqual([4, 1]);
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('LINE push quota is low'));

  // Neither channel set up: the run reads nothing and claims nothing, so a later run that day can still send it.
  vi.setSystemTime(Date.UTC(2026, 11, 21, 1, 0));
  vi.stubEnv('STAFF_LINE_USER_ID', '');
  vi.stubEnv('RESEND_API_KEY', '');
  await f.t.mutation(digest.start, {});
  const jobs = await f.t.run(ctx => ctx.db.system.query('_scheduled_functions').collect());
  expect(jobs.filter(job => job.scheduledTime >= Date.now() && job.name === 'commerce/stockDigest:collect')).toEqual([]);
  expect((await f.digests()).map(row => row.day)).not.toContain('2026-12-21');
  warn.mockRestore();
});

it('records a failed send as done with each channel failed, and never retries it', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  const f = await stockedBranch();
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ message: 'down' }), { status: 500, headers: { 'Content-Type': 'application/json' } })));
  await f.runMorning();
  expect((await f.digests()).map(row => [row.status, row.email, row.line])).toEqual([['done', 'failed', 'failed']]);
  await f.runMorning();
  expect(await f.digests()).toHaveLength(1);
  error.mockRestore();
});

it('marks a digest failed when sending breaks before it finishes', async () => {
  const f = await stockedBranch();
  vi.stubEnv('SITE_URL', '');
  const warn = vi.spyOn(console, 'warn').mockImplementation((message: unknown) => {
    if (String(message).startsWith('SITE_URL not configured')) throw new Error('logging broke');
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await f.runMorning();
  expect((await f.digests()).map(row => [row.status, row.email, row.line])).toEqual([['failed', undefined, undefined]]);
  expect(sent).toEqual({ emails: [], line: [] });
  await f.runMorning();
  expect(await f.digests()).toHaveLength(1);
  warn.mockRestore();
  vi.restoreAllMocks();
});

it('reads a branch of many watched items in scheduled pages and lists the most urgent ten with the total', async () => {
  const f = await fixture();
  await team(f);
  await f.t.run(async ctx => {
    const categoryId = (await ctx.db.query('productCategories').first())!._id;
    for (let index = 0; index < 205; index++) {
      const product = { name: `Soap ${String(index).padStart(3, '0')}`, status: 'active' as const };
      const productId = await ctx.db.insert('products', {
        categoryId, ...product, vatProfile: 'standard', options: [], minPrice: 100, maxPrice: 100, variantCount: 1, sort: index, revision: 0,
      });
      const variantId = await ctx.db.insert('productVariants', {
        productId, optionValueIds: [], price: 100, status: 'active', revision: 0, label: 'Bar', ...stockSearchFields(product, { label: 'Bar' }),
      });
      // Soap 150 has least left for its reorder point.
      await ctx.db.insert('stockLevels', { branchId: f.branchId, variantId, productId, onHand: index === 150 ? 1 : 2, revision: 1 });
      await ctx.db.insert('stockReorderPoints', { branchId: f.branchId, variantId, quantity: 4, revision: 1, changedBy: 'seed', changedAt: 1 });
    }
  });
  await f.t.mutation(digest.start, {});
  await f.t.finishAllScheduledFunctions(vi.runAllTimers);
  const pages = await f.t.run(ctx => ctx.db.system.query('_scheduled_functions').collect());
  expect(pages.filter(job => job.name === 'commerce/stockDigest:collect')).toHaveLength(2);
  const [row] = await f.digests();
  expect(row!.low).toMatchObject({ total: 205, capped: false });
  expect(row!.low.items.map(line => line.name)).toEqual(['Soap 150 · Bar', ...Array.from({ length: 9 }, (_, index) => `Soap 00${index} · Bar`)]);
  // A request holds 50 lines: the most urgent 50.
  expect(row!.requestVariantIds).toHaveLength(50);
  const html = emailTo('lead@example.com').html;
  expect(html).toContain('Low: reorder soon (205)</a>');
  expect(html).toContain('And 195 more: open all 205 →</a>');
  expect(html).toContain('Start a purchase request for the 50 most urgent items →');
  const text = sent.line[0]!.text;
  expect(text.indexOf('And 195 more.')).toBeLessThan(text.indexOf('All at beach-shop:'));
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
    [f.branchId, TEAM], [other.hill, [{ email: 'hill@example.com' }]],
  ]));
  expect(rows).toHaveLength(2);
  expect([...new Set(sent.emails.map(email => email.subject))].sort()).toEqual([
    subjectOf('beach-shop', '1 expired · 2 out · 1 low · 1 expiring soon'),
    subjectOf('hill-shop', '1 low'),
  ]);
});
