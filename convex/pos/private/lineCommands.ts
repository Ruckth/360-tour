import { scheduleOrderCommission } from '../../services/model';
import { assertNoActivePayment } from './paymentAttempt';
import { assertHandoverEditable } from './handoverCustody';
import { assertExistingMoneyFlow, assertNoSessionPaid } from './returnGuards';
import type { Infer } from 'convex/values';
import { MEMBERSHIP_FIXED } from '../../shared/membership';
import { ConvexError } from 'convex/values';
import { STAY_ADD_ON_CHARGE_UNIT_LABELS, sumStayAddOnQuantities } from '../../shared/stayAddOns';
import { shownPrice } from '../../shared/pricing';
import { refuse } from '../../shared/refuse';
import { assertServicePrice, resolveServiceOption } from '../../services/model';
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { syncAffiliateCredit } from '../../marketing/model';
import { appendBookingHistory } from '../../bookings/model';
import { syncOrderCouponRedemption } from '../../marketing/model';
import { orderLineLinks } from './lineLinks';
import { readOrderProjection } from './orderLifecycle';
import { deleteVisitRow, orderLines, sourceRows } from './orderLines';
import { assertRetailQuantity, requireRetailBranch, retailError } from './retailStock';
import { readOrderStockDemand } from './stockDemand';
import { MAX_QTY, MERGES_QTY, NOTE_MAX, assertDiscount, assertPrice, assertPriceOverride, lineAfterStaffDiscount, retailRangeDiscountAllowed, roundMoney } from '../../shared/orderMath';
import { assertNoPosRefunds } from './orderRefunds';
import { markOrderValueStale } from './customerValueQueue';
import { markBillChaseStale } from './customerChaseQueue';
import { changeSchedule } from '../../shared/serviceSchedule';
import { type StaffActor } from '../../auth/model';
import { ATTACHED_PRICE, assertNoPackages, CURRENCY, FEE_FIXED, Line, assertLineAsSeen, LineFields, addItemArgs, appointmentLine, assertBaht, assertRoom, assertStayAddOnQuantityAllowed, attachArgs, attachTo, bookingLine, cleanText, editableLine, editableOrder, isSourceRow, linkTripStayArgs, orderForWrite, lineSnapshot, logOrder, oneSource, overrideLinePriceArgs, refreshOrder, sourceIssue, stayAddOnUsedByStay, updateLineArgs, updateSourceLineArgs, visitAddOnLines, visitRowCurrent, voidOrderArgs } from './orderModel';
import { assertCashierDiscount, canReadCheckoutOrder, requireCashierAction } from './checkoutAccess';
import { requireSource } from './customerScope';
import { orderAllows } from './orderStates';
import { flags } from '../../lib/env';
import { isSellerLine } from '../../shared/staffPay/lines';

/** A credit top-up (Customers Phase 4c) is added at its full amount: remove it and add another to change it. */
const TOP_UP_FIXED = 'A credit top-up has no discount or quantity. Remove it and add the amount you want.';
/** A gift voucher sells at its full value, one a row. */
const VOUCHER_FIXED = 'A gift voucher has no discount or quantity. Remove it and add the amount you want, or add another one.';
/** A row a package session pays for costs nothing: take the session off to charge it. */
const SESSION_FIXED = 'A package session pays for this visit. Take the session off the row first.';
const valueFixed = (line: Pick<Line, 'topUp'>) => line.topUp ? TOP_UP_FIXED : VOUCHER_FIXED;


/** The gift voucher in a package is money: a discount or another price comes off its sessions and products only (shared/commerce splitPackagePrice). */
async function assertPackagePrice(ctx: MutationCtx, line: Line) {
	if (line.kind !== 'package' || !line.packageVersionId) return;
	const version = await ctx.db.get(line.packageVersionId);
	const inside = (version?.contents ?? []).reduce((sum, content) => sum + (content.kind === 'voucher' ? content.faceValue : 0), 0);
	if (!inside) return;
	if (line.discount?.type === 'percent') refuse('PACKAGE_DISCOUNT', 'Give this package an amount off instead of a percent. The gift voucher inside keeps its full value.');
	if (lineAfterStaffDiscount(line) < inside) refuse('PACKAGE_DISCOUNT', 'This price is less than the gift voucher inside, which keeps its full value.');
}

