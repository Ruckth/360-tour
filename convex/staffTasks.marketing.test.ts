// @vitest-environment edge-runtime
import { convexTest } from 'convex-test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { requireStaff, type StaffActor } from './auth/model';
import { readOnlyCtx, type TaskReadCtx } from './concierge/staffTasks/task';
import { changeCoupon } from './concierge/staffTasks/tasks/changeCoupon';
import { createCoupon } from './concierge/staffTasks/tasks/createCoupon';
import { makeTrackingLink } from './concierge/staffTasks/tasks/makeTrackingLink';
import { findCampaignsTool, findCouponsTool, findLinksTool, findVillasTool } from './concierge/staffTasks/tasks/marketingParts';
import { recordAdSpend } from './concierge/staffTasks/tasks/recordAdSpend';
import { createHarness } from './testing/harness';
import { asTestOwner } from './testing/staff.test-support';
import { UNDO_TO_DRAFT_MS } from './marketing/undoToDraft';
import type { StaffReadTool } from './concierge/staffTasks/task';

/*
 * The four Ask AI marketing tasks end to end through the card endpoints (prepare, Confirm, Undo, redo), and their
 * Marketing rights through the previews: the same right as each job's screen.
 */

const OWNER = { email: 'owner@example.com', emailVerified: true, tokenIdentifier: 'issuer|owner' };
// 2026-12-20 10:00 in Bangkok.
const NOW = Date.parse('2026-12-20T03:00:00Z');
const MINUTE = 60_000;

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); });

const refusal = (code: string) => expect.objectContaining({ data: expect.objectContaining({ code }) });
const text = (value: string) => ({ type: 'text', text: value });
const choice = (value: string) => ({ type: 'choice', choice: value });
const last = <R>(rows: readonly R[]) => rows[rows.length - 1];
/** A read tool's lookup (every one here has one). */
const lookup = (tool: StaffReadTool) => {
  if (!tool.read) throw new Error(`${tool.name} has no lookup`);
  return tool.read.bind(tool);
};

async function setup() {
  const t = createHarness(convexTest);
  const owner = await asTestOwner(t, OWNER);
  const villa = (slug: string, name: string, status: 'active' | 'draft') => t.run(ctx => ctx.db.insert('properties', {
    slug, name, tagline: '', description: '', pricePerNight: 450000, currency: 'THB',
    maxGuests: 2, bedrooms: 1, bathrooms: 1, area: 40, images: [], amenities: [], tourRoomIds: [], directDiscountPercent: 0, status,
  }));
  await villa('mossbell', 'Mossbell Pool Villa', 'active');
  await villa('teak-house', 'Teak House', 'draft');
  const campaignId = await owner.mutation(api.marketing.commands.saveCampaign.saveCampaign, { name: 'Songkran 2027', source: 'instagram', medium: 'social' });
  // Live, as a campaign being promoted is; the cards say a campaign's status only when it isn't.
  await owner.mutation(api.marketing.commands.setCampaignStatus.setCampaignStatus, { campaignId, status: 'active' });
  const prepare = (kind: string, args: Record<string, unknown>) =>
    owner.mutation(api.concierge.staffTasks.changes.prepare, { request: { kind, args } as never });
  const confirm = (changeId: Id<'staffTaskChanges'>) => owner.mutation(api.concierge.staffTasks.changes.confirm, { changeId });
  const undo = (changeId: Id<'staffTaskChanges'>) => owner.mutation(api.concierge.staffTasks.changes.prepareUndo, { changeId });
  /** Prepare and Confirm in one go; returns the change and its result. */
  const run = async (kind: string, args: Record<string, unknown>) => {
    const { changeId, card } = await prepare(kind, args);
    return { changeId, card, done: await confirm(changeId) };
  };
  const ownerActor = await owner.run(ctx => requireStaff(ctx, 'manageTeam'));
  /** A non-owner staff member holding a Marketing grant of `role`: what each task checks on top of Ask AI's own gate. */
  const staffWith = async (role: 'manager' | 'marketer' | 'finance' | 'viewer') => {
    const tokenIdentifier = `issuer|${role}`;
    await t.run(ctx => ctx.db.insert('marketingGrants', { email: `${role}@example.com`, tokenIdentifier, role, createdAt: 1, updatedAt: 1, updatedByEmail: OWNER.email }));
    return { ...ownerActor, email: `${role}@example.com`, tokenIdentifier, role: 'manager', expiresAt: NOW + 86_400_000 } as StaffActor;
  };
  const read = <R>(fn: (ctx: TaskReadCtx) => Promise<R>) => t.run(ctx => fn(readOnlyCtx(ctx)));
  const history = (entityType: string, entityId: string) => t.run(ctx => ctx.db.query('recordChanges')
    .withIndex('by_entityType_and_entityId_and_recordedAt', q => q.eq('entityType', entityType).eq('entityId', entityId)).collect());
  return { t, owner, campaignId, prepare, confirm, undo, run, ownerActor, staffWith, read, history };
}

