import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Browser } from "@playwright/test";
import type { ConvexHttpClient } from "convex/browser";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { addDaysIso } from "../../convex/shared/dates";
import { resortTodayIso } from "../../convex/shared/time";
import { localBackend, localBackendAs } from "../e2e/backend";
import { authStatePath, privateDirectory } from "./personas";

const SEED_DEVICE_KEY = "persona-qa-seed-device";

type SeedRole = "owner" | "cashier";
const directClients: Partial<Record<SeedRole, ConvexHttpClient>> = {};

/** Prepare each repeat through the real APIs, preferring direct local admin-scoped auth to avoid launching extra browsers. */
async function seedAs(browser: Browser, persona: SeedRole): Promise<ConvexHttpClient> {
  const cached = directClients[persona];
  if (cached) return cached;
  const direct = localBackendAs(persona === "owner" ? "OWNER" : "CASHIER");
  if (direct) {
    directClients[persona] = direct;
    return direct;
  }
  const client = localBackend();
  const context = await browser.newContext({ storageState: authStatePath(persona) });
  try {
    const page = await context.newPage();
    await page.goto(new URL("/admin/checkout", process.env.E2E_BASE_URL).href);
    await page.waitForFunction(() => Boolean(window.Clerk?.session));
    const token = await page.evaluate(() => window.Clerk.session!.getToken({ template: "convex" }));
    if (!token) throw new Error(`No Convex token for the QA ${persona} seed`);
    client.setAuth(token);
    return client;
  } finally {
    await context.close();
  }
}

const registry = () => path.join(privateDirectory(), "seeded-orders.json");
const readOrders = async () => JSON.parse(await readFile(registry(), "utf8").catch(() => "[]")) as Id<"orders">[];
const writeOrders = (orders: Id<"orders">[]) => writeFile(registry(), JSON.stringify(orders), { mode: 0o600 });

/**
 * Undo earlier repeats before the next one, so every repeat sees the same baseline even if an
 * earlier repeat failed halfway or lost a response:
 * - stays are found by their "QA " guest name, so an unregistered stay is still cancelled;
 * - orders are registered the moment they exist; their pending requests are cancelled and an
 *   unpaid order is discarded.
 */
async function resetSeeded(browser: Browser) {
  const owner = await seedAs(browser, "owner");
  const [bookings, orders] = await Promise.all([
    owner.query(api.bookings.admin.searchBookings, { query: "QA" }),
    readOrders(),
  ]);
  const cancelStays = Promise.all(
    bookings
      .filter((booking) => booking.guestName.startsWith("QA ") && booking.status !== "cancelled")
      .map((booking) =>
        owner.mutation(api.bookings.commands.cancelStay.cancelStay, {
          bookingId: booking._id, expectedRevision: booking.revision, reason: "Persona QA reset", notifyGuest: false,
        }),
      ),
  );
  const resetOrders = orders.length
    ? (async () => {
        const cashier = await seedAs(browser, "cashier");
        // A seed that failed mid-payment leaves an order the backend refuses to discard. Each repeat
        // seeds a new order, so drop the list either way rather than retrying it in every repeat.
        await Promise.allSettled(
          orders.map(async (orderId) => {
            // Already approved or expired requests return their status unchanged.
            const [requests, view] = await Promise.all([
              cashier.query(api.pos.staffApprovals.forOrder, { orderId }),
              cashier.query(api.pos.orders.getOrder, { orderId }),
            ]);
            await Promise.all(
              requests
                .filter((request) => request.status === "pending")
                .map((request) => cashier.mutation(api.pos.staffApprovals.cancel, { requestId: request._id })),
            );
            if (view?.order.status === "draft" && view.lines.length) {
              await cashier.mutation(api.pos.commands.discardOrder.discardOrder, {
                orderId, expectedRevision: view.order.revision, idempotencyKey: crypto.randomUUID(), reason: "Persona QA reset",
              });
            }
          }),
        );
        await writeOrders([]);
      })()
    : Promise.resolve();
  await Promise.all([cancelStays, resetOrders]);
}

export async function seedStay(browser: Browser, desk: "cashier" | "owner", repeat: number) {
  await resetSeeded(browser);
  const owner = await seedAs(browser, "owner");
  const guestName = `QA ${desk} ${crypto.randomUUID().slice(0, 8)}`;
  const today = resortTodayIso();
  // Cash settlement can confirm a stay and hold its dates, so cashier repeats use separate nights.
  const checkIn = desk === "owner" ? today : addDaysIso(today, 21 + repeat);
  const bookingId = await owner.mutation(api.bookings.commands.createBooking.createBooking, {
    propertySlug: desk === "owner" ? "garden-suite" : "pool-villa",
    guestName, guestPhone: "+66812345678", checkIn, checkOut: addDaysIso(checkIn, 1), guests: 1,
    notifyGuest: false,
  });
  return { guestName, bookingId };
}