export function assertRetailRangeAdjustment(line: Line, adjustment: 'discount' | 'price') {
	if (adjustment === 'discount' && !retailRangeDiscountAllowed(line)) {
		throw new ConvexError('Review a new offer to change a deposit or its reserved quantity.');
	}
	if (adjustment === 'price' && line.retailRange) {
		throw new ConvexError('Use the agreed range to finalize this price.');
	}
}

/** New nights and extras stack with the first matching row unless that row is already full. */
export function stackableOrderLine(lines: Line[], line: LineFields) {
 const same = lines.find(row =>
  row.kind === line.kind && !row.retailRange && !row.fee && !row.membershipPlanId && !row.priceOverride && !row.discount && row.unitPrice === line.unitPrice &&
  (line.kind === 'room' ? row.propertyId === line.propertyId : row.name === line.name)
 );
 return same && same.qty < MAX_QTY ? same : undefined;
}

/** Shared by the direct mutation and atomic manager approval. Actor is never client supplied. */
export async function executeAddItem(ctx: MutationCtx, args: Infer<typeof addItemArgs>, admin: StaffActor) {
 if (args.item.kind === 'extra') await requireCashierAction(ctx, admin, 'customPrice');
		const order = await orderForWrite(ctx, args, admin);
		const { item } = args;
		let line: LineFields;
		let tripBookingToLink: Doc<'bookings'> | null = null;
		if (item.kind === 'service') {
			const service = await ctx.db.get(item.serviceId);
			if (!service || service.status !== 'active') throw new ConvexError('This service is no longer offered');
			assertBaht(service.currency, service.name);
			// Not scheduled until staff set a date or time (shared/serviceSchedule.ts); never "now".
			const option = resolveServiceOption(service, item.durationMin);
			if (option.rangedPrice) {
				throw new ConvexError({ code: 'RANGED_SERVICE_DIRECT_SALE', message: 'This service uses ranged pricing. Book an appointment to collect the disclosed deposit and finalize the price.' });
			}
			assertServicePrice(option.price, service.currency, item.expectedPrice);
			line = { kind: 'service', serviceId: service._id, name: service.name, durationMin: option.durationMin, detail: `${option.durationMin} min`, unitPrice: option.price, currency: CURRENCY, qty: 1, schedule: {} };
		} else if (item.kind === 'room') {
			const property = await ctx.db.get(item.propertyId);
			if (!property || property.status !== 'active') throw new ConvexError('This villa is not available');
			if (property.rangedPrice) throw new ConvexError('Create a stay booking to review the nightly range and collect its deposit.');
			assertBaht(property.currency, property.name);
			await assertNoPackages(ctx, order._id);
			line = { kind: 'room', propertyId: property._id, name: property.name, detail: 'per night', unitPrice: shownPrice(property).price, currency: CURRENCY, qty: 1 };
		} else if (item.kind === 'stay_addon') {
			const addOn = await ctx.db.get(item.stayAddOnId);
			if (!addOn || addOn.status !== 'active') throw new ConvexError('This stay add-on is no longer offered');
			assertBaht(addOn.currency, addOn.name);
			const qty = item.qty ?? 1;
			if (!Number.isSafeInteger(qty) || qty < 1 || qty > MAX_QTY) {
				throw new ConvexError(`Quantity must be a whole number between 1 and ${MAX_QTY}`);
			}
			const note = cleanText(item.note, 'Note', 120), flight = cleanText(item.flight, 'Flight', 20);
			const planned = changeSchedule({}, { date: item.date, time: item.time });
			if ('problem' in planned) throw new ConvexError(planned.problem);
			if (item.tripBookingId) {
				if (order.guestSource && order.tripBookingId !== item.tripBookingId) {
					refuse('guest_source_stay_locked', 'This guest order is fixed to its stay and cannot be relinked.');
				}
				if (order.tripBookingId && order.tripBookingId !== item.tripBookingId) {
					throw new ConvexError('This order is already linked to another stay. Unlink it or start a new order.');
				}
				const booking = await ctx.db.get(item.tripBookingId);
				if (!booking) throw new ConvexError('Booking not found');
				if (booking.status === 'cancelled') throw new ConvexError('This booking was cancelled.');
				tripBookingToLink = booking;
			}
			let targetBooking: Doc<'bookings'> | null = tripBookingToLink;
			if (!targetBooking && order.tripBookingId) {
				targetBooking = await ctx.db.get(order.tripBookingId);
				if (!targetBooking) refuse('trip_stay_unavailable', 'The linked stay no longer exists.');
				if (targetBooking.status === 'cancelled') refuse('trip_stay_cancelled', 'This booking was cancelled.');
			}
			const currentLines = await orderLines(ctx, order._id);
			await assertStayAddOnQuantityAllowed(ctx, order, currentLines, addOn, qty, targetBooking);
			const unitLabel = STAY_ADD_ON_CHARGE_UNIT_LABELS[addOn.chargeUnit];
			// D2: Stay add-on rows NEVER set line.bookingId and NEVER charge the stay.
			// Keep free-text desk notes in `staffNote` so receipts print only the safe charge-unit `detail`.
			line = {
				kind: 'stay_addon',
				stayAddOnId: addOn._id,
				vatProfile: addOn.vatProfile,
				name: addOn.name,
				detail: unitLabel,
				...(note ? { staffNote: note } : {}),
				...(flight ? { flight } : {}),
				...(planned.schedule.date || planned.schedule.time ? { schedule: planned.schedule } : {}),
				unitPrice: addOn.price,
				catalogUnitPrice: addOn.price,
				currency: CURRENCY,
				qty,
			};
		} else {
			const name = cleanText(item.name, 'Item name', 80);
			if (!name) throw new ConvexError('Name the item');
			assertPrice(item.price);
			line = { kind: 'extra', name, unitPrice: roundMoney(item.price), currency: CURRENCY, qty: 1 };
		}

		// Nights and extras stack into one row unless that row has its own price or discount.
		// Stay add-ons never merge (`MERGES_QTY.stay_addon === false`).
		if (MERGES_QTY[line.kind]) {
			const same = stackableOrderLine(await orderLines(ctx, order._id), line);
			if (same) {
				await ctx.db.patch(same._id, { qty: same.qty + 1 });
				await refreshOrder(ctx, order._id);
				await logOrder(ctx, order._id, admin.email, 'line_updated', { before: lineSnapshot(same), after: lineSnapshot({ ...same, qty: same.qty + 1 }) });
				return { orderId: order._id, lineId: same._id };
			}
		}
		await assertRoom(ctx, order._id);
		if (tripBookingToLink && !order.tripBookingId) {
			await ctx.db.patch(order._id, { tripBookingId: tripBookingToLink._id });
		}
		const lineId = await ctx.db.insert('orderLines', { orderId: order._id, ...line, catalogUnitPrice: line.catalogUnitPrice ?? line.unitPrice, createdAt: Date.now() });
		await refreshOrder(ctx, order._id);
		await logOrder(ctx, order._id, admin.email, 'line_added', { after: { ...lineSnapshot(line), lineId } });
		return { orderId: order._id, lineId };
}

