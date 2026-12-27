import { ConvexError } from 'convex/values';
import type { Doc, Id, TableNames } from '../_generated/dataModel';
import type { QueryCtx } from '../_generated/server';
import { MAX_REPORT_DAYS, reportDayCount, reportRangeBounds, type ReportBasis, type ReportData, type ReportMoneyEvent, type ReportSale, type ReportTouch } from '../shared/marketingReport';
import { orderPaymentRecord } from '../pos/model';
import { isSettledOrder } from '../pos/model';
import { includedVat, lineAppliedDeposit, orderTitle } from '../shared/orderMath';
import { ReadBudget, ReadBudgetExceeded } from '../lib/readBudget';
import { stayMoney } from '../shared/stayMoney';
import { ATTRIBUTION_MODEL, touchFromLink } from '../shared/marketingAttribution';
import { addTenderDay, isExternalRefund, projectOrderSale, projectTender, projectVoucherMovement, tenderDay, type TenderDay, type VoucherDay } from '../shared/tenderProjection';

export const reportSpend = (row: Doc<'marketingSpend'>) => ({ id: row._id, campaignId: row.campaignId, amount: row.amount, from: row.from, to: row.to, ...(row.note !== undefined ? { note: row.note } : {}) });

const dayOf = tenderDay;

const touch = ({ linkId, campaignId, slug, campaignName, source, medium, entry }: ReportTouch): ReportTouch => ({ linkId, campaignId, slug, campaignName, source, medium, entry });

type ProjectedSale = ReportSale & Partial<ReturnType<typeof projectOrderSale>> & { refundedVatBase?: number; refundedVat?: number };
type GoodwillCommitment = {
	day: string;
	target: 'voucher' | 'grant';
	reasonCode?: string;
	units: number;
	faceValue: number;
};
type ProjectedReport = ReportData & {
	sales: ProjectedSale[];
	tenderByDay: TenderDay[];
	voucherByDay: VoucherDay[];
	goodwillByDay: GoodwillCommitment[];
};

export type ReportScope = 'full' | 'sales';

