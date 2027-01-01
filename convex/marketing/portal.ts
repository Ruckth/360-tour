import { paginationOptsValidator } from 'convex/server';
import { v } from 'convex/values';
import type { Doc, Id } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { partnerMutation, partnerQuery } from '../auth/model';
import { flags } from '../lib/env';
import { paidInYear } from '../shared/affiliateStatements';
import { addDays } from '../shared/dates';
import { lineNet } from '../shared/orderMath';
import {
  MARKETING_LOCALE, inPortalFilter, linkDestinationOf, maskGuestName, opaqueId, partnerTermsDigest, portalDestination,
  portalDestinationOf, portalFilter, portalLanguage, portalLanguageOf, portalLinkSlug, portalService, portalStage, portalStageOf,
  type PortalDestination, type PortalService,
} from '../shared/partnerPortal';
import { CATEGORIES, categoryValidator, rateFor, rateValidator, type ProgrammeSettings } from '../shared/referralProgram';
import { realPictures } from '../shared/pictures';
import { refuse } from '../shared/refuse';
import { resortMidnight, resortTodayIso } from '../shared/time';
import { recordChanges } from './catalogModel';
import { programmeAt } from './private/programme';

/**
 * What a signed-in partner reads in the portal. Every endpoint acts only on
 * `ctx.partner.affiliateId`; none takes a partner id. Guests are masked here, before anything leaves
 * Convex: a first letter (or first name), dates and the guest's spend only as `portal.*` allows, never an
 * email, phone, surname or booking code. Money is integer satang.
 */

/** A partner's newest referrals read for the summaries; more than this marks the totals partial. */
const PARTNER_READ = 1000;
const RECENT = 10;
const PAGE_MAX = 50;
/** Order lines read to name an order's main treatment. */
const LINE_READ = 30;
/** Links a partner can hold: four destinations in three languages, plus earlier or owner-made ones. */
const LINK_READ = 200;
const KIT_READ = 100;

const actorOf = (affiliateId: Id<'marketingAffiliates'>) => `partner:${affiliateId}`;

/** The settings partners see now (display-time). */
const displaySettings = async (ctx: QueryCtx) => programmeAt(ctx, Date.now());

async function partnerOf(ctx: QueryCtx, affiliateId: Id<'marketingAffiliates'>) {
  const partner = await ctx.db.get(affiliateId);
  if (!partner) refuse('refused', 'This partner sign-in is no longer active.');
  return partner;
}

/** The partner's own programme referrals, newest first (bounded). Credits from before the programme have no stage. */
async function partnerCredits(ctx: QueryCtx, affiliateId: Id<'marketingAffiliates'>, since?: number) {
  const rows = await ctx.db.query('affiliateCredits')
    .withIndex('by_affiliateId_and_createdAt', q => since === undefined ? q.eq('affiliateId', affiliateId) : q.eq('affiliateId', affiliateId).gte('createdAt', since))
    .order('desc')
    .take(PARTNER_READ + 1);
  return { credits: rows.slice(0, PARTNER_READ).filter(credit => ownCredit(credit, affiliateId)), partial: rows.length > PARTNER_READ };
}
const ownCredit = (credit: Doc<'affiliateCredits'>, affiliateId: Id<'marketingAffiliates'>) =>
  credit.stage !== undefined && credit.payee?.kind === 'partner' && credit.payee.affiliateId === affiliateId;