/**
 * Associates or clears an order's stay reference (`orders.tripBookingId`) for a separate stay add-on sale (D2).
 * Never sets `orders.bookingId` or `orderLines.bookingId` and never touches the stay's balance or payments.
 */
export async function executeLinkTripStay(ctx: MutationCtx, args: Infer<typeof linkTripStayArgs>, admin: StaffActor) {
	if (args.tripBookingId === null) {
		if (!args.orderId) return { orderId: null };
		const order = await editableOrder(ctx, args.orderId, admin, args.swapOwner);
		if (order.guestSource) {
			refuse('guest_source_stay_locked', 'This guest order is fixed to its stay and cannot be unlinked.');
		}
		if (!order.tripBookingId) return { orderId: order._id };
		const before = { tripBookingId: order.tripBookingId };
		await ctx.db.patch(order._id, { tripBookingId: undefined });
		await refreshOrder(ctx, order._id);
		await logOrder(ctx, order._id, admin.email, 'trip_stay_unlinked', { before });
		return { orderId: order._id };
	}
	await requireSource(ctx, admin, args.orderId ? await ctx.db.get(args.orderId) : null, { bookingId: args.tripBookingId });
	const booking = await ctx.db.get(args.tripBookingId);
	if (!booking) throw new ConvexError('Booking not found');
	if (booking.status === 'cancelled') throw new ConvexError('This booking was cancelled.');
	const order = await orderForWrite(ctx, args, admin);
	if (order.guestSource) {
		if (order.tripBookingId === booking._id) return { orderId: order._id };
		refuse('guest_source_stay_locked', 'This guest order is fixed to its stay and cannot be relinked.');
	}
	if (order.tripBookingId === booking._id) return { orderId: order._id };
	// Re-check any stay add-ons already on this draft order against the newly linked stay's villa and limits.
	const lines = await orderLines(ctx, order._id);
	const stayAddOnTotals = sumStayAddOnQuantities(lines);
	const usedByStay = stayAddOnTotals.size
		? await stayAddOnUsedByStay(ctx, booking._id, { excludeOrderId: order._id })
		: undefined;
	for (const [stayAddOnId, qty] of stayAddOnTotals) {
		const addOn = await ctx.db.get(stayAddOnId as Id<'stayAddOns'>);
		if (!addOn) continue;
		await assertStayAddOnQuantityAllowed(ctx, order, [], addOn, qty, booking, { usedByStay });
	}
	const before = order.tripBookingId ? { tripBookingId: order.tripBookingId } : undefined;
	await ctx.db.patch(order._id, { tripBookingId: booking._id });
	await refreshOrder(ctx, order._id);
	await logOrder(ctx, order._id, admin.email, 'trip_stay_linked', { before, after: { tripBookingId: booking._id } });
	return { orderId: order._id };
}