/**
 * Reads in this order so a busy range still answers: names, spend and sessions first; then the money
 * that can be read by date in one range each (receipt tenders, POS stay payments, receipt refunds);
 * then one pass over the sales. Records an archived link, coupon or campaign that a sale points at
 * from a small reserve budget, so they still have names when the main budget ran out.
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
	const inWindow = (at: number | undefined) => at !== undefined && at >= start && at < end;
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
	async function rows<T>(range: AsyncIterable<T>): Promise<T[]> {
		const result: T[] = [];
		for await (const row of scan(range)) append(result, row);
		return result;
	}
	// Leave headroom under Convex's maximum array size, even for small rollup documents.
	function append<T>(target: T[], ...items: T[]) {
		if (target.length + items.length > 8000) throw new ReadBudgetExceeded();
		target.push(...items);
	}
	function group<T, K>(items: T[], key: (item: T) => K | undefined) {
		const map = new Map<K, T[]>();
		for (const item of items) {
			const k = key(item);
			if (k === undefined) continue;
			const list = map.get(k);
			if (list) list.push(item);
			else map.set(k, [item]);
		}
		return map;
	}
	const excluded = new Set<string>();
	const nonThb = (row: { _id: string; currency: string }) => {
		if (row.currency === 'THB') return false;
		excluded.add(row._id);
		data.excluded.nonThb = excluded.size;
		return true;
	};

	// ------------------------------------------------------------ names, spend, sessions
	const seenLinks = new Set<Id<'marketingLinks'>>();
	const linkCoupons = new Set<Id<'coupons'>>();
	const addLink = (row: Doc<'marketingLinks'>) => {
		if (seenLinks.has(row._id)) return;
		seenLinks.add(row._id);
		if (row.couponId) linkCoupons.add(row.couponId);
		append(data.links, { id: row._id, slug: row.slug, name: row.name, campaignId: row.campaignId, entry: row.entry, status: row.status });
	};
	const seenCoupons = new Set<Id<'coupons'>>();
	const addCoupon = (row: Doc<'coupons'>) => {
		if (seenCoupons.has(row._id)) return;
		seenCoupons.add(row._id);
		// Friend offers stay counted; their row reads as the offer, never the system code.
		append(data.coupons, { id: row._id, code: row.system ? `Friend offer · ${row.inviteCategory ?? 'invite'}` : row.code, campaignId: row.campaignId, status: row.status });
	};
	const seenCampaigns = new Set<Id<'marketingCampaigns'>>();
	const addCampaign = (row: Doc<'marketingCampaigns'>) => {
		if (seenCampaigns.has(row._id)) return;
		seenCampaigns.add(row._id);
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

	// ------------------------------------------------------------ money read by date, one range each
	/** Receipt tenders are written with createdAt = the order's paidAt, so orders paid in the range need no per-order read. */
	let tendersByBill = new Map<Id<'orders'>, Doc<'orderPayments'>[]>();
	/** POS stay payments carry the order's business date (amendOrderPayment moves both together). */
	let stayRowsInRange: Doc<'bookingPayments'>[] = [];
	let stayPosByBill = new Map<Id<'orders'>, Doc<'bookingPayments'>[]>();
	/**
	 * Refunds typed in from the range start on (a day earlier, for clock skew), whatever date they carry.
	 * A date can't be in the future, so this holds every refund dated in the range, and every refund of
	 * an order paid in it: an order is paid before it is refunded. Only an order whose payment date was
	 * corrected later can have older refunds; order() reads those one by one.
	 */
	let posRefundsFromStart: Doc<'orderRefunds'>[] = [];
	let posRefundsByBill = new Map<Id<'orders'>, Doc<'orderRefunds'>[]>();
	let apptRefundsFromStart: Doc<'appointmentRefunds'>[] = [];
	let receiptRefundsByBill = new Map<Id<'orders'>, Doc<'appointmentRefunds'>[]>();
	let stayRefundsFromStart: Doc<'bookingRefunds'>[] = [];
	const payoutsByBill = new Map<Id<'orders'>, Doc<'returnPayouts'>[]>();
	/** A stay refund against a receipt with no stay payment row returns an old order's stay money. */
	let oldOrderRefundsByBill = new Map<Id<'orders'>, Doc<'bookingRefunds'>[]>();
	async function readMoneyByDate() {
		posRefundsFromStart = await rows(ctx.db.query('orderRefunds').withIndex('by_businessDate', q => q.gte('businessDate', from)));
		posRefundsByBill = group(posRefundsFromStart, r => r.orderId);
		tendersByBill = group(await rows(ctx.db.query('orderPayments').withIndex('by_createdAt', q => q.gte('createdAt', start).lt('createdAt', end))), p => p.orderId);
		stayRowsInRange = await rows(ctx.db.query('bookingPayments').withIndex('by_effectiveAt', q => q.gte('effectiveAt', start).lt('effectiveAt', end)));
		stayPosByBill = group(stayRowsInRange.filter(p => p.origin === 'pos'), p => p.orderId);
		const recordedFrom = start - 86_400_000;
		apptRefundsFromStart = await rows(ctx.db.query('appointmentRefunds').withIndex('by_recordedAt', q => q.gte('recordedAt', recordedFrom)));
		receiptRefundsByBill = group(apptRefundsFromStart, r => r.orderId);
		stayRefundsFromStart = await rows(ctx.db.query('bookingRefunds').withIndex('by_recordedAt', q => q.gte('recordedAt', recordedFrom)));
		oldOrderRefundsByBill = group(stayRefundsFromStart.filter(r => !r.paymentId), r => r.orderId);
		for await (const payout of scan(ctx.db.query('returnPayouts').withIndex('by_businessDate', q => q.gte('businessDate', from).lte('businessDate', to)))) {
			const item = await get(payout.returnId);
			if (!item) continue;
			const payouts = payoutsByBill.get(item.orderId);
			if (payouts) append(payouts, payout);
			else payoutsByBill.set(item.orderId, [payout]);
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
	const completed = new Map<string, ReportSale | null>();
	function include(sale: ProjectedSale, events: ReportMoneyEvent[], projection: ReturnType<typeof projectTender>) {
		const selected = events.filter(e => inRange(e.day));
		const saleActivity = sale.discount > 0 || (sale.saleValue ?? 0) > 0 || (sale.vatBase ?? 0) > 0;
		const settledSale = (sale.kind !== 'order' || saleActivity) && sale.settlementDay !== undefined && inRange(sale.settlementDay);
		const taxActivity = ((sale.vatBase ?? 0) > 0 && inRange(sale.createdDay)) || (sale.refundedVatBase ?? 0) > 0;
		if (basis === 'cash' ? selected.length > 0 || settledSale || taxActivity : inRange(sale.createdDay)) {
			if (data.sales.length >= 8000 || (basis === 'cash' && data.events.length + selected.length > 8000)) throw new ReadBudgetExceeded();
			data.sales.push(sale);
			if (basis === 'cash') data.events.push(...selected);
			for (const movements of [projection.moneyIn, projection.moneyOut]) {
				for (const movement of movements) {
					if (inRange(movement.day)) addTenderDay(tenderDays, movement);
				}
			}
		}
		completed.set(sale.id, sale);
		return sale;
	}
	async function coupon(promotion: { couponId: Id<'coupons'>; code: string } | undefined) {
		if (!promotion) return undefined;
		const row = await get(promotion.couponId);
		return { couponId: promotion.couponId, code: promotion.code, ...(row?.campaignId ? { campaignId: row.campaignId } : {}) };
	}
	async function staySession(booking: Doc<'bookings'>): Promise<ReportSale['session'] | undefined> {
		const attribution = booking.marketingAttribution;
		if ((booking.source && booking.source !== 'web') || attribution?.evidence !== 'tracked' || !attribution.sessionId) return undefined;
		const session = attribution.session ?? await get(attribution.sessionId);
		return session ? {
			id: attribution.sessionId, day: dayOf(session.startedAt),
			...(session.linkId ? { linkId: session.linkId } : {}),
			...(session.campaignId ? { campaignId: session.campaignId } : {})
		} : undefined;
	}
	const convertedIds = new Set<Id<'marketingSessions'>>();
	async function rememberConversion(booking: Doc<'bookings'>) {
		const session = await staySession(booking);
		if (!session || !inRange(session.day) || convertedIds.has(session.id)) return;
		append(convertedSessions, session);
		convertedIds.add(session.id);
	}
	async function stay(id: Id<'bookings'>) {
		if (completed.has(id)) return completed.get(id);
		const booking = await get(id);
		completed.set(id, null);
		if (!booking || nonThb(booking)) return null;
		const money = stayMoney(booking);
		// Nothing was ever received (an unpaid hold, or every payment cancelled): skip the ledger reads.
		if (money.gross <= 0) return null;
		const payments = await rows(ctx.db.query('bookingPayments').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', id)));
		const allRefunds = await rows(ctx.db.query('bookingRefunds').withIndex('by_bookingId_and_recordedAt', q => q.eq('bookingId', id)));
		const recorded = payments.filter(p => p.status === 'recorded');
  if (full && recorded.some(payment => payment.amount > 0)) await rememberConversion(booking);
  const refunds = allRefunds;
  if (!recorded.length) return null;
  const dates = recorded.map(p => p.effectiveAt);
		const paid = !booking.rangeOffer || Boolean(booking.rangeFinal && booking.paidAt);
		const paidDay = booking.rangeOffer
			? paid && booking.paidAt !== undefined ? dayOf(booking.paidAt) : undefined
			: dates.length ? dayOf(Math.min(...dates)) : undefined;
		const channel: ReportSale['channel'] = booking.source === 'admin' ? 'admin' : booking.source && booking.source !== 'web' ? 'messaging' : booking.chatSessionId ? 'web_chat' : 'web';
		const attribution = booking.marketingAttribution;
		const tracked = (channel === 'web' || channel === 'web_chat') && attribution?.last;
		// A tracked link always wins; a staff-recorded answer only files an untracked stay apart.
		const told = tracked ? undefined : booking.heardFrom;
		const session = full ? await staySession(booking) : undefined;
		const projection = projectTender({
			payments: recorded.map(p => ({ ...p, date: p.effectiveAt })),
			refunds: refunds.map(r => ({ ...r, date: r.effectiveAt })),
		});
		const sale: ReportSale = {
			kind: 'stay', id, label: booking.guestName, ...(booking.confirmationCode ? { ref: booking.confirmationCode } : {}), propertyId: booking.propertyId,
			channel, bucket: told ? 'told' : channel === 'admin' ? 'staff' : channel === 'messaging' ? 'messaging' : tracked ? 'tracked' : 'unknown',
			...(told ? { heardFrom: told } : {}),
			...(tracked ? { evidence: attribution.evidence, last: touch(tracked), ...(attribution.evidence === 'tracked' && attribution.first ? { first: touch(attribution.first) } : {}) } : {}),
			...(session ? { session } : {}),
			customPrice: !!booking.priceOverride,
			coupon: await coupon(booking.promotion), createdDay: dayOf(booking.createdAt), paidDay, paid,
			...(booking.rangeOffer && paidDay ? { settlementDay: paidDay } : {}),
			collected: projection.collected,
			refunded: projection.refunded, discount: booking.priceOverride || !paid ? 0 : booking.promotion?.discount ?? 0
		};
		return include(sale, reportEvents(id, projection), projection);
	}
	async function order(id: Id<'orders'>) {
		if (completed.has(id)) return completed.get(id);
		const bill = await get(id);
		completed.set(id, null);
		if (!bill || !isSettledOrder(bill) || bill.voidUnreceived || nonThb(bill)) return null;
		const at = bill.paymentEffectiveAt ?? bill.paidAt;
		if (at === undefined) return null;
		// Outside the batched windows (a corrected or historical date) fall back to one read each.
		const tenders = bill.amendedTenders ? [] : inWindow(bill.paidAt) ? (tendersByBill.get(id) ?? []) : await rows(ctx.db.query('orderPayments').withIndex('by_orderId', q => q.eq('orderId', id)));
		const stayRows = inWindow(at) ? (stayPosByBill.get(id) ?? []) : await rows(ctx.db.query('bookingPayments').withIndex('by_orderId', q => q.eq('orderId', id)));
		const batched = at >= start && (bill.paymentEffectiveAt === undefined || bill.paymentEffectiveAt <= (bill.paidAt ?? at));
		const receiptRefunds = batched ? (receiptRefundsByBill.get(id) ?? []) : await rows(ctx.db.query('appointmentRefunds').withIndex('by_orderId', q => q.eq('orderId', id)));
		// An old order that kept its stay money (no stay payment row) also takes the refunds of that money.
		const stayRefunds = stayRows.length ? [] : batched ? (oldOrderRefundsByBill.get(id) ?? []) : (await rows(ctx.db.query('bookingRefunds').withIndex('by_orderId', q => q.eq('orderId', id)))).filter(r => !r.paymentId);
		const record = orderPaymentRecord(bill, tenders);
		const posRefunds = batched ? (posRefundsByBill.get(id) ?? []) : await rows(ctx.db.query('orderRefunds').withIndex('by_orderId', q => q.eq('orderId', id)));
		const day = dayOf(at);
		const projection = projectTender({
			payments: (bill.amendedTenders ?? tenders).map(p => ({ ...p, date: day })),
			stayPayments: stayRows.filter(p => p.status === 'recorded' && p.origin === 'pos').map(p => ({ ...p, date: day })),
			refunds: [
				...receiptRefunds.filter(r => r.status !== 'pending').map(r => ({ ...r, date: r.effectiveAt })),
				...stayRefunds.map(r => ({ ...r, date: r.effectiveAt })),
				...posRefunds.map(r => ({ ...r, date: r.businessDate })),
			],
			payouts: payoutsByBill.get(id),
			recordedPayoutTotal: bill.returnedTotal,
		});
		const { collected, refunded } = projection;
		const lines = bill.vatVersion === 2
			? await rows(ctx.db.query('orderLines').withIndex('by_orderId', q => q.eq('orderId', id)))
			: undefined;
		const saleAmounts = lines ? projectOrderSale(lines) : undefined;
		const depositOnly = Boolean(lines?.length && lines.every(line => line.retailRange && !line.retailRange.sourceLineId));
		const pickupSettled = lines?.some(line => line.retailRange?.sourceLineId && lineAppliedDeposit(line) > 0);
		const taxableRangeLines = new Set(lines?.filter(line => line.retailRange && (line.saleSnapshot?.vatBase ?? 0) > 0).map(line => line._id));
		// The refund mirrors retain the original line and the date each source was credited.
		let rangeRefundsBefore = 0;
		let refundedVatBase = 0;
		for (const refund of posRefunds) {
			if (!taxableRangeLines.has(refund.lineId)) continue;
			if (basis === 'cohort' || inRange(refund.businessDate)) refundedVatBase += refund.amount;
			else if (refund.businessDate < from) rangeRefundsBefore += refund.amount;
		}
		const receiptVatBase = lines?.reduce((sum, line) => sum + (line.saleSnapshot?.vatBase ?? 0), 0) ?? 0;
		const remainingVatBase = receiptVatBase - rangeRefundsBefore;
		const refundTax = refundedVatBase > 0 ? {
			refundedVatBase, refundedVat: includedVat(remainingVatBase) - includedVat(remainingVatBase - refundedVatBase),
		} : {};
		const discount = bill.promotion?.discount ?? 0;
		if (collected === 0 && refunded === 0 && discount === 0 && !saleAmounts?.saleValue && !saleAmounts?.vatBase) return null;
		// The order's own stay, or the stay it charged when that stay already had another open order.
		const bookingId = bill.bookingId ?? stayRows[0]?.bookingId;
		const booking = bookingId ? await get(bookingId) : null;
		const link = bill.promotion?.viaLinkId ? await get(bill.promotion.viaLinkId) : null;
		const campaign = link ? await get(link.campaignId) : null;
		const sale: ProjectedSale = { kind: 'order', id, label: record.customer?.name ?? 'Walk-in', ref: orderTitle(bill.orderNumber), ...(booking ? { propertyId: booking.propertyId } : {}), channel: 'pos', bucket: link && campaign ? 'tracked' : 'staff', ...(link && campaign ? { evidence: 'scanned', last: touch(touchFromLink(link, campaign)) } : {}), coupon: await coupon(bill.promotion), createdDay: day, ...(!depositOnly && (collected > 0 || pickupSettled) ? { paidDay: day } : {}), ...(!depositOnly ? { settlementDay: day } : {}), paid: !depositOnly, collected, refunded, discount, ...saleAmounts, ...refundTax };
		const events: ReportMoneyEvent[] = collected ? [{ saleId: id, kind: 'payment', day, amount: collected }] : [];
		events.push(...projection.moneyOut.map(({ kind, day, amount }) => ({ saleId: id, kind, day, amount })));
		return include(sale, events, projection);
	}
	async function appointment(id: Id<'appointments'>) {
		if (completed.has(id)) return completed.get(id);
		const appt = await get(id);
		completed.set(id, null);
		if (!appt || nonThb(appt)) return null;

		const allPayments = await rows(ctx.db.query('appointmentPayments').withIndex('by_appointmentId_and_recordedAt', q => q.eq('appointmentId', id)));
		const payments = allPayments.filter(p => p.status === 'recorded');
		if (!payments.length) return null;
		const refunds = await rows(ctx.db.query('appointmentRefunds').withIndex('by_appointmentId_and_recordedAt', q => q.eq('appointmentId', id)));
		const ownRefunds = [];
		for (const refund of refunds) {
			if (refund.status !== 'pending' && isExternalRefund(refund) && (!refund.orderId || !await order(refund.orderId))) ownRefunds.push(refund);
		}
		const service = appt.serviceNameSnapshot ? null : await get(appt.serviceId);
		// A stay's appointment paid at the desk is never part of the stay's money, so it is its own sale.
		const booking = appt.bookingId ? await get(appt.bookingId) : null;
		const day = dayOf(Math.min(...payments.map(p => p.effectiveAt)));
		const paidAt = appt.rangeFinal ? appt.paidAt : undefined;
		const settlementDay = paidAt === undefined ? undefined : dayOf(paidAt);
		const paidDay = appt.rangeOffer ? settlementDay : day;
		const projection = projectTender({
			payments: payments.map(p => ({ ...p, date: p.effectiveAt })),
			refunds: ownRefunds.map(r => ({ ...r, date: r.effectiveAt })),
		});
		const sale: ReportSale = { kind: 'appointment', id, label: appt.guestName, ref: appt.serviceNameSnapshot ?? service?.name, ...(booking ? { propertyId: booking.propertyId } : {}), channel: 'desk', bucket: 'staff', createdDay: day, paidDay, paid: paidDay !== undefined, ...(appt.rangeOffer && settlementDay ? { settlementDay } : {}), collected: projection.collected, refunded: projection.refunded, discount: 0 };
		return include(sale, reportEvents(id, projection), projection);
	}
	async function readSales() {
		if (basis === 'cash') {
			for (const row of posRefundsFromStart) {
				if (!inRange(row.businessDate)) continue;
				if (isExternalRefund(row) || (row.method === 'voucher' && row.returnId && (await get(row.lineId))?.retailRange)) await order(row.orderId);
			}
			for (const id of payoutsByBill.keys()) await order(id);
		}
		if (basis === 'cohort') {
			for await (const row of scan(ctx.db.query('bookings').withIndex('by_createdAt', q => q.gte('createdAt', start).lt('createdAt', end)))) { cache.set(row._id, row); await stay(row._id); }
		} else {
			for (const row of stayRowsInRange) if (row.status === 'recorded') await stay(row.bookingId);
			for (const row of stayRefundsFromStart) {
				if (!inWindow(row.effectiveAt)) continue;
				await stay(row.bookingId);
				if (row.orderId && !row.paymentId) await order(row.orderId);
			}
			// Older money has no payment/refund row. Its business dates are on the stay.
			for await (const row of scan(ctx.db.query('bookings').withIndex('by_paidAt', q => q.gte('paidAt', start).lt('paidAt', end)))) { cache.set(row._id, row); await stay(row._id); }
			for await (const row of scan(ctx.db.query('bookings').withIndex('by_refundedAt', q => q.gte('refundedAt', start).lt('refundedAt', end)))) { cache.set(row._id, row); await stay(row._id); }
		}
		for (const status of ['paid', 'void'] as const) {
			for await (const row of scan(ctx.db.query('orders').withIndex('by_status_and_paidAt', q => q.eq('status', status).gte('paidAt', start).lt('paidAt', end)))) { cache.set(row._id, row); await order(row._id); }
		}
		for await (const row of scan(ctx.db.query('orders').withIndex('by_paymentEffectiveAt', q => q.gte('paymentEffectiveAt', start).lt('paymentEffectiveAt', end)))) { cache.set(row._id, row); await order(row._id); }
		for await (const row of scan(ctx.db.query('appointmentPayments').withIndex('by_effectiveAt', q => q.gte('effectiveAt', start).lt('effectiveAt', end)))) if (row.status === 'recorded') await appointment(row.appointmentId);
		if (basis === 'cash') {
			// A deposit can cover the whole price before the price is finalized. This records settlement without another tender.
			for await (const row of scan(ctx.db.query('appointments').withIndex('by_paidAt', q => q.gte('paidAt', start).lt('paidAt', end)))) {
				if (!row.rangeOffer || !row.rangeFinal) continue;
				cache.set(row._id, row);
				await appointment(row._id);
			}
			for await (const row of scan(ctx.db.query('appointmentRefunds').withIndex('by_effectiveAt', q => q.gte('effectiveAt', start).lt('effectiveAt', end)))) {
				if (row.status === 'pending' || !isExternalRefund(row)) continue;
				if (!row.orderId || !await order(row.orderId)) await appointment(row.appointmentId);
			}
		}
	}

	async function readConversions() {
		for await (const booking of scan(ctx.db.query('bookings').withIndex('by_marketingAttribution_session_startedAt_and_sessionId', q => q.gte('marketingAttribution.session.startedAt', start).lt('marketingAttribution.session.startedAt', end)))) {
			cache.set(booking._id, booking);
			await stay(booking._id);
		}

		for await (const booking of scan(ctx.db.query('bookings').withIndex('by_marketingAttribution_session_startedAt_and_sessionId', q => q.eq('marketingAttribution.session.startedAt', undefined).gt('marketingAttribution.sessionId', undefined)))) {
			const sessionId = booking.marketingAttribution?.sessionId;
			if (!sessionId || convertedIds.has(sessionId)) continue;
			const session = await get(sessionId);
			if (!session || !inWindow(session.startedAt)) continue;
			cache.set(booking._id, booking);
			await stay(booking._id);
		}
	}

	try {
		if (full) await readNames();
		await readMoneyByDate();
		if (full) await readVoucherAndGoodwill();
		await readSales();
		if (full) await readConversions();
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

function reportEvents(saleId: string, { moneyIn, moneyOut }: ReturnType<typeof projectTender>): ReportMoneyEvent[] {
	return [...moneyIn, ...moneyOut].map(({ kind, day, amount }) => ({ saleId, kind, day, amount }));
}