type CheckoutSeedMeta = {
  serviceId: Id<"services">;
  attempts?: { tillId: Id<"tills">; loadedRevision: number };
};
let cachedCheckoutMeta: CheckoutSeedMeta | undefined;

async function checkoutSeedMeta(cashier: ConvexHttpClient): Promise<CheckoutSeedMeta> {
  if (cachedCheckoutMeta) return cachedCheckoutMeta;
  const [catalog, access] = await Promise.all([
    cashier.query(api.pos.catalog.stableCatalog, {}),
    cashier.query(api.commerce.settings.getAccess, { deviceKey: SEED_DEVICE_KEY }),
  ]);
  const service = catalog.services[0];
  if (!service) throw new Error("The local seed must provide a checkout service");
  let attempts: CheckoutSeedMeta["attempts"];
  if (access.paymentsMode === "attempts") {
    const loadedRevision = access.cutoverRevision ?? 0;
    const { tillId } = await cashier.mutation(api.commerce.paymentCutover.acknowledge, {
      deviceKey: SEED_DEVICE_KEY, loadedMode: "attempts", loadedRevision,
    });
    attempts = { tillId, loadedRevision };
  }
  cachedCheckoutMeta = { serviceId: service._id, attempts };
  return cachedCheckoutMeta;
}

export async function seedRefundApproval(browser: Browser, repeat: number) {
  const cashier = await seedAs(browser, "cashier");
  const [, meta] = await Promise.all([resetSeeded(browser), checkoutSeedMeta(cashier)]);
  const { orderId, lineId } = await cashier.mutation(api.pos.commands.addItem.addItem, {
    item: { kind: "service", serviceId: meta.serviceId },
  });
  const [, view] = await Promise.all([
    writeOrders([...(await readOrders()), orderId]),
    cashier.query(api.pos.orders.getOrder, { orderId }),
  ]);
  if (!view) throw new Error("The seeded refund order could not be read");
  if (meta.attempts) {
    const { tillId, loadedRevision } = meta.attempts;
    const tabKey = `persona-qa-seed-${crypto.randomUUID()}`;
    const load = { tillId, deviceKey: SEED_DEVICE_KEY, loadedMode: "attempts" as const, loadedRevision };
    const started = await cashier.mutation(api.pos.commands.startPaymentAttempt.startPaymentAttempt, {
      orderId, tillId, tabKey, load, clientKey: crypto.randomUUID(),
      expectedRevision: view.order.revision, expectedDue: view.totals.due,
      businessDate: resortTodayIso(), customers: [], vouchers: [],
      legs: [{ key: "cash-1", method: "cash", amount: view.totals.due }],
    });
    if (started.status !== "ready") throw new Error(`Could not start QA payment attempt (${started.status})`);
    const attempt = { attemptId: started.attempt.attemptId, ownerRevision: started.attempt.ownerRevision, tillId, tabKey };
    const armed = await cashier.mutation(api.pos.commands.armPaymentLeg.armPaymentLeg, { ...attempt, load, legKey: "cash-1" });
    if (armed.status !== "instruct") throw new Error(`Could not arm QA cash leg (${armed.status})`);
    await cashier.mutation(api.pos.commands.recordPaymentLeg.recordPaymentLeg, {
      ...attempt, legKey: "cash-1", outcome: "taken", received: view.totals.due,
    });
    const settled = await cashier.mutation(api.pos.commands.settleOrder.settlePaymentAttempt, attempt);
    if (settled.status !== "settled") throw new Error(`Could not settle QA payment attempt (${settled.status})`);
  } else {
    await cashier.mutation(api.pos.commands.settleOrder.settleOrder, {
      orderId, expectedRevision: view.order.revision, expectedDue: view.totals.due,
      tenders: [{ method: "cash", amount: view.totals.due }], idempotencyKey: crypto.randomUUID(),
    });
  }
  // Requests expire after five minutes. Open this repeat's request just before the manager reviews it.
  const reason = `Persona QA cash refund ${repeat + 1}`;
  await cashier.mutation(api.pos.staffApprovals.create, {
    orderId, reason,
    payload: { kind: "refund", lineId, amountSatang: view.totals.due, currency: "THB", method: "cash", idempotencyKey: crypto.randomUUID(), reason },
  });
  return { orderId, reason };
}