export async function executeAttach(ctx: MutationCtx, args: Infer<typeof attachArgs>, admin: StaffActor) {
 const source = oneSource(args);
 const order = await orderForWrite(ctx, args, admin);
 await attachTo(ctx, order, source, admin);
 return { orderId: order._id };
}

/** Shared by the direct mutation and atomic manager approval. Actor is never client supplied. */
export async function executeUpdateLine(ctx: MutationCtx, args: Infer<typeof updateLineArgs>, admin: StaffActor) {
		const { line, order } = await editableLine(ctx, args.lineId, admin, args.swapOwner);
		assertLineAsSeen(line, { qty: args.expectedQty });
    if (line.retailRange && args.qtyChange !== undefined) {
      throw new ConvexError('Review a new offer to change a deposit or its reserved quantity.');
    }
		if (args.discount) assertRetailRangeAdjustment(line, 'discount');
		if (args.qtyChange !== undefined || args.discount !== undefined) await assertHandoverEditable(ctx, order, line);
		if (line.fee && (args.qtyChange !== undefined || args.discount)) throw new ConvexError(FEE_FIXED);
		if (line.kind === 'voucher' && (args.qtyChange !== undefined || args.discount)) throw new ConvexError(valueFixed(line));
		if (line.membershipPlanId && (args.qtyChange !== undefined || args.discount)) throw new ConvexError(MEMBERSHIP_FIXED);
		if (line.coverage && args.discount) throw new ConvexError(SESSION_FIXED);
		const patch: Partial<Line> = {};
		if (args.staffId !== undefined) {
			if (line.kind !== 'service') throw new ConvexError('Only service rows take a therapist here');
			if (args.staffId) {
				const service = line.serviceId ? await ctx.db.get(line.serviceId) : null;
				const person = await ctx.db.get(args.staffId);
				if (!person || person.status !== 'active') throw new ConvexError('Staff member not found');
				if (!service?.staffIds.includes(args.staffId)) throw new ConvexError(`${person.name} doesn't offer this service`);
			}
			patch.staffId = args.staffId ?? undefined;
		}
		if (args.sellerId !== undefined) {
			if (!flags.staffPay()) refuse('STAFF_PAY_OFF', 'Staff pay is switched off.');
			if (!isSellerLine(line)) refuse('NOT_SELLER_LINE', 'Only sold items take a seller. A service keeps its therapist.');
			if (args.sellerId) {
				const person = await ctx.db.get(args.sellerId);
				if (!person || person.status !== 'active') refuse('STAFF_NOT_ACTIVE', 'Staff member not found');
			}
			patch.sellerId = args.sellerId ?? undefined;
		}
		const scheduling = args.serviceDate !== undefined || args.serviceTime !== undefined;
		if (scheduling) {
			if (line.kind !== 'service') throw new ConvexError('Only service rows take a date and time here');
			const current = line.schedule ?? {};
			const next = changeSchedule(current, { date: args.serviceDate, time: args.serviceTime });
			if ('problem' in next) throw new ConvexError(next.problem);
			patch.schedule = next.schedule;
			patch.startAt = undefined;
		}
		if (args.qtyChange !== undefined) {
			if (!MERGES_QTY[line.kind]) {
				throw new ConvexError(
					line.kind === 'stay_addon'
						? 'Remove this stay add-on and add it again with the right quantity.'
						: 'Add another row instead: each service is its own row',
				);
			}
			if (!Number.isInteger(args.qtyChange) || Math.abs(args.qtyChange) > MAX_QTY) throw new ConvexError('Invalid quantity change');
			patch.qty = Math.min(Math.max(line.qty + args.qtyChange, 1), MAX_QTY);
            if (line.kind === 'product') {
              if (!order.stockBranchId || !line.variantId) retailError('retail_line_unavailable', 'Remove this product and add it again from Products.');
              if (patch.qty > line.qty) {
                await requireRetailBranch(ctx, admin, order.stockBranchId);
                // Every other row's demand, package contents included, as payment will count it.
                const others = (await orderLines(ctx, order._id)).filter(row => row._id !== line._id);
                const otherUnits = (await readOrderStockDemand(ctx, order, others)).get(line.variantId) ?? 0;
                await assertRetailQuantity(ctx, { branchId: order.stockBranchId, orderId: order._id, variantId: line.variantId,
                  demand: patch.qty + otherUnits });
              }
            }
		}
		if (args.discount !== undefined) {
			if (line.kind === 'booking' && args.discount) throw new ConvexError(ATTACHED_PRICE);
			if (args.discount) assertDiscount(args.discount);
			patch.discount = args.discount && args.discount.value > 0 ? args.discount : undefined;
			await assertPackagePrice(ctx, { ...line, ...patch });
		}
		if (args.discount !== undefined || args.qtyChange !== undefined) await assertCashierDiscount(ctx, admin, { ...line, ...patch });
		await ctx.db.patch(line._id, patch);
		await refreshOrder(ctx, order._id);
		const before = lineSnapshot(line);
		const after = lineSnapshot({ ...line, ...patch });
		if (JSON.stringify(before) !== JSON.stringify(after)) await logOrder(ctx, order._id, admin.email, 'line_updated', { before, after });
}

