import { ConvexError } from 'convex/values';
import type { Doc, Id, TableNames } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { MAX_REPORT_DAYS, monthEnd, reportDayCount, reportRangeBounds, type HeldPart, type ReportBasis, type ReportData, type ReportMoneyEvent, type ReportSale, type StoredSale } from '../shared/marketingReport';
import { includedVat } from '../shared/orderMath';
import { resortTodayIso } from '../shared/time';
import { ReadBudget, ReadBudgetExceeded } from '../lib/readBudget';
import { ATTRIBUTION_MODEL, touchFromLink } from '../shared/marketingAttribution';
import { filled, readState } from './private/reportHealth';
import { addTenderDay, projectVoucherMovement, type projectOrderSale, type TenderDay, type VoucherDay } from '../shared/tenderProjection';

export const reportSpend = (row: Doc<'marketingSpend'>) => ({ id: row._id, campaignId: row.campaignId, amount: row.amount, from: row.from, to: row.to, ...(row.note !== undefined ? { note: row.note } : {}) });

type ProjectedSale = ReportSale & Partial<ReturnType<typeof projectOrderSale>> & { refundedVatBase?: number; refundedVat?: number };
type GoodwillCommitment = {
	day: string;
	target: 'voucher' | 'grant';
	reasonCode?: string;
	units: number;
	faceValue: number;
};
type ProjectedReport = Omit<ReportData, 'health'> & {
	sales: ProjectedSale[];
	tenderByDay: TenderDay[];
	voucherByDay: VoucherDay[];
	goodwillByDay: GoodwillCommitment[];
};

export type ReportScope = 'full' | 'sales';

/**
 * Reads in this order so a busy range still answers: names, spend and sessions first, then vouchers and
 * goodwill, then the sales in one range of their stored rows (`reportSales`, made by
 * marketing/private/saleRows, where the rules of a sale are). An archived link, coupon or campaign that a
 * sale points at comes from a small reserve budget, so they still have names when the main budget ran out.
 * It never reads a bill, stay or visit (`addHeldMoney` adds what Finance needs beside it). Until every one of them has its rows it answers no sales at all;
 * `reportHealth` says that, and which sales are still to be made again. Callers show it beside the figures.
 * Pass `scope: 'sales'` for callers that only aggregate sales (skipping names, spend, sessions,
 * vouchers, goodwill, conversions and the reserve pass).
 * Budgets are injectable for convex-test; every database read passes through one.
 */