type Setup = Awaited<ReturnType<typeof setup>>;

const couponArgs = (campaignId: Id<'marketingCampaigns'>) => ({
  code: 'songkran15', discount: 15, unit: 'percent', applies_to: 'stays', last_booking_day: '2027-04-15', campaign_id: campaignId,
});

async function liveCoupon(s: Setup, extra: Record<string, unknown> = {}) {
  const { done } = await s.run('create_coupon', { ...couponArgs(s.campaignId), ...extra });
  expect(done).toMatchObject({ status: 'confirmed' });
  const coupon = await s.t.run(ctx => ctx.db.query('coupons').withIndex('by_code', q => q.eq('code', String(extra.code ?? 'songkran15').toUpperCase())).unique());
  return coupon!;
}

describe('Ask AI marketing: create_coupon', () => {
  it('shows the coupon it would make, creates it live with Ask AI history, and Undo archives it while unused', async () => {
    const s = await setup();
    const { changeId, card } = await s.prepare('create_coupon', couponArgs(s.campaignId));
    expect(card.rows).toEqual([
      { label: 'couponCode', value: text('SONGKRAN15') },
      { label: 'discount', value: { type: 'percent', basisPoints: 1500 } },
      { label: 'appliesTo', value: choice('stays') },
      { label: 'couponEnds', value: { type: 'date', date: '2027-04-15' } },
      { label: 'campaign', value: text('Songkran 2027') },
      { label: 'couponStatus', value: choice('active') },
    ]);
    // The dry run wrote nothing.
    expect(await s.t.run(ctx => ctx.db.query('coupons').withIndex('by_code', q => q.eq('code', 'SONGKRAN15')).unique())).toBeNull();
    expect(await s.confirm(changeId)).toEqual({ status: 'confirmed', result: { rows: [{ label: 'couponCode', value: text('SONGKRAN15') }, { label: 'couponStatus', value: choice('active') }] } });
    const coupon = (await s.t.run(ctx => ctx.db.query('coupons').withIndex('by_code', q => q.eq('code', 'SONGKRAN15')).unique()))!;
    expect(coupon).toMatchObject({ status: 'active', campaignId: s.campaignId, used: 0 });
    const rules = await s.t.run(ctx => ctx.db.query('couponVersions').withIndex('by_coupon_and_version', q => q.eq('couponId', coupon._id).eq('version', coupon.currentVersion)).unique());
    expect(rules).toMatchObject({ benefit: { kind: 'percent', percent: 1500 }, scope: 'accommodation', bookTo: '2027-04-15' });
    const entries = await s.history('coupon', coupon._id);
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) expect(entry).toMatchObject({ actor: OWNER.email, origin: { via: 'askAi', changeId } });

    const back = await s.undo(changeId);
    expect(back.card.rows).toEqual([{ label: 'couponCode', value: text('SONGKRAN15') }, { label: 'couponStatus', before: choice('active'), value: choice('archived') }]);
    expect(back.card.undo).toEqual({ type: 'irreversible' });
    expect(await s.confirm(back.changeId)).toMatchObject({ status: 'confirmed' });
    expect((await s.t.run(ctx => ctx.db.get(coupon._id)))?.status).toBe('archived');
    // An archived coupon can't come back, so that Undo offers no Redo: its payload is closed from the moment it ran.
    const undone = (await s.owner.query(api.concierge.staffTasks.changes.get, { changeId: back.changeId }))!;
    expect(undone.undo?.until).toBe(undone.resolvedAt);
    await expect(s.undo(back.changeId)).rejects.toEqual(refusal('irreversible'));
  });

  it('pauses a new coupon guests already used instead of archiving it, says why, and a redo resumes it', async () => {
    const s = await setup();
    const { changeId } = await s.run('create_coupon', couponArgs(s.campaignId));
    const coupon = (await s.t.run(ctx => ctx.db.query('coupons').withIndex('by_code', q => q.eq('code', 'SONGKRAN15')).unique()))!;
    await s.t.run(ctx => ctx.db.patch(coupon._id, { used: 2 }));
    const back = await s.undo(changeId);
    expect(back.card.rows).toEqual([
      { label: 'couponCode', value: text('SONGKRAN15') },
      { label: 'couponStatus', before: choice('active'), value: choice('paused') },
      { label: 'couponUsed', value: { type: 'count', count: 2 } },
    ]);
    // Paused, so this Undo can be redone.
    expect(back.card.undo).toEqual({ type: 'undoable' });
    await s.confirm(back.changeId);
    expect((await s.t.run(ctx => ctx.db.get(coupon._id)))?.status).toBe('paused');
    const redo = await s.undo(back.changeId);
    expect(redo.card.rows[1]).toEqual({ label: 'couponStatus', before: choice('paused'), value: choice('active') });
    await s.confirm(redo.changeId);
    expect((await s.t.run(ctx => ctx.db.get(coupon._id)))?.status).toBe('active');
  });

  it('reads a percent over 100 as baht, and refuses what the coupon builder refuses', async () => {
    const s = await setup();
    const baht = await s.prepare('create_coupon', { code: 'SPA500', discount: 500, unit: 'percent', applies_to: 'spa' });
    expect(baht.card.rows.slice(1, 5)).toEqual([
      { label: 'discount', value: { type: 'money', satang: 50000 } },
      { label: 'appliesTo', value: choice('spa') },
      { label: 'couponEnds', value: choice('noEnd') },
      { label: 'campaign', value: choice('none') },
    ]);
    await s.run('create_coupon', couponArgs(s.campaignId));
    await expect(s.prepare('create_coupon', couponArgs(s.campaignId))).rejects.toEqual(refusal('coupon_code_taken'));
    await expect(s.prepare('create_coupon', { ...couponArgs(s.campaignId), code: 'no' })).rejects.toEqual(refusal('invalid_coupon_code'));
    await expect(s.prepare('create_coupon', { ...couponArgs(s.campaignId), code: 'NEW1', discount: 0 })).rejects.toEqual(refusal('invalid_coupon_benefit'));
    await expect(s.prepare('create_coupon', { ...couponArgs(s.campaignId), code: 'NEW1', last_booking_day: '2026-12-19' })).rejects.toEqual(refusal('coupon_end_past'));
  });

  it('saves a draft for a marketer (no publish right) and refuses a viewer', async () => {
    const s = await setup();
    const marketer = await s.staffWith('marketer');
    const preview = await s.read(ctx => createCoupon.preview(ctx, marketer, couponArgs(s.campaignId) as never));
    expect(last(preview.rows)).toEqual({ label: 'couponStatus', value: choice('draft') });
    expect(preview.expect).toEqual({ code: 'SONGKRAN15', publish: false });
    const manager = await s.staffWith('manager');
    expect((await s.read(ctx => createCoupon.preview(ctx, manager, couponArgs(s.campaignId) as never))).expect).toEqual({ code: 'SONGKRAN15', publish: true });
    const viewer = await s.staffWith('viewer');
    await expect(s.read(ctx => createCoupon.preview(ctx, viewer, couponArgs(s.campaignId) as never))).rejects.toEqual(refusal('not_authorized'));
  });
});