/** What a referral was for, without the guest. */
async function serviceOf(ctx: QueryCtx, credit: Doc<'affiliateCredits'>): Promise<PortalService> {
  if (credit.bookingId) {
    const booking = await ctx.db.get(credit.bookingId);
    const property = booking ? await ctx.db.get(booking.propertyId) : null;
    return booking && property ? { kind: 'stay', name: property.name, nights: booking.nights } : { kind: 'other' };
  }
  if (credit.orderId) {
    const orderId = credit.orderId;
    const lines = (await ctx.db.query('orderLines').withIndex('by_orderId', q => q.eq('orderId', orderId)).take(LINE_READ))
      .filter(line => line.kind !== 'booking');
    if (!lines.length) return { kind: 'other' };
    const services = lines.filter(line => line.serviceId !== undefined || line.durationMin !== undefined);
    const main = (services.length ? services : lines).reduce((best, line) => (lineNet(line) > lineNet(best) ? line : best));
    return { kind: 'service', name: main.name, minutes: main.durationMin ?? null, more: lines.length - 1 };
  }
  return { kind: 'other' };
}

/** The guest's name as the programme allows (masked first letter by default), or null. */
async function guestOf(ctx: QueryCtx, credit: Doc<'affiliateCredits'>, mode: ProgrammeSettings['portal']['guestName']) {
  let name: string | undefined;
  if (credit.bookingId) name = (await ctx.db.get(credit.bookingId))?.guestName;
  else if (credit.orderId) {
    const order = await ctx.db.get(credit.orderId);
    name = order?.customerSnapshot?.name ?? (order?.customerId ? (await ctx.db.get(order.customerId))?.name : undefined);
  }
  return name ? maskGuestName(name, mode) : null;
}

const resortDate = (at: number) => resortTodayIso(at);
/** Midnight on the first of `at`'s resort month. */
const resortMonthStart = (at: number) => resortMidnight(`${resortDate(at).slice(0, 7)}-01`);

const profileOf = (ctx: QueryCtx, affiliateId: Id<'marketingAffiliates'>) =>
  ctx.db.query('partnerPayoutProfiles').withIndex('by_affiliateId', q => q.eq('affiliateId', affiliateId)).unique();

/** The terms digest in force for this partner (shared/partnerPortal). */
const termsDigestOf = (settings: ProgrammeSettings, partner: Doc<'marketingAffiliates'>) =>
  partnerTermsDigest(settings, { affiliateId: partner._id, partnerType: partner.partnerType });

/**
 * Whether the partner has terms to (re-)accept: never accepted, or the terms they accepted differ from
 * those in force. Acceptances from before the digest compare by programme version.
 */
function termsChanged(profile: Doc<'partnerPayoutProfiles'> | null, digest: string, version: number) {
  if (profile?.termsVersion === undefined) return true;
  return profile.termsDigest !== undefined ? profile.termsDigest !== digest : profile.termsVersion !== version;
}

/** The partner's assigned coupon code, else their slug in capitals (“say this at the counter”). */
async function codeOf(ctx: QueryCtx, partner: Doc<'marketingAffiliates'>) {
  const coupons = await ctx.db.query('coupons').withIndex('by_affiliateId', q => q.eq('affiliateId', partner._id)).take(20);
  const own = coupons.find(coupon => coupon.status === 'active' && !coupon.system);
  return own?.code ?? partner.slug.toUpperCase();
}

const ratesOf = (settings: ProgrammeSettings, partner: Doc<'marketingAffiliates'>) => ({
  stays: rateFor(settings, { affiliateId: partner._id, partnerType: partner.partnerType }, 'stays'),
  spa: rateFor(settings, { affiliateId: partner._id, partnerType: partner.partnerType }, 'spa'),
  dining: rateFor(settings, { affiliateId: partner._id, partnerType: partner.partnerType }, 'dining'),
});
const rates = v.object({ stays: rateValidator, spa: rateValidator, dining: rateValidator });

const recentEvent = v.object({
  /** Opaque: not the referral's id, so an event can't be matched to a customer row. */
  id: v.string(), kind: v.union(v.literal('booked'), v.literal('approved'), v.literal('paid')),
  service: portalService, amount: v.number(),
  /** When it happened; null when the programme hides dates (`portal.showDates`). */
  at: v.union(v.number(), v.null()),
});

