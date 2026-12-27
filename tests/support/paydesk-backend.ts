/// <reference types="vite/client" />
import { seedTestBranch } from '../../convex/testing/staff.test-support';
import { convexTest } from "convex-test";
import { resolveCommerceSettings } from "../../convex/commerce/model";
import { makeFunctionReference, type FunctionArgs, type FunctionReference, type FunctionReturnType } from "convex/server";
import schema from "../../convex/schema";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { deviceKey, randomKey } from "@/components/checkout/pay-desk";
import { track } from "./checkout-act";
import { createTestConvex } from "./convex-client";

/*
 * The pay desk on the real backend, in process: the registered Convex functions over a convex-test
 * database (tests/support/convex-client.ts), read and written through the checkout's own hooks
 * (convex/react). Settings rows are test data; every payment step crosses a
 * registered function. `loseNext(name)` drops one answer after the write commits, like a dropped
 * connection.
 */

type Role = "manager" | "cashier";
export async function createPayDeskBackend(options: { role?: Role; email?: string; newDevice?: boolean } = {}) {
  const t = convexTest(schema, import.meta.glob("../../convex/**/*.ts"));
  let staff = { role: options.role ?? "manager", email: options.email ?? "ploy@example.com" };
  const identity = () => ({ emailVerified: true, email: staff.email, tokenIdentifier: `https://test.clerk.dev|${staff.email}` });
  async function grant() {
    await t.run(async (ctx) => {
      const old = await ctx.db.query("staffGrants").withIndex("by_email", (q) => q.eq("email", staff.email)).unique();
      const fields = { branchIds: [await seedTestBranch(ctx)], email: staff.email, tokenIdentifier: identity().tokenIdentifier, role: staff.role, revision: 1, createdAt: Date.now(), updatedAt: Date.now(), updatedByEmail: "system:seed" };
      if (old) await ctx.db.patch(old._id, fields);
      else await ctx.db.insert("staffGrants", fields);
    });
  }
  await grant();
  await t.run((ctx) => ctx.db.insert("commerceSettings", { key: "default", ...resolveCommerceSettings(null) }));

  const lose = new Set<string>();
  const first = new Map<string, (args: unknown) => Promise<unknown>>();
  const calls: { name: string; args: unknown }[] = [];
  const convex = createTestConvex({
    query: (name, args) => t.withIdentity(identity()).query(makeFunctionReference<"query">(name), args),
    mutation: (name, args) => track((async () => {
      const other = first.get(name);
      if (other) { first.delete(name); await other(args); }
      calls.push({ name, args });
      const result = await t.withIdentity(identity()).mutation(makeFunctionReference<"mutation">(name), args);
      await convex.refresh();
      if (lose.delete(name)) throw new Error("Connection lost");
      return result;
    })()),
  });
  const refresh = convex.refresh;
  /** A browser's till, as opening Checkout on it makes one (this browser's by default). */
  async function acknowledgedTill(key = deviceKey()) {
    const { tillId } = await t.withIdentity(identity()).mutation(api.commerce.tills.acknowledge, { deviceKey: key });
    return tillId;
  }
  // This browser took payment here before, unless the page opens on a new device.
  if (!options.newDevice) localStorage.setItem("checkout.tillId", await acknowledgedTill());

  const as = () => t.withIdentity(identity());
  return Object.assign(convex, {
    t,
    calls,
    refresh,
    /** The next answer from this function (e.g. "pos/commands/recordPaymentLeg:recordPaymentLeg") is lost after it commits. */
    loseNext: (name: string) => { lose.add(name); },
    /**
     * Another tab on this till sends the same call just before this panel's next one (a race):
     * `send` receives the panel's arguments and runs before them, without refreshing this page.
     */
    sendFirst: (name: string, send: (args: unknown) => Promise<unknown>) => { first.set(name, send); },
    /** As the same staff member, without refreshing this page's reads. */
    rawMutation: <F extends FunctionReference<"mutation">>(ref: F, args: FunctionArgs<F>) =>
      t.withIdentity(identity()).mutation(ref as FunctionReference<"mutation">, args as Record<string, unknown>) as Promise<FunctionReturnType<F>>,
    async order(items: { name: string; price: number }[]) {
      let orderId: Id<"orders"> | undefined;
      for (const item of items) ({ orderId } = await as().mutation(api.pos.commands.addItem.addItem, { orderId, item: { kind: "extra", ...item } }));
      await refresh();
      return orderId!;
    },
    async setStaff(next: { role: Role; email: string }) {
      staff = next;
      await grant();
      await refresh();
    },
    /** Another till's request on the same database, as its own staff member. */
    otherTill(email: string) {
      return {
        mutation: async <F extends FunctionReference<"mutation">>(ref: F, args: FunctionArgs<F>) => {
          const result = await t.withIdentity({ emailVerified: true, email, tokenIdentifier: `https://test.clerk.dev|${email}` })
            .mutation(ref as FunctionReference<"mutation">, args as Record<string, unknown>);
          await refresh();
          return result as FunctionReturnType<F>;
        },
      };
    },
    async attempts() {
      return t.run((ctx) => ctx.db.query("paymentAttempts").take(20));
    },
    async payments() {
      return t.run((ctx) => ctx.db.query("orderPayments").take(20));
    },
    /** Another browser's till: its tab and the load it starts attempts under. */
    async otherAcknowledgedTill() {
      const key = randomKey();
      const tillId = await acknowledgedTill(key);
      return { tillId, tabKey: randomKey(), load: { tillId, deviceKey: key } };
    },
    async tills() {
      return t.run((ctx) => ctx.db.query("tills").take(5));
    },
    async orderDoc(orderId: Id<"orders">) {
      return t.run((ctx) => ctx.db.get(orderId));
    },
  });
}