describe('Ask AI marketing: change_coupon', () => {
  it('pauses and resumes with the Undo putting the status back', async () => {
    const s = await setup();
    const coupon = await liveCoupon(s);
    const { changeId, card } = await s.prepare('change_coupon', { coupon_id: coupon._id, action: 'pause' });
    expect(card.rows).toEqual([{ label: 'couponCode', value: text('SONGKRAN15') }, { label: 'couponStatus', before: choice('active'), value: choice('paused') }]);
    await s.confirm(changeId);
    expect((await s.t.run(ctx => ctx.db.get(coupon._id)))?.status).toBe('paused');
    await expect(s.prepare('change_coupon', { coupon_id: coupon._id, action: 'pause' })).rejects.toEqual(refusal('coupon_not_live'));
    const back = await s.undo(changeId);
    expect(back.card.rows[1]).toEqual({ label: 'couponStatus', before: choice('paused'), value: choice('active') });
    await s.confirm(back.changeId);
    expect((await s.t.run(ctx => ctx.db.get(coupon._id)))?.status).toBe('active');
    await expect(s.prepare('change_coupon', { coupon_id: coupon._id, action: 'resume' })).rejects.toEqual(refusal('coupon_not_paused'));
  });

  it('extends the last booking day, and Undo restores it only while nobody changed the coupon since', async () => {
    const s = await setup();
    const coupon = await liveCoupon(s);
    const { changeId, card } = await s.prepare('change_coupon', { coupon_id: coupon._id, action: 'extend', extend_days: 30 });
    expect(card.rows[1]).toEqual({ label: 'couponEnds', before: { type: 'date', date: '2027-04-15' }, value: { type: 'date', date: '2027-05-15' } });
    await s.confirm(changeId);
    const back = await s.undo(changeId);
    expect(back.card.rows[1]).toEqual({ label: 'couponEnds', before: { type: 'date', date: '2027-05-15' }, value: { type: 'date', date: '2027-04-15' } });
    // Someone ends it today on the Coupons list before the Undo is confirmed: the Undo goes stale.
    await s.owner.mutation(api.marketing.commands.changeCouponEnd.changeCouponEnd, { couponId: coupon._id, change: { kind: 'end_today' } });
    expect(await s.confirm(back.changeId)).toMatchObject({ status: 'stale' });
  });

  it('ends a coupon today, undoes that, and refuses an extend once its stay dates ended (coupon_stay_ended)', async () => {
    const s = await setup();
    const coupon = await liveCoupon(s);
    const { changeId, card } = await s.run('change_coupon', { coupon_id: coupon._id, action: 'end_today' });
    expect(card.rows[1]).toEqual({ label: 'couponEnds', before: { type: 'date', date: '2027-04-15' }, value: { type: 'date', date: '2026-12-20' } });
    const back = await s.undo(changeId);
    expect(back.card.rows[1]).toEqual({ label: 'couponEnds', before: { type: 'date', date: '2026-12-20' }, value: { type: 'date', date: '2027-04-15' } });
    await s.confirm(back.changeId);
    const stayed = await s.owner.mutation(api.marketing.commands.saveCoupon.saveCoupon, {
      code: 'LOYKRATHONG', benefit: { kind: 'percent', percent: 1000 }, scope: 'accommodation', bookTo: '2026-11-30', stayTo: '2026-12-01',
    });
    await expect(s.prepare('change_coupon', { coupon_id: stayed.couponId, action: 'extend', extend_days: 7 })).rejects.toEqual(refusal('coupon_stay_ended'));
  });

  it('needs the publish right to pause and the draft right to extend', async () => {
    const s = await setup();
    const coupon = await liveCoupon(s);
    const marketer = await s.staffWith('marketer');
    await expect(s.read(ctx => changeCoupon.preview(ctx, marketer, { coupon_id: coupon._id, action: 'pause' }))).rejects.toEqual(refusal('not_authorized'));
    const finance = await s.staffWith('finance');
    await expect(s.read(ctx => changeCoupon.preview(ctx, finance, { coupon_id: coupon._id, action: 'extend', extend_days: 7 }))).rejects.toEqual(refusal('not_authorized'));
    const manager = await s.staffWith('manager');
    await expect(s.read(ctx => changeCoupon.preview(ctx, manager, { coupon_id: coupon._id, action: 'pause' }))).resolves.toMatchObject({ rows: expect.any(Array) });
  });
});