/** Open ledger lines of credits at these stages are payable; `void` ones only net out (or claw back) earlier money. */
const PAYABLE_STAGES: ReadonlySet<string> = new Set(['payable', 'paid', 'void']);

/** Home: QR and code, rates, money by stage and what happened since the partner's last visit. */
export const home = partnerQuery({
  args: {
    /**
     * This browser's last visit: only later events come back. With dates hidden it is taken from the start
     * of its resort month, so moving it can't find an event's day.
     */
    since: v.optional(v.number()),
  },
  returns: v.object({
    name: v.string(), code: v.string(), canonicalPath: v.union(v.string(), v.null()), linkActive: v.boolean(),
    rates, clickDays: v.number(), mediaKit: v.boolean(), programme: v.boolean(),
    /**
     * `payable`: open ledger lines of approved referrals. `checking`: open lines of referrals the resort
     * reopened (back in Review). `paidThisYear`: what the partner's paid statements transferred (net)
     * with a transfer date in this resort year.
     */
    stages: v.object({ onHold: v.number(), payable: v.number(), checking: v.number(), bookedAhead: v.number(), paidThisYear: v.number() }),
    recent: v.array(recentEvent),
    /** The terms in force differ from those the partner accepted. */
    newTerms: v.boolean(),
    partial: v.boolean(),
  }),
  handler: async (ctx, { since }) => {
    const { affiliateId } = ctx.partner;
    // eslint-disable-next-line convex-queries/no-clock -- money: this year's payouts, as of when the portal was opened
    const now = Date.now();
    const thisYear = resortTodayIso(now).slice(0, 4);
    const [partner, inForce, read, open, profile, statements] = await Promise.all([
      partnerOf(ctx, affiliateId),
      displaySettings(ctx),
      partnerCredits(ctx, affiliateId),
      ctx.db.query('referralLedger').withIndex('by_affiliateId_and_statementId', q => q.eq('affiliateId', affiliateId).eq('statementId', undefined)).take(PARTNER_READ + 1),
      profileOf(ctx, affiliateId),
      // A period is paid after it ends, so this year's transfers are on periods ending from last year on
      // (at most two years of two-week periods).
      ctx.db.query('affiliateStatements')
        .withIndex('by_affiliateId_and_periodTo', q => q.eq('affiliateId', affiliateId).gte('periodTo', `${Number(thisYear) - 1}-01-01`))
        .take(PARTNER_READ),
    ]);
    const { showDates } = inForce.settings.portal;
    const link = partner.canonicalLinkId ? await ctx.db.get(partner.canonicalLinkId) : null;
    const sum = (keep: (credit: Doc<'affiliateCredits'>) => boolean) =>
      read.credits.filter(keep).reduce((total, credit) => total + (credit.expected ?? 0), 0);

    // Open lines summed per referral (every kind: earn, reversal and negative milestone lines), then
    // counted by where that referral stands now.
    const perCredit = new Map<Id<'affiliateCredits'>, number>();
    for (const line of open.slice(0, PARTNER_READ))
      if (line.payeeKind === 'partner') perCredit.set(line.creditId, (perCredit.get(line.creditId) ?? 0) + line.amount);
    const known = new Map(read.credits.map(credit => [credit._id, credit]));
    let payable = 0;
    let checking = 0;
    for (const [creditId, amount] of perCredit) {
      const stage = (known.get(creditId) ?? await ctx.db.get(creditId))?.stage;
      if (stage === 'review') checking += amount;
      else if (stage && PAYABLE_STAGES.has(stage)) payable += amount;
      // on_hold after a re-approval: counted in On hold at its estimate until it is released again.
    }

    const from = since === undefined ? null : showDates ? since : resortMonthStart(since);
    const events = read.credits.flatMap(credit => {
      const kind = credit.stage === 'paid' ? 'paid' as const : credit.stage === 'payable' ? 'approved' as const
        : credit.stage === 'tracked' || credit.stage === 'review' || credit.stage === 'on_hold' ? 'booked' as const : null;
      if (!kind) return [];
      const at = kind === 'paid' ? credit.updatedAt : kind === 'approved' ? credit.releaseAt ?? credit.updatedAt : credit.createdAt;
      return from === null || at > from ? [{ credit, kind, at }] : [];
    }).sort((a, b) => b.at - a.at).slice(0, RECENT);
    return {
      name: partner.name,
      code: await codeOf(ctx, partner),
      canonicalPath: link ? `/${link.slug}` : null,
      linkActive: link?.status === 'active',
      rates: ratesOf(inForce.settings, partner),
      clickDays: inForce.settings.attribution.clickDays,
      mediaKit: inForce.settings.portal.mediaKit,
      programme: flags.affiliateProgramme(),
      stages: {
        onHold: sum(credit => credit.stage === 'on_hold'),
        payable,
        checking,
        bookedAhead: sum(credit => credit.stage === 'tracked'),
        paidThisYear: statements
          .filter(statement => paidInYear(statement, thisYear))
          .reduce((total, statement) => total + statement.net, 0),
      },
      recent: await Promise.all(events.map(async ({ credit, kind, at }) => ({
        id: opaqueId(`event:${kind}`, credit._id), kind, service: await serviceOf(ctx, credit), amount: credit.expected ?? 0,
        at: showDates ? at : null,
      }))),
      newTerms: termsChanged(profile, termsDigestOf(inForce.settings, partner), inForce.version),
      partial: read.partial || open.length > PARTNER_READ,
    };
  },
});

