/// <reference types="vite/client" />
import { seedTestBranch } from '../../convex/testing/staff.test-support';
import { convexTest } from "convex-test";
import { getFunctionName, makeFunctionReference, type FunctionArgs } from "convex/server";
import schema from "../../convex/schema";
import { api } from "convex/_generated/api";
import type { Doc, Id, TableNames } from "convex/_generated/dataModel";
import type { CashierRules, ApprovalPayload } from "convex/shared/staffTypes";
import type { CouponRules } from "convex/shared/offers";
import type { CheckoutActions, OrderView, FinancialRows, FinancialStream } from "@/components/checkout/types";
import type { FixtureBooking, FixtureAppointment } from "./checkout-data";
import { checkoutSeed } from "./checkout-seed";
import { CATALOG } from "./checkout-data";
import { track } from "./checkout-act";
import { createTestConvex } from "./convex-client";

export type FixtureStaff = {
  role: "owner" | "manager" | "cashier";
  email: string;
  rules?: CashierRules;
};
type Options = {
  bookings?: Partial<FixtureBooking>[];
  appointments?: Partial<FixtureAppointment>[];
  appointmentRefunds?: Doc<"appointmentRefunds">[];
  financialHistory?: Partial<{ [K in FinancialStream]: FinancialRows[K][] }>;
  recordedRefunds?: (OrderView["refunds"][number] & {
    orderId: Id<"orders">;
  })[];
  staff?: FixtureStaff;
};
const CONVEX_MODULES = import.meta.glob("../../convex/**/*.ts");

/** DOM interaction tests use the registered backend implementation, never a money/business simulator.
 * Alias translation preserves readable old fixture identities; only the real database generates IDs.
 * This in-process harness is separate from the signed-JWT local-server browser acceptance suite.
 */