describe('Ask AI marketing: record_ad_spend', () => {
  it('records spend for a chip range, Undo deletes the entry, and a redo records it again as a new entry', async () => {
    const s = await setup();
    const { changeId, card, done } = await s.run('record_ad_spend', { campaign_id: s.campaignId, amount_baht: 4250.5, range: 'last7', note: ' Meta ads ' });
    expect(card.rows).toEqual([
      { label: 'campaign', value: text('Songkran 2027') },
      { label: 'adSpend', value: { type: 'money', satang: 425050 } },
      { label: 'spendFrom', value: { type: 'date', date: '2026-12-13' } },
      { label: 'spendTo', value: { type: 'date', date: '2026-12-19' } },
      { label: 'spendNote', value: text('Meta ads') },
    ]);
    expect(done).toMatchObject({ status: 'confirmed' });
    const [entry] = await s.t.run(ctx => ctx.db.query('marketingSpend').collect());
    expect(entry).toMatchObject({ campaignId: s.campaignId, amount: 425050, from: '2026-12-13', to: '2026-12-19', note: 'Meta ads', createdByEmail: OWNER.email });
    expect(await s.history('marketingSpend', entry._id)).toEqual([expect.objectContaining({ kind: 'created', origin: { via: 'askAi', changeId } })]);

    const back = await s.undo(changeId);
    expect(last(back.card.rows)).toEqual({ label: 'spendEntry', before: choice('recorded'), value: choice('deleted') });
    await s.confirm(back.changeId);
    expect((await s.t.run(ctx => ctx.db.get(entry._id)))?.deletedAt).toBe(NOW);
    const redo = await s.undo(back.changeId);
    expect(last(redo.card.rows)).toEqual({ label: 'spendEntry', before: choice('deleted'), value: choice('recorded') });
    await s.confirm(redo.changeId);
    const rows = await s.t.run(ctx => ctx.db.query('marketingSpend').collect());
    expect(rows.filter(row => row.deletedAt === undefined)).toEqual([expect.objectContaining({ amount: 425050, from: '2026-12-13', to: '2026-12-19', note: 'Meta ads' })]);
  });

  it('takes custom dates, refuses what the spend dialog refuses, and needs the spend right', async () => {
    const s = await setup();
    const custom = await s.prepare('record_ad_spend', { campaign_id: s.campaignId, amount_baht: 1200, range: 'custom', from: '2026-12-01', to: '2026-12-07' });
    expect(custom.card.rows.slice(2)).toEqual([{ label: 'spendFrom', value: { type: 'date', date: '2026-12-01' } }, { label: 'spendTo', value: { type: 'date', date: '2026-12-07' } }]);
    await expect(s.prepare('record_ad_spend', { campaign_id: s.campaignId, amount_baht: 1200, range: 'custom', from: '2026-12-07', to: '2026-12-01' })).rejects.toEqual(refusal('invalid_spend'));
    await expect(s.prepare('record_ad_spend', { campaign_id: s.campaignId, amount_baht: 0, range: 'yesterday' })).rejects.toEqual(refusal('invalid_spend'));
    await expect(s.prepare('record_ad_spend', { campaign_id: s.campaignId, amount_baht: 1200, range: 'custom' })).rejects.toEqual(refusal('invalid_args'));
    const marketer = await s.staffWith('marketer');
    await expect(s.read(ctx => recordAdSpend.preview(ctx, marketer, { campaign_id: s.campaignId, amount_baht: 1200, range: 'yesterday' }))).rejects.toEqual(refusal('not_authorized'));
    const finance = await s.staffWith('finance');
    await expect(s.read(ctx => recordAdSpend.preview(ctx, finance, { campaign_id: s.campaignId, amount_baht: 1200, range: 'yesterday' }))).resolves.toMatchObject({ rows: expect.any(Array) });
  });

  it('refuses an Undo once the entry changed on the report', async () => {
    const s = await setup();
    const { changeId } = await s.run('record_ad_spend', { campaign_id: s.campaignId, amount_baht: 900, range: 'yesterday' });
    const [entry] = await s.t.run(ctx => ctx.db.query('marketingSpend').collect());
    vi.setSystemTime(NOW + MINUTE);
    await s.owner.mutation(api.marketing.report.saveSpend, { id: entry._id, campaignId: s.campaignId, amount: 95000, from: entry.from, to: entry.to });
    await expect(s.undo(changeId)).rejects.toEqual(refusal('changed_since'));
  });
});