export async function readMarketingReport(
	ctx: QueryCtx,
	args: { from: string; to: string; basis: ReportBasis },
	budget = new ReadBudget(),
	reserve = new ReadBudget(2_000, 200, 2 * 1024 * 1024),
	scope: ReportScope = 'full'
): Promise<ProjectedReport> {
	const full = scope === 'full';
	const days = reportDayCount(args.from, args.to);
	if (days === null || days > MAX_REPORT_DAYS) throw new ConvexError('Choose a valid range of at most 92 Bangkok days.');
	const { from, to, basis } = args;
	const { start, end } = reportRangeBounds(from, to);
	const convertedSessions: NonNullable<ReportData['convertedSessions']> = [];
	const data: ProjectedReport = { asOf: Date.now(), ...args, timeZone: 'Asia/Bangkok', currency: 'THB', model: ATTRIBUTION_MODEL, sales: [], events: [], sessions: [], convertedSessions, campaigns: [], links: [], coupons: [], properties: [], spend: [], excluded: { nonThb: 0 }, truncated: false, tenderByDay: [], voucherByDay: [], goodwillByDay: [] };
	const tenderDays = new Map<string, TenderDay>();
	const inRange = (day: string) => day >= from && day <= to;
	let active = budget;
	const cache = new Map<string, unknown>();
	async function get<T extends TableNames>(id: Id<T>): Promise<Doc<T> | null> {
		if (cache.has(id)) return cache.get(id) as Doc<T> | null;
		if (!active.range()) throw new ReadBudgetExceeded();
		const row = await ctx.db.get(id);
		if (row && !active.document(row)) throw new ReadBudgetExceeded();
		cache.set(id, row);
		return row;
	}
	async function* scan<T>(range: AsyncIterable<T>): AsyncGenerator<T> {
		if (!active.range()) throw new ReadBudgetExceeded();
		for await (const row of range) {
			if (!active.document(row)) throw new ReadBudgetExceeded();
			yield row;
		}
	}
	// Leave headroom under Convex's maximum array size, even for small rollup documents.
	function append<T>(target: T[], ...items: T[]) {
		if (target.length + items.length > 8000) throw new ReadBudgetExceeded();
		target.push(...items);
	}

	// ------------------------------------------------------------ names, spend, sessions
	const seenLinks = new Set<Id<'marketingLinks'>>();
	const linkCoupons = new Set<Id<'coupons'>>();
	const addLink = (row: Doc<'marketingLinks'>) => {
		if (seenLinks.has(row._id)) return;
		seenLinks.add(row._id);
		cache.set(row._id, row);
		if (row.couponId) linkCoupons.add(row.couponId);
		append(data.links, { id: row._id, slug: row.slug, name: row.name, campaignId: row.campaignId, entry: row.entry, status: row.status });
	};
	const seenCoupons = new Set<Id<'coupons'>>();
	const addCoupon = (row: Doc<'coupons'>) => {
		if (seenCoupons.has(row._id)) return;
		seenCoupons.add(row._id);
		cache.set(row._id, row);
		// Friend offers stay counted; their row reads as the offer, never the system code.
		append(data.coupons, { id: row._id, code: row.system ? `Friend offer · ${row.inviteCategory ?? 'invite'}` : row.code, campaignId: row.campaignId, status: row.status });
	};
	const seenCampaigns = new Set<Id<'marketingCampaigns'>>();
	const addCampaign = (row: Doc<'marketingCampaigns'>) => {
		if (seenCampaigns.has(row._id)) return;
		seenCampaigns.add(row._id);
		cache.set(row._id, row);
		append(data.campaigns, { id: row._id, name: row.name, source: row.source, medium: row.medium, status: row.status, budget: row.budget });
	};
	async function readNames() {
		for (const status of ['draft', 'active', 'paused', 'ended'] as const) for await (const row of scan(ctx.db.query('marketingCampaigns').withIndex('by_status', q => q.eq('status', status)))) addCampaign(row);
		for (const status of ['draft', 'active', 'paused'] as const) for await (const row of scan(ctx.db.query('marketingLinks').withIndex('by_status', q => q.eq('status', status)))) addLink(row);
		for (const status of ['draft', 'active', 'paused'] as const) for await (const row of scan(ctx.db.query('coupons').withIndex('by_status', q => q.eq('status', status)))) addCoupon(row);
		for await (const row of scan(ctx.db.query('properties'))) append(data.properties, { id: row._id, name: row.name });
		for await (const row of scan(ctx.db.query('marketingSpend').withIndex('by_to', q => q.gte('to', from)))) if (row.deletedAt === undefined && row.from <= to) append(data.spend, reportSpend(row));
		const sessionDays = ctx.db.query('marketingSessionDays')
			.withIndex('by_day_and_linkId_and_campaignId', q => q.gte('day', from).lte('day', to));
		for await (const { day, linkId, campaignId, count } of scan(sessionDays)) {
			append(data.sessions, { day, linkId, campaignId, count });
		}
	}

	async function readVoucherAndGoodwill() {
		const vouchers = new Map<string, VoucherDay>();
		for await (const entry of scan(ctx.db.query('voucherEntries').withIndex('by_createdAt', q => q.gte('createdAt', start).lt('createdAt', end)))) {
			const voucher = entry.kind === 'issue' ? await get(entry.voucherId) : null;
			const movement = projectVoucherMovement(entry, voucher?.source.kind);
			if (!movement || !inRange(movement.day)) continue;
			const key = `${movement.day}:${movement.kind}`;
			const prior = vouchers.get(key);
			if (prior) {
				prior.paid += movement.paid;
				prior.goodwill += movement.goodwill;
			} else {
				append(data.voucherByDay, movement);
				vouchers.set(key, movement);
			}
		}
		const goodwill = new Map<string, GoodwillCommitment>();
		for await (const row of scan(ctx.db.query('commerceAdjustments').withIndex('by_businessDate_and_kind', q => q.gte('businessDate', from).lte('businessDate', to)))) {
			// Bringing back an expired voucher gives its lost value as goodwill, in its `extend`.
			if (row.kind !== 'addGoodwill' && row.kind !== 'removeGoodwill' && !(row.kind === 'extend' && row.goodwillFaceValueDelta)) continue;
			if (row.targetType !== 'grant' && row.targetType !== 'voucher') continue;
			const day = row.businessDate;
			const key = JSON.stringify([day, row.targetType, row.reasonCode]);
			const commitment = goodwill.get(key);
			if (commitment) {
				commitment.units += row.quantityDelta;
				commitment.faceValue += row.goodwillFaceValueDelta;
			} else {
				const item = { day, target: row.targetType, reasonCode: row.reasonCode, units: row.quantityDelta, faceValue: row.goodwillFaceValueDelta };
				append(data.goodwillByDay, item);
				goodwill.set(key, item);
			}
		}
	}

	// ------------------------------------------------------------ sales
	/** What the reader looks up or works out for these dates; the rest is as the row keeps it. */
	async function saleOf({ sourceId, createdDay }: Doc<'reportSales'>, { coupon, viaLinkId, returnedVat, ...sale }: StoredSale): Promise<ProjectedSale> {
		const link = viaLinkId ? await get(viaLinkId) : null;
		const campaign = link ? await get(link.campaignId) : null;
		const couponCampaign = coupon ? (await get(coupon.couponId))?.campaignId : undefined;
		const vatBase = (days: { amount: number }[]) => days.reduce((sum, item) => sum + item.amount, 0);
		// A package session given back takes its own VAT with it; the rest is a part of the receipt's.
		const days = returnedVat?.days ?? [], receipt = days.filter(item => item.vat === undefined);
		const back = days.filter(item => basis === 'cohort' || inRange(item.day)), ofReceipt = vatBase(back.filter(item => item.vat === undefined));
		const refundedVatBase = vatBase(back);
		const left = (returnedVat?.base ?? 0) - vatBase(receipt.filter(item => basis === 'cash' && item.day < from));
		return {
			...sale, id: sourceId, createdDay,
			...(link && campaign ? { bucket: 'tracked', evidence: 'scanned', last: touchFromLink(link, campaign) } : {}),
			...(coupon ? { coupon: { ...coupon, ...(couponCampaign ? { campaignId: couponCampaign } : {}) } } : {}),
			...(refundedVatBase > 0 ? { refundedVatBase, refundedVat: includedVat(left) - includedVat(left - ofReceipt) + back.reduce((sum, item) => sum + (item.vat ?? 0), 0) } : {}),
		};
	}
	async function readSales() {
		// One range, whatever the sales are. A sale has a row for each day it counts on.
		const sales = new Map<string, Doc<'reportSales'>[]>();
		const add = async (found: Doc<'reportSales'>[]) => {
			const { sale: stored, createdDay, sourceId } = found[0]!;
			if (basis === 'cohort' && !inRange(createdDay)) return;
			if (!stored) {
				// By money received, the day it was made alone is not enough.
				if (basis === 'cohort' || found.some(row => row.moves.length || row.day !== createdDay)) data.excluded.nonThb++;
				return;
			}
			const sale = await saleOf(found[0]!, stored), moves = found.flatMap(row => row.moves.map(move => ({ ...move, day: row.day })));
			// A bill is paid at once, whatever it was paid with.
			const events: ReportMoneyEvent[] = moves.filter(move => sale.kind !== 'order' || move.kind === 'refund').map(({ kind, day, amount }) => ({ saleId: sourceId, kind, day, amount }));
			if (sale.kind === 'order' && sale.collected && inRange(createdDay)) events.unshift({ saleId: sourceId, kind: 'payment', day: createdDay, amount: sale.collected });
			if (basis === 'cohort' && sale.refunded > 0) {
				// Only the days chosen were read, so what was given back on others came after them.
				const later = sale.refunded - moves.reduce((sum, move) => sum + (move.kind === 'refund' ? move.amount : 0), 0);
				if (later > 0) sale.refundedLater = later;
			}
			if (basis === 'cash') {
				const saleActivity = sale.discount > 0 || (sale.saleValue ?? 0) > 0 || (sale.vatBase ?? 0) > 0;
				const settledSale = (sale.kind !== 'order' || saleActivity) && sale.settlementDay !== undefined && inRange(sale.settlementDay);
				const taxActivity = ((sale.vatBase ?? 0) > 0 && inRange(createdDay)) || (sale.refundedVatBase ?? 0) > 0;
				if (!events.length && !settledSale && !taxActivity) return;
				append(data.events, ...events);
			}
			append(data.sales, sale);
			for (const move of moves) addTenderDay(tenderDays, move);
		};
		let more: unknown;
		try {
			for await (const row of scan(ctx.db.query('reportSales').withIndex('by_day', q => q.gte('day', from).lte('day', to)))) {
				const found = sales.get(row.sourceId);
				if (found) found.push(row);
				else sales.set(row.sourceId, [row]);
			}
		} catch (error) {
			if (!(error instanceof ReadBudgetExceeded)) throw error;
			// The sales read so far still count, with the note that there are more.
			more = error;
			active = reserve;
		}
		for (const found of sales.values()) await add(found);
		if (more) throw more;
	}
	async function readConversions() {
		const seen = new Set<string>();
		for await (const { sale } of scan(ctx.db.query('reportSales').withIndex('by_visitDay', q => q.gte('visitDay', from).lte('visitDay', to)))) {
			if (!sale?.session || seen.has(sale.session.id)) continue;
			seen.add(sale.session.id);
			append(convertedSessions, sale.session);
		}
	}

	const ready = filled(await readState(ctx), 'marketing');
	try {
		if (full) await readNames();
		if (full) await readVoucherAndGoodwill();
		if (ready) await readSales();
		if (ready && full) await readConversions();
	} catch (error) {
		if (!(error instanceof ReadBudgetExceeded)) throw error;
		data.truncated = true;
	}
	if (full) {
		// Archived links, coupons and campaigns that a sale, a session or spend still points at.
		active = reserve;
		try {
			const linkIds = new Set([...data.sessions.flatMap(s => s.linkId ? [s.linkId] : []), ...convertedSessions.flatMap(s => s.linkId ? [s.linkId] : []), ...data.sales.flatMap(s => [s.last?.linkId, s.first?.linkId].filter((id): id is Id<'marketingLinks'> => !!id))]);
			for (const id of linkIds) if (!seenLinks.has(id)) { const row = await get(id); if (row) addLink(row); }
			const couponIds = new Set([...data.sales.flatMap(s => s.coupon ? [s.coupon.couponId] : []), ...linkCoupons]);
			for (const id of couponIds) if (!seenCoupons.has(id)) { const row = await get(id); if (row) addCoupon(row); }
			const campaignIds = new Set([...data.spend.map(s => s.campaignId), ...data.sessions.flatMap(s => s.campaignId ? [s.campaignId] : []), ...convertedSessions.flatMap(s => s.campaignId ? [s.campaignId] : []), ...data.links.map(l => l.campaignId), ...data.coupons.flatMap(c => c.campaignId ? [c.campaignId] : []), ...data.sales.flatMap(s => [s.last?.campaignId, s.first?.campaignId, s.coupon?.campaignId].filter((id): id is Id<'marketingCampaigns'> => !!id))]);
			for (const id of campaignIds) if (!seenCampaigns.has(id)) { const row = await get(id); if (row) addCampaign(row); }
		} catch (error) {
			if (!(error instanceof ReadBudgetExceeded)) throw error;
			data.truncated = true;
		}
	}
	data.tenderByDay = [...tenderDays.values()].filter(row => row.moneyIn || row.moneyOut);
	return data;
}