/**
 * Daily commission by category for the chart: `2 × days` resort days ending today (oldest first, zero
 * filled), so the chart can compare with the period before. Each referral counts on the day it was booked,
 * at its current estimate; reversed ones count nothing. Also the period's totals by category, bookings
 * and all-time link opens. With dates hidden (`portal.showDates` off) there are no days: `points` is
 * empty and only the period's totals come back.
 */
export const series = partnerQuery({
  args: { days: v.union(v.literal(7), v.literal(30), v.literal(60)) },
  returns: v.object({
    categories: v.array(categoryValidator),
    points: v.array(v.object({ date: v.string(), parts: v.array(v.number()) })),
    /** The period's commission per category, in the order of `categories`. */
    totals: v.array(v.number()),
    dated: v.boolean(),
    bookings: v.number(), earned: v.number(), clicks: v.number(), partial: v.boolean(),
  }),
  handler: async (ctx, { days }) => {
    const { affiliateId } = ctx.partner;
    // eslint-disable-next-line convex-queries/no-clock -- report for the days up to when it was opened
    const today = resortTodayIso();
    const first = addDays(today, 1 - days * 2);
    const periodStart = addDays(today, 1 - days);
    const [partner, inForce, read, links] = await Promise.all([
      partnerOf(ctx, affiliateId),
      displaySettings(ctx),
      partnerCredits(ctx, affiliateId, resortMidnight(first)),
      ctx.db.query('marketingLinks').withIndex('by_affiliateId', q => q.eq('affiliateId', affiliateId)).take(LINK_READ),
    ]);
    const own = ratesOf(inForce.settings, partner);
    const byDay = new Map<string, Record<string, number>>();
    const period: Record<string, number> = {};
    let bookings = 0;
    let earned = 0;
    const seen = new Set<string>(CATEGORIES.filter(category => own[category].kind !== 'off'));
    for (const credit of read.credits) {
      if (credit.stage === 'void') continue;
      const date = resortDate(credit.createdAt);
      const day = byDay.get(date) ?? {};
      for (const part of credit.parts ?? []) {
        if (!part.amount) continue;
        day[part.category] = (day[part.category] ?? 0) + part.amount;
        if (date >= periodStart) period[part.category] = (period[part.category] ?? 0) + part.amount;
        seen.add(part.category);
      }
      byDay.set(date, day);
      if (date >= periodStart) {
        bookings += 1;
        earned += credit.expected ?? 0;
      }
    }
    const categories = CATEGORIES.filter(category => seen.has(category));
    const dated = inForce.settings.portal.showDates;
    const points = dated ? Array.from({ length: days * 2 }, (_, index) => {
      const date = addDays(first, index);
      const day = byDay.get(date) ?? {};
      return { date, parts: categories.map(category => day[category] ?? 0) };
    }) : [];
    return {
      categories, points, totals: categories.map(category => period[category] ?? 0), dated, bookings, earned,
      clicks: links.filter(link => link.slug.startsWith('r/')).reduce((total, link) => total + link.opens, 0),
      partial: read.partial,
    };
  },
});