describe('Ask AI marketing: make_tracking_link', () => {
  const linkArgs = (campaignId: Id<'marketingCampaigns'>) => ({ name: 'Instagram bio · Songkran', campaign_id: campaignId, opens: 'booking' });

  it('makes the link live with a short link from its name, and Undo takes it back to draft within 10 minutes', async () => {
    const s = await setup();
    const { changeId, card, done } = await s.run('make_tracking_link', linkArgs(s.campaignId));
    expect(card.rows).toEqual([
      { label: 'linkName', value: text('Instagram bio · Songkran') },
      { label: 'shortLink', value: text('/instagram-bio-songkran') },
      { label: 'campaign', value: text('Songkran 2027') },
      { label: 'linkOpens', value: choice('bookingPage') },
      { label: 'linkCoupon', value: choice('none') },
      { label: 'linkStatus', value: choice('active') },
    ]);
    expect(done).toEqual({ status: 'confirmed', result: { rows: [{ label: 'shortLink', value: text('/instagram-bio-songkran') }, { label: 'linkStatus', value: choice('active') }] } });
    expect(await s.t.query(api.marketing.public.resolveLink, { slug: 'instagram-bio-songkran' })).toMatchObject({ status: 'active' });
    // The card's own Undo window is the Links screen's: ten minutes from the link's creation.
    expect(await s.owner.query(api.concierge.staffTasks.changes.get, { changeId })).toMatchObject({ undo: { until: NOW + UNDO_TO_DRAFT_MS } });
    // A second link from the same name gets the next number.
    const second = await s.prepare('make_tracking_link', linkArgs(s.campaignId));
    expect(second.card.rows[1]).toEqual({ label: 'shortLink', value: text('/instagram-bio-songkran-2') });

    vi.setSystemTime(NOW + 5 * MINUTE);
    const back = await s.undo(changeId);
    expect(back.card.rows).toEqual([
      { label: 'linkName', value: text('Instagram bio · Songkran') },
      { label: 'shortLink', value: text('/instagram-bio-songkran') },
      { label: 'linkStatus', before: choice('active'), value: choice('draft') },
    ]);
    await s.confirm(back.changeId);
    const link = (await s.t.run(ctx => ctx.db.query('marketingLinks').withIndex('by_slug', q => q.eq('slug', 'instagram-bio-songkran')).unique()))!;
    expect(link.status).toBe('draft');
    // The redo publishes it again.
    const redo = await s.undo(back.changeId);
    await s.confirm(redo.changeId);
    expect((await s.t.run(ctx => ctx.db.get(link._id)))?.status).toBe('active');
  });

  it('keeps the link live once someone opened it or the 10 minutes passed', async () => {
    const s = await setup();
    const opened = await s.run('make_tracking_link', linkArgs(s.campaignId));
    const link = (await s.t.run(ctx => ctx.db.query('marketingLinks').withIndex('by_slug', q => q.eq('slug', 'instagram-bio-songkran')).unique()))!;
    await s.t.run(ctx => ctx.db.patch(link._id, { opens: 1 }));
    await expect(s.undo(opened.changeId)).rejects.toEqual(refusal('link_opened'));
    const late = await s.run('make_tracking_link', { ...linkArgs(s.campaignId), name: 'LINE OA · Songkran' });
    vi.setSystemTime(NOW + UNDO_TO_DRAFT_MS + 1);
    await expect(s.undo(late.changeId)).rejects.toEqual(refusal('window_closed'));
  });

  it('opens a villa or the spa menu with a coupon, and saves a draft for a hidden villa or without the publish right', async () => {
    const s = await setup();
    const coupon = await liveCoupon(s);
    const spa = await s.prepare('make_tracking_link', { name: 'Spa Songkran', campaign_id: s.campaignId, opens: 'spa', coupon_id: coupon._id });
    expect(spa.card.rows.slice(3)).toEqual([{ label: 'linkOpens', value: choice('spaMenu') }, { label: 'linkCoupon', value: text('SONGKRAN15') }, { label: 'linkStatus', value: choice('active') }]);
    const hidden = await s.prepare('make_tracking_link', { name: 'Teak House launch', campaign_id: s.campaignId, opens: 'villa', villa_slug: 'teak-house' });
    expect(hidden.card.rows.slice(3)).toEqual([
      { label: 'linkOpens', value: choice('villaPage') },
      { label: 'villaPage', value: text('Teak House') },
      { label: 'linkCoupon', value: choice('none') },
      { label: 'linkStatus', value: choice('draft') },
      { label: 'whyDraft', value: choice('villaHidden') },
    ]);
    await s.confirm(hidden.changeId);
    const draft = (await s.t.run(ctx => ctx.db.query('marketingLinks').withIndex('by_slug', q => q.eq('slug', 'teak-house-launch')).unique()))!;
    expect(draft).toMatchObject({ status: 'draft', destination: { kind: 'villa', propertySlug: 'teak-house' } });
    // Undo of a draft link archives it.
    const back = await s.undo(hidden.changeId);
    expect(last(back.card.rows)).toEqual({ label: 'linkStatus', before: choice('draft'), value: choice('archived') });
    await expect(s.prepare('make_tracking_link', { name: 'Nowhere', campaign_id: s.campaignId, opens: 'villa', villa_slug: 'nowhere' })).rejects.toEqual(refusal('property_not_found'));

    const marketer = await s.staffWith('marketer');
    const preview = await s.read(ctx => makeTrackingLink.preview(ctx, marketer, { name: 'Mossbell story', campaign_id: s.campaignId, opens: 'villa', villa_slug: 'mossbell' }));
    expect(preview.rows.slice(-2)).toEqual([{ label: 'linkStatus', value: choice('draft') }, { label: 'whyDraft', value: choice('noPublishRight') }]);
    const finance = await s.staffWith('finance');
    await expect(s.read(ctx => makeTrackingLink.preview(ctx, finance, linkArgs(s.campaignId) as never))).rejects.toEqual(refusal('not_authorized'));
  });

  it('archives a draft link on Undo with no Redo after it, and refuses to move an archived link', async () => {
    const s = await setup();
    const hidden = await s.run('make_tracking_link', { name: 'Teak House launch', campaign_id: s.campaignId, opens: 'villa', villa_slug: 'teak-house' });
    const back = await s.undo(hidden.changeId);
    expect(back.card.undo).toEqual({ type: 'irreversible' });
    expect(await s.confirm(back.changeId)).toMatchObject({ status: 'confirmed', result: { rows: [expect.anything(), { label: 'linkStatus', value: choice('archived') }] } });
    // Archived is final: the Undo's own payload is closed from the moment it ran, so there is no Redo to offer.
    const undone = (await s.owner.query(api.concierge.staffTasks.changes.get, { changeId: back.changeId }))!;
    expect(undone.undo?.until).toBe(undone.resolvedAt);
    await expect(s.undo(back.changeId)).rejects.toEqual(refusal('irreversible'));
    // Were that payload used anyway, the archived link refuses by name, not as a link that stays live.
    const payload = (await s.t.run(ctx => ctx.db.get(back.changeId)))!.undo!;
    const reverse = makeTrackingLink.reverse!;
    await expect(s.read(ctx => reverse.preview(ctx, s.ownerActor, payload))).rejects.toEqual(refusal('link_archived'));
  });

  it('gives a Thai name a fallback short link that stays the same between preview and Confirm', async () => {
    const s = await setup();
    const args = { name: 'สงกรานต์ ไอจี', campaign_id: s.campaignId, opens: 'booking' };
    const first = await s.prepare('make_tracking_link', args);
    const again = await s.prepare('make_tracking_link', args);
    const slug = (first.card.rows[1].value as { text: string }).text;
    expect(slug).toMatch(/^\/[a-z0-9-]+$/);
    expect(again.card.rows[1]).toEqual(first.card.rows[1]);
    // The second dry run replaced the first card; Confirm makes the link the card showed.
    expect(await s.confirm(again.changeId)).toMatchObject({ status: 'confirmed', result: { rows: [{ label: 'shortLink', value: text(slug) }, expect.anything()] } });
  });
});