/**
 * Finance only: the money of these dates that is earned after their last month, on the sale it came in with. A stay is
 * earned the day it checks in and a visit the day it takes place, as they stand now; cancelled with the money kept, on
 * the day of the cancellation when that is earlier. `heldRead` says all of it was looked at: past its budget nothing
 * says so, and the page then shows no split.
 */
export async function addHeldMoney(ctx: QueryCtx, report: ProjectedReport, budget = new ReadBudget(3_000, 1_000, 4 * 1024 * 1024)) {
	const after = monthEnd(report.to), { start, end } = reportRangeBounds(report.from, report.to);
	const sales = new Map(report.sales.map(sale => [sale.id, sale]));
	const moved = new Map<string, { in: number; out: number }>();
	for (const { saleId, kind, amount } of report.events) {
		const sum = moved.get(saleId) ?? { in: 0, out: 0 };
		if (kind === 'payment') sum.in += amount; else sum.out += amount;
		moved.set(saleId, sum);
	}
	const hold = (saleId: string, day: string, what: HeldPart['what'], amount: number) => {
		const sale = sales.get(saleId);
		if (sale && amount && day > after) (sale.held ??= []).push({ day, what, amount });
	};
	const range = () => { if (!budget.range()) throw new ReadBudgetExceeded(); };
	const read = <T>(row: T) => { if (row && !budget.document(row)) throw new ReadBudgetExceeded(); return row; };
	const earnedOn = (row: Doc<'bookings'> | Doc<'appointments'>, planned: string, what: HeldPart['what']) => {
		// Old rows have no day of cancellation: their money is not waiting for anything.
		const day = row.status !== 'cancelled' ? planned : row.cancelledAt === undefined ? '' : resortTodayIso(row.cancelledAt);
		return day < planned ? { day, what: 'cancelled' as const } : { day: planned, what };
	};
	const visitDay = (visit: Doc<'appointments'>) => earnedOn(visit, resortTodayIso(visit.start), 'appointment');
	try {
		// One range has the visits paid for in these dates, whether at the desk or on a bill.
		const visits = new Map<string, Doc<'appointments'>>(), onBills: Doc<'appointments'>[] = [];
		range();
		for await (const visit of ctx.db.query('appointments').withIndex('by_paidAt', q => q.gte('paidAt', start).lt('paidAt', end))) {
			read(visit);
			visits.set(visit._id, visit);
			if (!sales.has(visit._id) && !visit.coverage && visit.currency === 'THB' && visit.amountPaid > 0) onBills.push(visit);
		}
		const visitOf = async (id: Id<'appointments'>) => {
			if (!visits.has(id)) { range(); const visit = read(await ctx.db.get(id)); if (visit) visits.set(id, visit); }
			return visits.get(id);
		};
		for (const sale of report.sales) {
			const money = moved.get(sale.id);
			if (!money || sale.kind === 'order') continue;
			if (sale.kind === 'appointment') {
				const id = ctx.db.normalizeId('appointments', sale.id), visit = id && await visitOf(id);
				if (!visit) return;
				const { day, what } = visitDay(visit);
				hold(sale.id, day, what, money.in - money.out);
				continue;
			}
			const id = ctx.db.normalizeId('bookings', sale.id);
			range();
			const booking = id && read(await ctx.db.get(id));
			if (!booking) return;
			const { day, what } = earnedOn(booking, booking.checkIn, 'check_in');
			hold(sale.id, day, what, money.in - money.out);
		}
		// Of a bill only its visits still to come are held, and never more than came in: a voucher brings no money.
		const left = new Map([...moved].map(([id, money]) => [id, { ...money }]));
		for (const visit of onBills) {
			const { day, what } = visitDay(visit);
			if (day <= after) continue;
			range(); range();
			const [lines, link] = await Promise.all([
				ctx.db.query('orderLines').withIndex('by_appointmentId', q => q.eq('appointmentId', visit._id)).take(20),
				ctx.db.query('orderLineLinks').withIndex('by_appointmentId_and_status', q => q.eq('appointmentId', visit._id).eq('status', 'active')).first(),
			]);
			const orderId = [...lines, ...link ? [link] : []].map(row => read(row).orderId).find(id => left.has(id));
			const money = orderId && left.get(orderId);
			if (!orderId || !money) continue;
			const amount = Math.min(visit.amountPaid, money.in);
			money.in -= amount;
			hold(orderId, day, what, amount);
		}
		range();
		for await (const refund of ctx.db.query('appointmentRefunds').withIndex('by_effectiveAt', q => q.gte('effectiveAt', start).lt('effectiveAt', end))) {
			read(refund);
			const money = refund.orderId && left.get(refund.orderId);
			if (!refund.orderId || !money || refund.status === 'pending' || refund.method === 'voucher') continue;
			const visit = await visitOf(refund.appointmentId);
			if (!visit) continue;
			const { day, what } = visitDay(visit);
			if (day <= after) continue;
			const amount = Math.min(refund.amount, money.out);
			money.out -= amount;
			hold(refund.orderId, day, what, -amount);
		}
		report.heldRead = true;
	} catch (error) {
		if (!(error instanceof ReadBudgetExceeded)) throw error;
	}
}

/**
 * Cohort sales only (no names, spend, sessions, vouchers, goodwill, conversions or reserve pass),
 * so list aggregates stay well inside the read budget and can't mistake empty name arrays for data.
 */
export async function readReportSales(
	ctx: QueryCtx,
	args: { from: string; to: string },
	budget = new ReadBudget()
): Promise<Pick<ReportData, 'from' | 'to' | 'truncated' | 'sales'> & { basis: 'cohort' }> {
	const report = await readMarketingReport(ctx, { ...args, basis: 'cohort' }, budget, undefined, 'sales');
	return { from: report.from, to: report.to, basis: 'cohort', truncated: report.truncated, sales: report.sales };
}