const customerRow = v.object({
  id: v.string(), service: portalService, stage: portalStage,
  guest: v.union(v.string(), v.null()),
  /** The day it was booked, only when the programme shows dates. */
  date: v.union(v.string(), v.null()),
  /** When an on-hold commission is released, only when the programme shows dates. */
  holdUntil: v.union(v.string(), v.null()),
  /** What the guest paid (net), only when the programme shows amounts. */
  guestAmount: v.union(v.number(), v.null()),
  commission: v.number(),
});

/** The partner's customers, newest first, masked by the programme's portal settings. */
export const customers = partnerQuery({
  args: { filter: portalFilter, paginationOpts: paginationOptsValidator },
  returns: v.object({
    page: v.array(customerRow), isDone: v.boolean(), continueCursor: v.string(),
    splitCursor: v.optional(v.union(v.string(), v.null())),
    pageStatus: v.optional(v.union(v.literal('SplitRecommended'), v.literal('SplitRequired'), v.null())),
  }),
  handler: async (ctx, { filter, paginationOpts }) => {
    const { affiliateId } = ctx.partner;
    const { settings } = await displaySettings(ctx);
    const { guestName, showDates, showAmounts } = settings.portal;
    const result = await ctx.db.query('affiliateCredits')
      .withIndex('by_affiliateId_and_createdAt', q => q.eq('affiliateId', affiliateId))
      .order('desc')
      .paginate({ ...paginationOpts, numItems: Math.min(Math.max(1, paginationOpts.numItems), PAGE_MAX) });
    const rows = result.page.filter(credit => ownCredit(credit, affiliateId) && inPortalFilter(credit.stage!, filter));
    return {
      ...result,
      page: await Promise.all(rows.map(async credit => ({
        id: opaqueId('customer', credit._id),
        service: await serviceOf(ctx, credit),
        stage: portalStageOf(credit.stage!),
        guest: await guestOf(ctx, credit, guestName),
        date: showDates ? resortDate(credit.createdAt) : null,
        holdUntil: showDates && credit.stage === 'on_hold' && credit.releaseAt ? resortDate(credit.releaseAt) : null,
        guestAmount: showAmounts ? credit.eligibleNet : null,
        commission: credit.stage === 'void' ? 0 : credit.expected ?? 0,
      }))),
    };
  },
});

const linkRow = v.object({
  destination: portalDestination, language: v.union(portalLanguage, v.null()), path: v.string(),
  opens: v.number(), active: v.boolean(),
});

/** The partner's links the builder can show, and the destinations and languages the resort allows. */
export const links = partnerQuery({
  args: {},
  returns: v.object({
    code: v.string(), clickDays: v.number(), order: v.array(v.union(v.literal('code'), v.literal('partner'), v.literal('invite'))),
    destinations: v.array(portalDestination), languages: v.array(portalLanguage), rates, links: v.array(linkRow),
  }),
  handler: async (ctx) => {
    const { affiliateId } = ctx.partner;
    const [partner, { settings }, rows] = await Promise.all([
      partnerOf(ctx, affiliateId),
      displaySettings(ctx),
      ctx.db.query('marketingLinks').withIndex('by_affiliateId', q => q.eq('affiliateId', affiliateId)).take(LINK_READ),
    ]);
    return {
      code: await codeOf(ctx, partner),
      clickDays: settings.attribution.clickDays,
      order: settings.attribution.order,
      destinations: allowedDestinations(settings),
      languages: settings.portal.languages,
      rates: ratesOf(settings, partner),
      links: rows.flatMap(link => {
        const view = linkView(link);
        return view && link.status !== 'archived' && link.status !== 'draft' ? [view] : [];
      }),
    };
  },
});