describe('Ask AI marketing: read tools', () => {
  it('finds coupons by code start, campaigns by name, villas and links, bounded and read-only', async () => {
    const s = await setup();
    await liveCoupon(s);
    await liveCoupon(s, { code: 'SONGKRANSPA', applies_to: 'spa' });
    const coupons = await s.read(ctx => lookup(findCouponsTool)(ctx, s.ownerActor, { query: 'songk' })) as { coupons: { code: string; discount: string; last_booking_day: string | null; campaign: string | null }[]; more: boolean };
    expect(coupons.more).toBe(false);
    expect(coupons.coupons.map(row => row.code)).toEqual(['SONGKRAN15', 'SONGKRANSPA']);
    expect(coupons.coupons[0]).toMatchObject({ discount: '15%', last_booking_day: '2027-04-15', campaign: 'Songkran 2027' });
    const campaigns = await s.read(ctx => lookup(findCampaignsTool)(ctx, s.ownerActor, { query: 'songkran' })) as { campaigns: { campaign_id: string; name: string }[] };
    expect(campaigns.campaigns).toEqual([expect.objectContaining({ campaign_id: s.campaignId, name: 'Songkran 2027' })]);
    const villas = await s.read(ctx => lookup(findVillasTool)(ctx, s.ownerActor, {})) as { villas: { villa_slug: string; public: boolean }[] };
    expect(villas.villas).toEqual(expect.arrayContaining([{ villa_slug: 'mossbell', name: 'Mossbell Pool Villa', public: true }, { villa_slug: 'teak-house', name: 'Teak House', public: false }]));
    const songkran = (await s.t.run(ctx => ctx.db.query('coupons').withIndex('by_code', q => q.eq('code', 'SONGKRAN15')).unique()))!;
    await s.run('make_tracking_link', { name: 'Instagram bio · Songkran', campaign_id: s.campaignId, opens: 'villa', villa_slug: 'mossbell', coupon_id: songkran._id });
    const links = await s.read(ctx => lookup(findLinksTool)(ctx, s.ownerActor, { query: '/instagram' }));
    expect(links).toEqual({ more: false, links: [{ short_link: '/instagram-bio-songkran', name: 'Instagram bio · Songkran', status: 'active', campaign: 'Songkran 2027', opens: 'villa mossbell', coupon: 'SONGKRAN15', times_opened: 0 }] });
    // Reading needs the Marketing view right, as the Marketing screens do.
    const viewer = await s.staffWith('viewer');
    await expect(s.read(ctx => lookup(findCouponsTool)(ctx, viewer, {}))).resolves.toMatchObject({ coupons: expect.any(Array) });
    const noGrant = { ...s.ownerActor, role: 'manager', tokenIdentifier: 'issuer|nobody' } as StaffActor;
    await expect(s.read(ctx => lookup(findCampaignsTool)(ctx, noGrant, {}))).rejects.toEqual(refusal('not_authorized'));
  });
});