/** Shared by the direct mutation and atomic manager approval. Actor is never client supplied. */
export async function executeOverrideLinePrice(ctx: MutationCtx, args: Infer<typeof overrideLinePriceArgs>, admin: StaffActor) {
 await requireCashierAction(ctx, admin, 'customPrice');
		const { line, order } = await editableLine(ctx, args.lineId, admin, args.swapOwner);
    assertRetailRangeAdjustment(line, 'price');
		if (line.kind === 'voucher') throw new ConvexError(valueFixed(line));
		if (line.membershipPlanId) throw new ConvexError(MEMBERSHIP_FIXED);
		if (line.coverage) throw new ConvexError(SESSION_FIXED);
		await assertHandoverEditable(ctx, order, line);
		if (line.kind === 'booking' && args.price !== null) throw new ConvexError(ATTACHED_PRICE);
		if (line.fee && args.price !== null) throw new ConvexError(FEE_FIXED);
		await assertCashierDiscount(ctx, admin, { ...line, priceOverride: args.price === null ? undefined : { price: roundMoney(args.price) } });
		const fromPrice = line.priceOverride?.price ?? line.unitPrice;
		let note: string | undefined;
		if (args.price === null) {
			if (!line.priceOverride) return;
			note = cleanText(args.note, 'Note', NOTE_MAX);
			await ctx.db.patch(line._id, { priceOverride: undefined });
		} else {
			note = assertPriceOverride(args.price, args.note);
			await assertPackagePrice(ctx, { ...line, priceOverride: { ...line.priceOverride!, price: roundMoney(args.price) } });
			await ctx.db.patch(line._id, { priceOverride: { price: roundMoney(args.price), note, by: admin.email, at: Date.now() } });
		}
		await ctx.db.insert('orderAudit', {
			orderId: order._id, lineId: line._id, at: Date.now(), actor: admin.email, kind: 'price_override',
			fromPrice, toPrice: args.price === null ? line.unitPrice : roundMoney(args.price), note
		});
		await refreshOrder(ctx, order._id);
}