/** The resort's destinations, then Home, which every partner may link to. */
const allowedDestinations = (settings: ProgrammeSettings): PortalDestination[] => [...settings.portal.destinations, 'home'];

function linkView(link: Doc<'marketingLinks'>) {
  const destination = portalDestinationOf(link.destination);
  const language = portalLanguageOf(link.locale);
  if (!link.slug.startsWith('r/') || !destination || (link.locale !== undefined && !language)) return null;
  return { destination, language, path: `/${link.slug}`, opens: link.opens, active: link.status === 'active' };
}

/**
 * The partner's link for a destination and page language: found, or made once (idempotent). Only what
 * the resort allows. A link paused with the partner opens again while the partner is active.
 */
export const ensureLink = partnerMutation({
  args: { destination: portalDestination, language: v.optional(portalLanguage) },
  returns: linkRow,
  handler: async (ctx, { destination, language }) => {
    const { affiliateId } = ctx.partner;
    const [partner, { settings }] = await Promise.all([partnerOf(ctx, affiliateId), displaySettings(ctx)]);
    if (!allowedDestinations(settings).includes(destination)) refuse('refused', 'The resort doesn’t offer links to this page.');
    if (language && !settings.portal.languages.includes(language)) refuse('refused', 'The resort doesn’t offer links in this language.');
    if (partner.status === 'archived') refuse('refused', 'This partner sign-in is no longer active.');
    const wanted = language ?? null;
    const rows = await ctx.db.query('marketingLinks').withIndex('by_affiliateId', q => q.eq('affiliateId', affiliateId)).take(LINK_READ);
    const found = rows.filter(link => (link.status !== 'archived' && link.status !== 'draft') || link._id === partner.canonicalLinkId)
      .map(link => ({ link, view: linkView(link) }))
      .find(({ view }) => view?.destination === destination && view.language === wanted);
    const now = Date.now();
    const status = partner.status === 'active' ? 'active' as const : 'paused' as const;
    if (found) {
      const { link } = found;
      if (link.status === 'paused' && status === 'active') {
        await ctx.db.patch(link._id, { status, updatedAt: now, updatedByEmail: actorOf(affiliateId) });
        await recordChanges(ctx, 'marketingLink', link._id, actorOf(affiliateId), { status: link.status }, { status }, 'status_changed');
        return { ...found.view!, active: true };
      }
      return found.view!;
    }
    if (rows.length >= LINK_READ) refuse('refused', 'Too many links for this partner. Ask the resort to archive old ones.');
    let slug: string | null = null;
    for (let attempt = 1; attempt <= 9 && !slug; attempt++) {
      const candidate = portalLinkSlug(partner.slug, destination, wanted, attempt);
      const taken = await ctx.db.query('marketingLinks').withIndex('by_slug', q => q.eq('slug', candidate)).unique();
      if (!taken) slug = candidate;
    }
    if (!slug) refuse('refused', 'Couldn’t make this link. Ask the resort for help.');
    const fields = {
      affiliateId, slug, name: `${partner.name} · ${destination}${wanted ? ` · ${wanted}` : ''}`,
      campaignId: partner.campaignId, destination: linkDestinationOf(destination),
      ...(wanted ? { locale: MARKETING_LOCALE[wanted] } : {}),
      entry: 'link' as const, status, opens: 0, createdAt: now, updatedAt: now, updatedByEmail: actorOf(affiliateId),
    };
    const id = await ctx.db.insert('marketingLinks', fields);
    await recordChanges(ctx, 'marketingLink', id, actorOf(affiliateId), null, {
      slug, name: fields.name, campaignId: fields.campaignId, destination: fields.destination, locale: fields.locale, affiliateId,
    });
    return { destination, language: wanted, path: `/${slug}`, opens: 0, active: status === 'active' };
  },
});