describe('Ask AI marketing: campaigns', () => {
  const requests = [
    ['create_coupon', (id: Id<'marketingCampaigns'>) => couponArgs(id)],
    ['record_ad_spend', (id: Id<'marketingCampaigns'>) => ({ campaign_id: id, amount_baht: 900, range: 'yesterday' })],
    ['make_tracking_link', (id: Id<'marketingCampaigns'>) => ({ name: 'Loy Krathong FB', campaign_id: id, opens: 'booking' })],
  ] as const;

  it('says a campaign\'s status when it is not live', async () => {
    const s = await setup();
    const draftId = await s.owner.mutation(api.marketing.commands.saveCampaign.saveCampaign, { name: 'Loy Krathong 2027', source: 'facebook', medium: 'paid' });
    for (const [kind, args] of requests) {
      const { card } = await s.prepare(kind, args(draftId));
      const at = card.rows.findIndex(row => row.label === 'campaign');
      expect(card.rows.slice(at, at + 2), kind).toEqual([{ label: 'campaign', value: text('Loy Krathong 2027') }, { label: 'campaignStatus', value: choice('draft') }]);
    }
    // A live campaign needs no word about it.
    const { card } = await s.prepare('record_ad_spend', requests[1][1](s.campaignId));
    expect(card.rows.map(row => row.label)).not.toContain('campaignStatus');
  });

  it('refuses an archived campaign at preview, and at Confirm when it was archived after the card', async () => {
    const s = await setup();
    const status = (campaignId: Id<'marketingCampaigns'>, to: 'active' | 'ended' | 'archived') =>
      s.owner.mutation(api.marketing.commands.setCampaignStatus.setCampaignStatus, { campaignId, status: to });
    const loyId = await s.owner.mutation(api.marketing.commands.saveCampaign.saveCampaign, { name: 'Loy Krathong 2026', source: 'facebook', medium: 'paid' });
    await status(loyId, 'active');
    await status(loyId, 'ended');
    for (const [kind, args] of requests) {
      // Ended is still open (the card says so); archived between the card and Confirm, it goes stale and nothing is written.
      const { changeId, card } = await s.prepare(kind, args(loyId));
      expect(card.rows, kind).toContainEqual({ label: 'campaignStatus', value: choice('ended') });
      await status(loyId, 'archived');
      expect(await s.confirm(changeId), kind).toEqual({ status: 'stale', refusal: 'campaign_archived' });
      await expect(s.prepare(kind, args(loyId)), kind).rejects.toEqual(refusal('campaign_archived'));
      await status(loyId, 'ended');
    }
    expect(await s.t.run(ctx => ctx.db.query('coupons').collect())).toEqual([]);
    expect(await s.t.run(ctx => ctx.db.query('marketingSpend').collect())).toEqual([]);
    expect(await s.t.run(ctx => ctx.db.query('marketingLinks').collect())).toEqual([]);
    // find_campaigns never lists an archived campaign, as the pickers don't.
    await status(loyId, 'archived');
    const found = await s.read(ctx => lookup(findCampaignsTool)(ctx, s.ownerActor, {})) as { campaigns: { name: string }[] };
    expect(found.campaigns.map(row => row.name)).toEqual(['Songkran 2027']);
  });

  it('refuses a redo that would record spend again on a campaign archived since', async () => {
    const s = await setup();
    const { changeId } = await s.run('record_ad_spend', requests[1][1](s.campaignId));
    const back = await s.undo(changeId);
    await s.confirm(back.changeId);
    for (const to of ['ended', 'archived'] as const) await s.owner.mutation(api.marketing.commands.setCampaignStatus.setCampaignStatus, { campaignId: s.campaignId, status: to });
    await expect(s.undo(back.changeId)).rejects.toEqual(refusal('campaign_archived'));
  });
});