/** Makes the add-on rows of a visit on this bill what the visit has now: missing ones added, prices followed, others taken off. */
async function updateAddOnRows(ctx: MutationCtx, admin: StaffActor, line: Line, appointment: Doc<'appointments'>, at: number) {
	const rows = (await orderLines(ctx, line.orderId)).filter(row => row.addOnAppointmentId === appointment._id);
	const wanted = await visitAddOnLines(ctx, appointment);
	const audit = (lineId: Id<'orderLines'>, kind: 'source_updated' | 'source_removed', prices: { fromPrice?: number; toPrice?: number }, note: string) =>
		ctx.db.insert('orderAudit', { orderId: line.orderId, lineId, at, actor: admin.email, kind, ...prices, note });
	for (const row of rows) {
		if (wanted.some(addOn => addOn.serviceAddOnId === row.serviceAddOnId)) continue;
		await ctx.db.delete(row._id);
		await audit(row._id, 'source_removed', { fromPrice: row.unitPrice }, `${row.name}: taken off the appointment`);
	}
	const missing = wanted.filter(addOn => !rows.some(row => row.serviceAddOnId === addOn.serviceAddOnId));
	if (missing.length) await assertRoom(ctx, line.orderId, missing.length);
	for (const addOn of missing) {
		const id = await ctx.db.insert('orderLines', { orderId: line.orderId, ...addOn, createdAt: at });
		await audit(id, 'source_updated', { toPrice: addOn.unitPrice }, `${addOn.name} added`);
	}
	for (const addOn of wanted) {
		const row = rows.find(row => row.serviceAddOnId === addOn.serviceAddOnId);
		if (!row || row.unitPrice === addOn.unitPrice && row.name === addOn.name && row.detail === addOn.detail && row.currency === addOn.currency) continue;
		if (row.unitPrice !== addOn.unitPrice) await requireCashierAction(ctx, admin, 'customPrice');
		await assertCashierDiscount(ctx, admin, { ...row, ...addOn });
		await ctx.db.patch(row._id, addOn);
		await audit(row._id, 'source_updated', { fromPrice: row.unitPrice, toPrice: addOn.unitPrice }, addOn.name);
	}
}