export async function createFixtureBackend(options: Options = {}) {
  const t = convexTest(schema, CONVEX_MODULES);
  const aliases = new Map<string, string>();
  const data = await t.run((ctx) => checkoutSeed(ctx, aliases));
  let staff: FixtureStaff = options.staff ?? {
    role: "owner",
    email: "preview@example.com",
  };
  const identity = () => ({
    emailVerified: true,
    email: staff.email,
    tokenIdentifier: `https://test.clerk.dev|${staff.email}`,
  });
  // A seed grants only this synthetic test identity. Production authorization code is unchanged.
  async function grant() {
    await t.run(async (ctx) => {
      const old = await ctx.db
        .query("staffGrants")
        .withIndex("by_email", (q) => q.eq("email", staff.email))
        .unique();
      const fields = {
        branchIds: staff.role === "owner" ? [] : [await seedTestBranch(ctx)],
        email: staff.email,
        tokenIdentifier: identity().tokenIdentifier,
        role: staff.role,
        revision: 1,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        updatedByEmail: "system:seed",
      };
      if (old) {
        if (
          old.role !== fields.role ||
          old.tokenIdentifier !== fields.tokenIdentifier
        )
          await ctx.db.patch(old._id, fields);
      } else await ctx.db.insert("staffGrants", fields);
      if (staff.rules) {
        const row = await ctx.db.query("cashierRules").first();
        if (row) await ctx.db.patch(row._id, staff.rules);
      }
    });
  }
  await grant();
  const translate = (value: unknown, reverse = false): unknown => {
    if (typeof value === "string")
      return reverse
        ? ([...aliases].find(([, id]) => id === value)?.[0] ?? value)
        : (aliases.get(value) ?? value);
    if (Array.isArray(value))
      return value.map((item) => translate(item, reverse));
    if (value && typeof value === "object")
      return Object.fromEntries(
        Object.entries(value).map(([key, v]) => [key, translate(v, reverse)]),
      );
    return value;
  };
  const query = async (name: string, args: Record<string, unknown>) => {
    const value = translate(await t.withIdentity(identity()).query(makeFunctionReference<"query">(name), translate(args) as Record<string, unknown>), true);
    if (name === "pos/catalog:recentCatalogRanking") return CATALOG.frequent;
    if (name === "pos/catalog:stableCatalog") return { ...(value as object), extras: CATALOG.extras };
    return value;
  };
  /** Any registered mutation as the current staff member, then every read again. */
  async function write(name: string, args: Record<string, unknown>) {
    const result = await t.withIdentity(identity()).mutation(makeFunctionReference<"mutation">(name), translate(args) as Record<string, unknown>);
    await convex.refresh();
    return translate(result, true);
  }
  const refundAttempts: Parameters<CheckoutActions["refundLine"]>[0][] = [];
  let loseRefund = false;
  // Checkout's writes by the names tests spy on (vi.spyOn(backend.useActions(), "addItem")).
  const refs = {
    noteCouponRefusal: api.marketing.report.noteCouponRefusal,
    discardOrder: api.pos.commands.discardOrder.discardOrder,
    restoreOrder: api.pos.commands.restoreOrder.restoreOrder,
    addAppointmentFee: api.pos.commands.addAppointmentFee.addAppointmentFee,
    openOrderFor: api.pos.commands.openOrderForLink.openOrderForLink,
    addItem: api.pos.commands.addItem.addItem,
    attach: api.pos.commands.attach.attach,
    updateLine: api.pos.commands.updateLine.updateLine,
    overrideLinePrice: api.pos.commands.overrideLinePrice.overrideLinePrice,
    removeLine: api.pos.commands.removeLine.removeLine,
    updateSourceLine: api.pos.commands.updateSourceLine.updateSourceLine,
    linkCustomer: api.pos.commands.linkCustomer.linkCustomer,
    unlinkCustomer: api.pos.commands.unlinkCustomer.unlinkCustomer,
    linkTripStay: api.pos.commands.linkTripStay.linkTripStay,
    clearOrder: api.pos.commands.clearOrder.clearOrder,
    settleOrder: api.pos.commands.settleOrder.settleOrder,
    amendOrderPayment: api.pos.commands.amendOrderPayment.amendOrderPayment,
    voidUnreceivedOrder: api.pos.commands.voidUnreceivedOrder.voidUnreceivedOrder,
    linkPaidLine: api.pos.commands.linkPaidLine.linkPaidLine,
    unlinkPaidLine: api.pos.commands.unlinkPaidLine.unlinkPaidLine,
    refundLine: api.pos.commands.refundLine.refundLine,
    resumeCustomerMerge: api.pos.customers.resumeCustomerMerge,
    voidOrder: api.pos.commands.voidOrder.voidOrder,
    applyOrderCoupon: api.pos.commands.applyOrderCoupon.applyOrderCoupon,
    removeOrderCoupon: api.pos.commands.removeOrderCoupon.removeOrderCoupon,
    recheckOrderCoupon: api.pos.commands.recheckOrderCoupon.recheckOrderCoupon,
    createCustomer: api.pos.customers.createCustomer,
    updateCustomer: api.pos.customers.updateCustomer,
    setCustomerArchived: api.pos.customers.setCustomerArchived,
    mergeCustomers: api.pos.customers.mergeCustomers,
    createOrder: api.pos.commands.createOrder.createOrder,
    createApproval: api.pos.staffApprovals.create,
    approveApproval: api.pos.staffApprovals.approve,
    rejectApproval: api.pos.staffApprovals.reject,
    cancelApproval: api.pos.staffApprovals.cancel,
  };
  const named = new Map(Object.entries(refs).map(([key, ref]) => [getFunctionName(ref), key as keyof typeof refs]));
  const actions = Object.fromEntries(
    Object.entries(refs).map(([key, ref]) => [
      key,
      (args: Record<string, unknown> = {}) =>
        track(
          (async () => {
            if (key === "refundLine") refundAttempts.push(args as Parameters<CheckoutActions["refundLine"]>[0]);
            const result = await write(getFunctionName(ref), args);
            if (key === "refundLine" && loseRefund) {
              loseRefund = false;
              throw new Error("Connection lost. Try again.");
            }
            return result;
          })(),
        ),
    ]),
  ) as unknown as CheckoutActions & { noteCouponRefusal: (args: FunctionArgs<typeof api.marketing.report.noteCouponRefusal>) => Promise<null> };
  // The components' writes go through the named actions, so a spy on one sees the call.
  const mutate = (name: string, args: Record<string, unknown>) => {
    const key = named.get(name);
    return key ? (actions[key] as (args: Record<string, unknown>) => Promise<unknown>)(args) : track(write(name, args));
  };
  const convex = createTestConvex({ query, mutation: mutate });
  // The commerce readers and returns desk are off unless a test sets them.
  const backend: typeof convex & { useActions: () => typeof actions } = { ...convex, useActions: () => actions };
  const imported = new Set<string>();
  async function importHistory() {
    await t.run(async (ctx) => {
      async function insert<T extends TableNames>(table: T, source: object) {
        const row = source as Record<string, unknown>;
        const alias = String(row._id);
        if (imported.has(alias)) return;
        const fields = Object.fromEntries(
          Object.entries(row).filter(
            ([key]) => !["_id", "_creationTime", "sourceType"].includes(key),
          ),
        );
        if (
          typeof fields.orderId === "string" &&
          !aliases.has(fields.orderId) &&
          !ctx.db.normalizeId("orders", fields.orderId)
        ) {
          aliases.set(
            fields.orderId,
            await ctx.db.insert("orders", {
              status: "draft",
              orderNumber: 1044,
              currency: "THB",
              itemCount: 0,
              total: 0,
              due: 0,
              hasItems: false,
              revision: 0,
              createdBy: "system:seed",
              createdAt: Date.now(),
              updatedAt: Date.now(),
            }),
          );
        }
        // A missing historical source still needs a genuine, now-deleted Convex ID.
        // Alias translation keeps the readable technical reference used by the browser assertions.
        for (const [field, owner] of [["customerId", "customers"], ["appointmentId", "appointments"], ["bookingId", "bookings"]] as const) {
          const reference = fields[field];
          if (typeof reference !== "string" || aliases.has(reference) || ctx.db.normalizeId(owner, reference)) continue;
          const sample = await ctx.db.query(owner).first();
          if (!sample) throw new Error(`Missing fixture source for ${owner}`);
          const contents = Object.fromEntries(Object.entries(sample).filter(([key]) => key !== "_id" && key !== "_creationTime"));
          const missingId = await ctx.db.insert(owner, contents as Parameters<typeof ctx.db.insert<typeof owner>>[1]);
          aliases.set(reference, missingId);
          await ctx.db.delete(missingId);
        }
        if (table === "bookingRefunds")
          Object.assign(fields, {
            netBefore: 0,
            netAfter: 0,
            idempotencyKey: alias,
            context: "credit",
            ...fields,
          });
        const id = await ctx.db.insert(
          table,
          translate(fields) as Parameters<typeof ctx.db.insert<T>>[1],
        );
        aliases.set(alias, id);
        imported.add(alias);
      }
      for (const row of options.financialHistory?.corrections ?? [])
        await insert("orderCorrections", row);
      for (const row of options.financialHistory?.audit ?? [])
        await insert("orderAudit", row);
      for (const row of options.financialHistory?.bookingRefunds ?? [])
        await insert("bookingRefunds", row);
      for (const row of [
        ...(options.appointmentRefunds ?? []),
        ...(options.financialHistory?.appointmentRefunds ?? []),
      ])
        await insert("appointmentRefunds", row);
      for (const row of options.recordedRefunds ?? [])
        await insert(
          row.sourceType === "appointment"
            ? "appointmentRefunds"
            : "bookingRefunds",
          row,
        );
    });
  }
  await importHistory();
  async function setAppointmentSnapshot(
    id: Id<"appointments">,
    patch: Partial<FixtureAppointment>,
  ) {
    await t.run(async (ctx) => {
      const row = await ctx.db.get(translate(id) as Id<"appointments">);
      if (!row) throw new Error("Missing fixture appointment");
      const old = data.appointments.find((row) => row.appointmentId === id);
      if (old) Object.assign(old, patch);
      const {
        price,
        start,
        status,
        revision,
        amountPaid,
        amountRefunded,
        paid,
      } = patch;
      await ctx.db.patch(row._id, {
        ...(price !== undefined ? { price } : {}),
        ...(start !== undefined
          ? {
              start,
              end: start + (row.end - row.start),
              blockedUntil: start + (row.blockedUntil - row.start),
            }
          : {}),
        ...(status ? { status } : {}),
        ...(revision !== undefined ? { revision } : {}),
        ...(amountPaid !== undefined ? { amountPaid } : {}),
        ...(amountRefunded !== undefined ? { amountRefunded } : {}),
        ...(paid !== undefined
          ? { paymentStatus: paid ? ("paid" as const) : ("unpaid" as const) }
          : {}),
      });
    });
    await importHistory();
    await convex.refresh();
  }
  async function setBookingSnapshot(
    id: Id<"bookings">,
    patch: Partial<FixtureBooking>,
  ) {
    await t.run(async (ctx) => {
      const row = await ctx.db.get(translate(id) as Id<"bookings">);
      if (!row) throw new Error("Missing fixture booking");
      if (patch.promotion) {
        const coupon = await ctx.db
          .query("coupons")
          .withIndex("by_code", (q) => q.eq("code", patch.promotion!.code))
          .unique();
        if (!coupon) throw new Error("Missing seeded coupon");
        const redemptionId = await ctx.db.insert("couponRedemptions", {
          couponId: coupon._id,
          couponVersion: coupon.currentVersion,
          code: coupon.code,
          bookingId: row._id,
          state: "consumed",
          discount: patch.promotion.discount,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        });
        await ctx.db.patch(row._id, {
          promotion: {
            couponId: coupon._id,
            couponVersion: coupon.currentVersion,
            redemptionId,
            ...patch.promotion,
          },
        });
      }
      await ctx.db.patch(row._id, {
        ...(patch.deposit !== undefined ? { amountPaid: patch.deposit } : {}),
        ...(patch.price !== undefined
          ? { total: patch.price, subtotal: patch.price }
          : {}),
        ...(patch.providerRefundWaived !== undefined
          ? { providerRefundWaived: patch.providerRefundWaived }
          : {}),
        ...(patch.checkoutInProgress !== undefined
          ? {
              stripeCheckoutExpiresAt: patch.checkoutInProgress
                ? Date.now() + 86400000
                : undefined,
              stripeCheckoutSessionId: patch.checkoutInProgress
                ? "cs_test_local_fixture"
                : undefined,
            }
          : {}),
        ...(patch.paid !== undefined
          ? {
              paymentStatus: patch.paid
                ? ("paid" as const)
                : ("pending" as const),
              amountPaid: patch.paid
                ? row.total
                : (patch.deposit ?? row.amountPaid),
            }
          : {}),
      });
    });
    await convex.refresh();
  }
  for (const patch of options.appointments ?? [])
    if (patch.appointmentId)
      await setAppointmentSnapshot(patch.appointmentId, patch);
  for (const patch of options.bookings ?? [])
    if (patch.id) await setBookingSnapshot(patch.id, patch);
  return Object.assign(backend, {
    setAppointmentSnapshot,
    setBookingSnapshot,
    /** Any registered query or mutation as the current staff member (the browser fixture's transport). */
    readFixtureQuery: query,
    runFixtureMutation: mutate,
    /** Test data: the D20 settings row (payments mode, checkout pause). */
    async setCommerceSettings(patch: { paymentsMode?: "direct" | "attempts"; paused?: boolean; revision?: number }) {
      await t.run(async (ctx) => {
        const { resolveCommerceSettings } = await import("../../convex/commerce/model");
        const row = await ctx.db.query("commerceSettings").withIndex("by_key", (q) => q.eq("key", "default")).unique();
        const current = row ?? { key: "default", ...resolveCommerceSettings(null) };
        const next = {
          ...current,
          ...(patch.paymentsMode ? { paymentsMode: patch.paymentsMode } : {}),
          ...(patch.revision !== undefined ? { revision: patch.revision } : {}),
          ...(patch.paused !== undefined ? { cutover: patch.paused ? { pausedAt: Date.now(), actor: "owner" } : undefined } : {}),
          // As setPaused: the first pause starts the cutover window, which an unpause keeps.
          ...(patch.paused ? { cutoverStartedAt: current.cutoverStartedAt ?? Date.now() } : {}),
          // Switched on as the manager's activate does: an activated cutover and a till to acknowledge.
          ...(patch.paymentsMode === "attempts" ? { cutover: { pausedAt: Date.now() - 60_000, activatedAt: Date.now(), actor: "owner", revision: patch.revision ?? 1 } } : {}),
        };
        if (patch.paymentsMode === "attempts" && !(await ctx.db.query("tills").withIndex("by_key", (q) => q.eq("key", "default")).unique())) {
          await ctx.db.insert("tills", { key: "default" });
        }
        const { _id, _creationTime, ...fields } = next as typeof next & { _id?: unknown; _creationTime?: unknown };
        void _creationTime;
        if (row) await ctx.db.replace(row._id, fields);
        else await ctx.db.insert("commerceSettings", fields);
        void _id;
      });
      await convex.refresh();
    },
    /** Test data rows for scenarios no registered writer creates yet (products before W3). */
    async insertFixtureRows(rows: { alias: string; table: TableNames; fields: Record<string, unknown> }[]) {
      await t.run(async (ctx) => {
        for (const row of rows) aliases.set(row.alias, await ctx.db.insert(row.table, translate(row.fields) as never));
      });
      await convex.refresh();
    },
    async patchFixtureRow(table: TableNames, id: string, patch: Record<string, unknown>) {
      await t.run((ctx) => ctx.db.patch(translate(id) as Id<typeof table>, translate(patch) as never));
      await convex.refresh();
    },
    async fixtureRows(table: TableNames) {
      return translate(await t.run((ctx) => ctx.db.query(table).take(50)), true) as Record<string, unknown>[];
    },
    async setCouponSnapshot(code: string, patch: Partial<CouponRules>) {
      await t.run(async (ctx) => {
        const coupon = await ctx.db
          .query("coupons")
          .withIndex("by_code", (q) => q.eq("code", code))
          .unique();
        if (!coupon) throw new Error("Missing fixture coupon");
        const { used, discountGranted, status, ...rules } = patch;
        if (
          used !== undefined ||
          discountGranted !== undefined ||
          status !== undefined
        )
          await ctx.db.patch(coupon._id, {
            ...(status !== undefined ? { status } : {}),
            ...(used !== undefined ? { used } : {}),
            ...(discountGranted !== undefined ? { discountGranted } : {}),
          });
        const version = await ctx.db
          .query("couponVersions")
          .withIndex("by_coupon_and_version", (q) =>
            q.eq("couponId", coupon._id).eq("version", coupon.currentVersion),
          )
          .unique();
        if (version) await ctx.db.patch(version._id, rules);
      });
      await convex.refresh();
    },
    async appointmentSnapshot(id: Id<"appointments">) {
      const row = await t.run((ctx) =>
        ctx.db.get(translate(id) as Id<"appointments">),
      );
      return row
        ? {
            ...data.appointments.find((row) => row.appointmentId === id),
            price: row.price,
            status: row.status,
            paid: row.paymentStatus === "paid",
            amountPaid: row.amountPaid,
            amountRefunded: row.amountRefunded,
          }
        : undefined;
    },
    async setStaff(next: FixtureStaff) {
      staff = next;
      await grant();
      await convex.refresh();
    },
    async seedApproval(request: {
      orderId: Id<"orders">;
      payload: ApprovalPayload;
      reason: string;
      requesterEmail: string;
      createdAt?: number;
    }) {
      const before = staff;
      await this.setStaff({ role: "cashier", email: request.requesterEmail });
      try {
        return await actions.createApproval({
          orderId: request.orderId,
          payload: request.payload,
          reason: request.reason,
        });
      } finally {
        await this.setStaff(before);
      }
    },
    refundAttempts: () => refundAttempts,
    async recordedRefunds() {
      return translate(
        await t.run((ctx) => ctx.db.query("orderRefunds").take(100)),
        true,
      ) as Doc<"orderRefunds">[];
    },
    loseNextRefundResponse: () => {
      loseRefund = true;
    },
    async refundFromAnotherTill(lineName: string, satang: number) {
      const orders = await t.run((ctx) =>
        ctx.db.query("orders").order("desc").take(20),
      );
      const order = orders.find((row) => row.status === "paid");
      if (!order) throw new Error("No paid order");
      const view = await t
        .withIdentity(identity())
        .query(api.pos.orders.getOrder, { orderId: order._id });
      const line = view?.lines.find((row) => row.name === lineName);
      if (!line) throw new Error("No paid line");
      await actions.refundLine({
        orderId: order._id,
        lineId: line._id,
        amount: satang,
        method: "cash",
        reason: "Other till",
        idempotencyKey: crypto.randomUUID(),
        currency: order.currency,
      });
    },
  });
}

export type CheckoutFixture = Awaited<ReturnType<typeof createFixtureBackend>>;