describe('Ask AI marketing: find_links reads staff links only', () => {
  const link = (campaignId: Id<'marketingCampaigns'>, slug: string, affiliateId?: Id<'marketingAffiliates'>) => ({
    ...(affiliateId ? { affiliateId } : {}), slug, name: slug, campaignId, destination: { kind: 'booking' as const }, entry: 'link' as const,
    status: 'active' as const, opens: 0, createdAt: NOW, updatedAt: NOW, updatedByEmail: OWNER.email,
  });

  it('finds a staff link behind 250 newer partner links, and an old one by its exact short link', async () => {
    const s = await setup();
    await s.run('make_tracking_link', { name: 'Instagram bio · Songkran', campaign_id: s.campaignId, opens: 'booking' });
    await s.t.run(async ctx => {
      const affiliateId = await ctx.db.insert('marketingAffiliates', { name: 'Koh Samui Tours', slug: 'koh-samui-tours', campaignId: s.campaignId, status: 'active', createdAt: NOW, updatedAt: NOW, updatedByEmail: OWNER.email });
      for (let n = 0; n < 250; n += 1) await ctx.db.insert('marketingLinks', link(s.campaignId, `partner-${n}`, affiliateId));
    });
    type Found = { more: boolean; links: { short_link: string }[] };
    const find = (query?: string) => s.read(ctx => lookup(findLinksTool)(ctx, s.ownerActor, query === undefined ? {} : { query })) as Promise<Found>;
    expect((await find()).links.map(row => row.short_link)).toEqual(['/instagram-bio-songkran']);
    expect((await find('instagram')).links.map(row => row.short_link)).toEqual(['/instagram-bio-songkran']);
    // A partner's short link is never listed, even asked for exactly.
    expect((await find('/partner-7')).links).toEqual([]);

    // 200 newer staff links push it out of the newest few hundred; its exact short link still finds it.
    await s.t.run(async ctx => { for (let n = 0; n < 200; n += 1) await ctx.db.insert('marketingLinks', link(s.campaignId, `line-oa-${n}`)); });
    expect((await find('instagram')).links).toEqual([]);
    const exact = await find('/instagram-bio-songkran');
    expect(exact.links.map(row => row.short_link)).toEqual(['/instagram-bio-songkran']);
  });
});