/** Shared by the direct mutation and atomic manager approval. Actor is never client supplied. */
export async function executeUpdateSourceLine(ctx: MutationCtx, args: Infer<typeof updateSourceLineArgs>, admin: StaffActor) {
		const { line, order } = await editableLine(ctx, args.lineId, admin, args.swapOwner);
		if (!isSourceRow(line)) throw new ConvexError('Only booking, appointment and fee rows follow their source');
		const issue = await sourceIssue(ctx, line);
		if (!issue) return { result: 'current' as const };
		if (issue.kind === 'online') throw new ConvexError(issue.message);
		// A fee row is never "updated": its appointment either still takes the fee or the row goes.
		if (line.fee && issue.kind === 'changed') return { result: 'current' as const };
		const at = Date.now();
		if (issue.kind === 'settled' || issue.kind === 'gone') {
			assertNoActivePayment(order);
			await deleteVisitRow(ctx, line);
			await ctx.db.insert('orderAudit', { orderId: order._id, lineId: line._id, at, actor: admin.email, kind: 'source_removed', fromPrice: line.unitPrice, note: `${line.name}: ${issue.message}` });
			await refreshOrder(ctx, order._id);
			return { result: 'removed' as const };
		}
		let fresh: LineFields;
		if (line.addOnAppointmentId) {
			const appointment = (await ctx.db.get(line.addOnAppointmentId))!;
			await updateAddOnRows(ctx, admin, line, appointment, at);
			await refreshOrder(ctx, order._id);
			return { result: 'updated' as const };
		}
		if (line.bookingId) {
			const booking = (await ctx.db.get(line.bookingId))!;
			assertBaht(booking.currency, 'This booking');
			fresh = await bookingLine(ctx, booking);
		} else {
			const appointment = (await ctx.db.get(line.appointmentId!))!;
			assertBaht(appointment.currency, 'This appointment');
			await updateAddOnRows(ctx, admin, line, appointment, at);
			// Only its add-ons changed: its own row, and a package session on it, stay as they are.
			if (visitRowCurrent(line, appointment)) {
				await refreshOrder(ctx, order._id);
				return { result: 'updated' as const };
			}
			fresh = await appointmentLine(ctx, appointment);
		}
		// The visit changed, so whether the package covers it is asked again: the row costs its price until then.
		if (fresh.unitPrice !== line.unitPrice) await requireCashierAction(ctx, admin, 'customPrice');
		await assertCashierDiscount(ctx, admin, { ...line, ...fresh });
		// A deposit that is gone (e.g. a refunded online payment) is cleared, not kept from the old row.
		await ctx.db.patch(line._id, { ...fresh, deposit: fresh.deposit, coverage: undefined });
		await ctx.db.insert('orderAudit', { orderId: order._id, lineId: line._id, at, actor: admin.email, kind: 'source_updated', fromPrice: line.unitPrice, toPrice: fresh.unitPrice, note: fresh.detail });
		await refreshOrder(ctx, order._id);
		return { result: 'updated' as const };
}

/** Shared by the direct mutation and atomic manager approval. Actor is never client supplied. */
export async function executeVoidOrder(ctx: MutationCtx, args: Infer<typeof voidOrderArgs>, admin: StaffActor) {
 await requireCashierAction(ctx, admin, 'voidPaidSale');
		const reason = cleanText(args.reason, 'Reason', NOTE_MAX);
		if (!reason) throw new ConvexError('Give a reason for the void');
		const order = await ctx.db.get(args.orderId);
		if (!order || !canReadCheckoutOrder(admin, order)) throw new ConvexError('Order not found');
		assertNoActivePayment(order);
		if (!orderAllows('receipt', order.status)) throw new ConvexError('Only a paid order can be voided');
		assertNoSessionPaid(await readOrderProjection(ctx, () => orderLines(ctx, order._id)));
		await assertExistingMoneyFlow(ctx, order);
		await assertNoPosRefunds(ctx, order._id);
		const now = Date.now();
		await syncOrderCouponRedemption(ctx, order._id, 'reversed');
		await ctx.db.patch(order._id, { status: 'void', voidedAt: now, voidedBy: admin.email, voidReason: reason, updatedAt: now });
		await markOrderValueStale(ctx, order);
		await markBillChaseStale(ctx, order);
		await scheduleOrderCommission(ctx, order._id, now, 'void', admin.email);
		await syncAffiliateCredit(ctx, {orderId: order._id}, admin.email);
		await ctx.db.insert('orderAudit', { orderId: order._id, at: now, actor: admin.email, kind: 'void', note: reason });
		// Stays charged at checkout or linked later; their payments are kept.
		const stays = [...(await sourceRows(ctx, order._id)), ...(await orderLineLinks(ctx, order._id, 'active'))].flatMap((row) => (row.bookingId ? [row.bookingId] : []));
		for (const bookingId of new Set(stays)) {
			if (await ctx.db.get(bookingId)) {
				await appendBookingHistory(ctx, bookingId, {
					actor: admin.email, kind: 'order_voided', reason,
					after: { orderId: order._id, receiptNumber: order.receiptNumber ?? null, paymentKept: true }
				});
			}
		}
}
