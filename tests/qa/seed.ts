import type { Browser } from "@playwright/test";
import { api } from "../../convex/_generated/api";
import { addDaysIso } from "../../convex/shared/dates";
import { resortTodayIso } from "../../convex/shared/time";
import { localBackend } from "../e2e/backend";
import { authStatePath } from "./personas";

/** Prepare each repeat through the real APIs, in a separate context from the recorded page. */
async function seedAs(browser: Browser, persona: "owner" | "cashier") {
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

export async function seedStay(browser: Browser, desk: "cashier" | "owner", repeat: number) {
  const owner = await seedAs(browser, "owner");
  const guestName = `QA ${desk} ${crypto.randomUUID().slice(0, 8)}`;
  const today = resortTodayIso();
  // Cash settlement can confirm a stay and hold its dates, so cashier repeats use separate nights.
  const checkIn = desk === "owner" ? today : addDaysIso(today, 21 + repeat);
  return {
    guestName,
    bookingId: await owner.mutation(api.bookings.commands.createBooking.createBooking, {
      propertySlug: desk === "owner" ? "garden-suite" : "pool-villa",
      guestName, guestPhone: "+66812345678", checkIn, checkOut: addDaysIso(checkIn, 1), guests: 1,
      notifyGuest: false,
    }),
  };
}

export async function seedRefundApproval(browser: Browser, repeat: number) {
  const cashier = await seedAs(browser, "cashier");
  const catalog = await cashier.query(api.pos.catalog.stableCatalog, {});
  const service = catalog.services[0];
  if (!service) throw new Error("The local seed must provide a checkout service");
  const { orderId, lineId } = await cashier.mutation(api.pos.commands.addItem.addItem, {
    item: { kind: "service", serviceId: service._id },
  });
  const view = await cashier.query(api.pos.orders.getOrder, { orderId });
  if (!view) throw new Error("The seeded refund order could not be read");
  await cashier.mutation(api.pos.commands.settleOrder.settleOrder, {
    orderId, expectedRevision: view.order.revision, expectedDue: view.totals.due,
    tenders: [{ method: "cash", amount: view.totals.due }], idempotencyKey: crypto.randomUUID(),
  });
  // Requests expire after five minutes. Open this repeat's request just before the manager reviews it.
  const reason = `Persona QA cash refund ${repeat + 1}`;
  await cashier.mutation(api.pos.staffApprovals.create, {
    orderId, reason,
    payload: { kind: "refund", lineId, amountSatang: view.totals.due, currency: "THB", method: "cash", idempotencyKey: crypto.randomUUID(), reason },
  });
  return { orderId, reason };
}