const kitItem = v.object({
  id: v.id('partnerKitItems'), url: v.string(), alt: v.string(),
  caption: v.object({ en: v.optional(v.string()), th: v.optional(v.string()), zh: v.optional(v.string()) }),
});

/**
 * The media kit, only while the resort shares it (`portal.mediaKit`), and only photos still published:
 * a villa taken offline, or a photo removed from its villa, drops out of the kit.
 */
export const mediaKit = partnerQuery({
  args: {},
  returns: v.object({ enabled: v.boolean(), items: v.array(kitItem) }),
  handler: async (ctx) => {
    const { settings } = await displaySettings(ctx);
    if (!settings.portal.mediaKit) return { enabled: false, items: [] };
    const items = await ctx.db.query('partnerKitItems').withIndex('by_order').take(KIT_READ);
    const propertyIds = [...new Set(items.flatMap(item => (item.propertyId ? [item.propertyId] : [])))];
    const properties = new Map((await Promise.all(propertyIds.map(id => ctx.db.get(id)))).flatMap(row => (row ? [[row._id, row] as const] : [])));
    const published = items.filter(item => {
      const property = item.propertyId ? properties.get(item.propertyId) : undefined;
      return property?.status === 'active' && realPictures(property.images).includes(item.url);
    });
    return { enabled: true, items: published.map(item => ({ id: item._id, url: item.url, alt: item.alt, caption: item.caption })) };
  },
});

/** The partner terms in force now, the version the partner accepted, and whether they changed since. */
export const terms = partnerQuery({
  args: {},
  returns: v.object({
    version: v.number(),
    /** The programme switch: while off, no commission is paid, so the terms don't list rates. */
    programme: v.boolean(),
    /** Never accepted, or the terms-relevant settings changed since (shared/partnerPortal `partnerTermsDigest`). */
    changed: v.boolean(),
    rates, clickDays: v.number(), holdDays: v.number(),
    schedule: v.union(v.literal('monthly'), v.literal('biweekly')), payday: v.number(), minPayout: v.number(),
    minBooking: v.number(), basis: v.union(v.literal('net'), v.literal('gross')), methods: v.array(v.union(v.literal('promptpay'), v.literal('bank'), v.literal('wise'))),
    /** How customers show in the portal (the Customers footer). */
    guestName: v.union(v.literal('masked'), v.literal('first')),
    accepted: v.object({ version: v.union(v.number(), v.null()), at: v.union(v.number(), v.null()) }),
  }),
  handler: async (ctx) => {
    const { affiliateId } = ctx.partner;
    const [partner, inForce, profile] = await Promise.all([partnerOf(ctx, affiliateId), displaySettings(ctx), profileOf(ctx, affiliateId)]);
    const { settings } = inForce;
    return {
      version: inForce.version,
      programme: flags.affiliateProgramme(),
      changed: termsChanged(profile, termsDigestOf(settings, partner), inForce.version),
      rates: ratesOf(settings, partner),
      clickDays: settings.attribution.clickDays,
      holdDays: settings.payouts.holdDays,
      schedule: settings.payouts.schedule,
      payday: settings.payouts.payday,
      minPayout: settings.payouts.minPayout,
      minBooking: settings.partners.minBooking,
      basis: settings.partners.basis,
      methods: settings.payouts.methods,
      guestName: settings.portal.guestName,
      accepted: { version: profile?.termsVersion ?? null, at: profile?.termsAcceptedAt ?? null },
    };
  },
});
