import { getFunctionName, type FunctionArgs, type FunctionReference, type FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import { useMutation, useQuery } from "convex/react";
import type { CheckoutBackend } from "@/components/checkout/backend";
import { cutoverAccess, payDeskCommerce, type PayDeskTransport } from "@/components/checkout/pay-desk-backend";
import type { createFixtureBackend as createServerBackend } from "../support/checkout-backend";
import { notifyFixtureStore, registerFixtureBackend } from "./convex-mock";
type ServerBackend = Awaited<ReturnType<typeof createServerBackend>>;
async function post<T>(body: unknown): Promise<T> {
  const response = await fetch("/__checkout-fixture", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) {
    if (result.data !== undefined) throw new ConvexError(result.data);
    throw new Error(result.message);
  }
  return result.value;
}
export async function createFixtureBackend(
  options: Parameters<typeof createServerBackend>[0] = {},
  /** Keep the same database across page reloads (tab-scoped), for reload and resume checks. */
  reuse?: { key: string },
) {
  const kept = reuse ? sessionStorage.getItem(reuse.key) : null;
  const session = kept ?? await post<string>({ kind: "create", options });
  if (reuse) sessionStorage.setItem(reuse.key, session);
  const call = <T>(method: string, args: unknown[]) =>
    post<T>({ kind: "call", session, method, args });
  type Q = FunctionReference<"query">;
  // Every read the page made, answered from the fixture database and read again after each write.
  const cache = new Map<string, { name: string; args: Record<string, unknown>; value: unknown; error?: unknown }>();
  async function load(entry: NonNullable<ReturnType<typeof cache.get>>) {
    try {
      entry.value = await call("readFixtureQuery", [entry.name, entry.args]);
      entry.error = undefined;
    } catch (e) {
      // No connection (fetch failed): keep the last answer, as the live client does while offline.
      if (e instanceof TypeError) return;
      entry.error = e;
    }
  }
  async function refresh() {
    await Promise.all([...cache.values()].map(load));
    notifyFixtureStore();
  }
  // The next answer from these functions is lost after it commits; another tab sends these first.
  const lost = new Set<string>();
  const first = new Set<string>();
  /** Any write the page sends, run on the fixture database (by name, so its spies and lost answers apply), then every read again. */
  async function send(name: string, args: Record<string, unknown>) {
    // Another tab on this till sent the identical call a moment earlier (a race).
    if (first.delete(name)) await call("runFixtureMutation", [name, args]);
    try {
      return await call("runFixtureMutation", [name, args]);
    } finally {
      await refresh();
      if (lost.delete(name)) throw new Error("Connection lost");
    }
  }
  // A page write a fixture holds or watches before it is sent (intercept).
  const intercepts = new Map<string, (args: Record<string, unknown>, next: (args: Record<string, unknown>) => Promise<unknown>) => Promise<unknown>>();
  const write = (name: string, args: Record<string, unknown>) => {
    const intercept = intercepts.get(name);
    return intercept ? intercept(args, (next) => send(name, next)) : send(name, args);
  };
  registerFixtureBackend({
    // Checkout's own reads and writes; the page's other functions keep their fixture answers.
    handles: (name) => /^(pos\/|commerce\/(paymentCutover|settings):)/.test(name) || name === "settings/settings:publicProfile" || name === "marketing/report:noteCouponRefusal",
    read(name, args) {
      const key = JSON.stringify([name, args]);
      let entry = cache.get(key);
      if (!entry) {
        entry = { name, args, value: undefined };
        cache.set(key, entry);
        void load(entry).then(notifyFixtureStore);
      }
      if (entry.error) throw entry.error;
      return entry.value;
    },
    write,
  });
  /** Checkout's writes by their short names (addItem, settleOrder…), for seeding; the page's own writes go through convex/react. */
  const actions = new Proxy({}, {
    get: (_, key) => async (args: unknown) => {
      const result = await call(`action:${String(key)}`, [args]);
      await refresh();
      return result;
    },
  }) as ReturnType<ServerBackend["useActions"]>;
  // The pay desk over the same database, wired as the live checkout wires it.
  const payTransport: PayDeskTransport = { useMutation, useQuery: useQuery as PayDeskTransport["useQuery"] };
  const backend: CheckoutBackend = { commerce: payDeskCommerce(payTransport, cutoverAccess(payTransport)) };
  return Object.assign(backend, {
    /** True when this page reopened an existing fixture database (a reload). */
    reused: kept !== null,
    async setCommerceSettings(patch: Parameters<ServerBackend["setCommerceSettings"]>[0]) {
      await call("setCommerceSettings", [patch]);
      await refresh();
    },
    readFixtureQuery: <Ref extends Q>(ref: Ref, args: FunctionArgs<Ref>) =>
      call<FunctionReturnType<Ref>>("readFixtureQuery", [getFunctionName(ref), args]),
    runFixtureMutation: async (...args: Parameters<ServerBackend["runFixtureMutation"]>) => {
      const result = await call("runFixtureMutation", args);
      await refresh();
      return result;
    },
    useActions: () => actions,
    insertFixtureRows: async (...args: Parameters<ServerBackend["insertFixtureRows"]>) => { await call("insertFixtureRows", args); await refresh(); },
    patchFixtureRow: async (...args: Parameters<ServerBackend["patchFixtureRow"]>) => { await call("patchFixtureRow", args); await refresh(); },
    fixtureRows: (...args: Parameters<ServerBackend["fixtureRows"]>) => call<Record<string, unknown>[]>("fixtureRows", args),
    /** The page's next writes to this function go through `intercept`, which sends them on with `next`. */
    intercept<Ref extends FunctionReference<"mutation">>(
      ref: Ref,
      intercept: (args: FunctionArgs<Ref>, next: (args: FunctionArgs<Ref>) => Promise<FunctionReturnType<Ref>>) => Promise<FunctionReturnType<Ref>>,
    ) {
      intercepts.set(getFunctionName(ref), intercept as never);
    },
    /** The next answer from this function is lost after it commits, like a dropped connection. */
    loseNextAnswer: (name: string) => { lost.add(name); },
    /** Another tab on this till sends the panel's next call to this function just before it does. */
    raceNextCall: (name: string) => { first.add(name); },
    async setStaff(next: Parameters<ServerBackend["setStaff"]>[0]) {
      await call("setStaff", [next]);
      await refresh();
    },
    seedApproval: async (...args: Parameters<ServerBackend["seedApproval"]>) => {
      const result = await call<Awaited<ReturnType<ServerBackend["seedApproval"]>>>("seedApproval", args);
      await refresh();
      return result;
    },
    setCouponSnapshot: (
      ...args: Parameters<ServerBackend["setCouponSnapshot"]>
    ) => call("setCouponSnapshot", args),
    setAppointmentSnapshot: (
      ...args: Parameters<ServerBackend["setAppointmentSnapshot"]>
    ) => call("setAppointmentSnapshot", args),
    recordedRefunds: () =>
      call<Awaited<ReturnType<ServerBackend["recordedRefunds"]>>>(
        "recordedRefunds",
        [],
      ),
    refundAttempts: () =>
      call<ReturnType<ServerBackend["refundAttempts"]>>("refundAttempts", []),
    loseNextRefundResponse: () => call("loseNextRefundResponse", []),
    async refundFromAnotherTill(lineName: string, satang: number) {
      // Keep the local view stale until the spec explicitly refreshes it (setStaff).
      // This lets refund-cap tests exercise the server after an unseen payment at another till.
      await call("refundFromAnotherTill", [lineName, satang]);
    },
  });
}
