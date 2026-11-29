// @vitest-environment happy-dom
import { act, createElement, Fragment, StrictMode, useEffect, useLayoutEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { OrderId } from "@/components/checkout/backend";
import { PAYER_LOADING, useOrderWrites, type SalePayer } from "@/components/checkout/useOrderWrites";

const A = "order-a" as OrderId;
const B = "order-b" as OrderId;
let root: Root;
let writes: ReturnType<typeof useOrderWrites>;
let visible: OrderId | null;
let banner: string;
let earlierBanner: string;
let setBanner: (message: string) => void;

function Harness({ initial, payer }: { initial: OrderId | null; payer?: SalePayer }) {
  const [id, setId] = useState(initial);
  const [error, setError] = useState("");
  const [earlierError, setEarlierError] = useState("");
  const current = useOrderWrites(id, setId, setError, setEarlierError, payer);
  useEffect(() => {
    writes = current;
    visible = id;
    banner = error;
    earlierBanner = earlierError;
    setBanner = setError;
  }, [current, id, error, earlierError]);
  return createElement("p", { role: "alert" }, error);
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}
const show = (initial: OrderId | null) => act(async () => root.render(createElement(Harness, { initial })));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

it.each([A, null])("reports a late failed write from sale %s as belonging to the previous order", async (initial) => {
  await show(initial);
  const pending = deferred<{ orderId: OrderId }>();
  let running!: Promise<boolean>;
  await act(async () => { running = writes.run(() => pending.promise); });
  await act(async () => writes.switchTo(B));
  await act(async () => { pending.reject(new Error("Earlier sale failed")); await running; });
  expect(visible).toBe(B);
  expect(banner).toBe("");
  expect(earlierBanner).toBe("A change on the previous order did not save: Earlier sale failed");
  await expect(running).resolves.toBe(false);
});

it("does not let an old queued write clear the current order's error, but still writes its original sale", async () => {
  await show(null);
  const first = deferred<{ orderId: OrderId }>();
  const queued = vi.fn(async (id: OrderId | undefined) => ({ orderId: id! }));
  let one!: Promise<boolean>;
  let two!: Promise<boolean>;
  await act(async () => {
    one = writes.run(() => first.promise);
    two = writes.run(queued);
  });
  await act(async () => { writes.switchTo(B); setBanner("Current order needs attention"); });
  await act(async () => { first.resolve({ orderId: A }); await Promise.all([one, two]); });
  expect(queued).toHaveBeenCalledWith(A, {});
  expect(visible).toBe(B);
  expect(banner).toBe("Current order needs attention");
});

it("keeps a queued retry on the original new sale after creation fails and another order opens", async () => {
  await show(null);
  const first = deferred<{ orderId: OrderId }>();
  const retry = vi.fn(async (id: OrderId | undefined) => { expect(id).toBeUndefined(); return { orderId: A }; });
  const next = vi.fn(async (id: OrderId | undefined) => ({ orderId: id! }));
  let one!: Promise<boolean>;
  let two!: Promise<boolean>;
  let three!: Promise<boolean>;
  await act(async () => {
    one = writes.run(() => first.promise);
    two = writes.run(retry);
    three = writes.run(next);
  });
  await act(async () => { writes.switchTo(B); setBanner("B error"); });
  await act(async () => { first.reject(new Error("Creation failed")); await Promise.all([one, two, three]); });
  expect(retry).toHaveBeenCalledOnce();
  expect(next).toHaveBeenCalledWith(A, {});
  expect(visible).toBe(B);
  expect(banner).toBe("B error");
  expect(earlierBanner).toBe("A change on the previous order did not save: Creation failed");
});

it("still reports and clears errors for writes on the visible sale", async () => {
  await show(A);
  await act(async () => { await writes.run(async () => { throw new Error("Try this order again"); }); });
  expect(banner).toBe("Try this order again");
  await act(async () => { await writes.run(async () => null); });
  expect(banner).toBe("");
});

it('moves a previous-order failure to that order’s own banner when recalled', async () => {
  await show(A);
  const pending = deferred<void>();
  let running!: Promise<boolean>;
  await act(async () => { running = writes.run(() => pending.promise); });
  await act(async () => writes.switchTo(B));
  await act(async () => { pending.reject(new Error('A needs retry')); await running; });
  expect(earlierBanner).toContain('previous order');
  await act(async () => writes.switchTo(A));
  expect(earlierBanner).toBe('');
  expect(banner).toBe('A needs retry');
  await act(async () => { await writes.run(async () => null); });
  expect(banner).toBe('');
});

it('shows a late failure as the recalled order’s own error if it is already back on screen', async () => {
  await show(A);
  const pending = deferred<void>();
  let running!: Promise<boolean>;
  await act(async () => { running = writes.run(() => pending.promise); });
  await act(async () => writes.switchTo(B));
  await act(async () => writes.switchTo(A));
  await act(async () => { pending.reject(new Error('Recalled order failed')); await running; });
  expect(earlierBanner).toBe('');
  expect(banner).toBe('Recalled order failed');
});

it("refuses a write that would start the order while its payer is still loading, as from an open dialog", async () => {
  await act(async () => root.render(createElement(Harness, { initial: null, payer: { key: "k17customer01", loading: true } })));
  const task = vi.fn(async () => ({ orderId: A }));
  let result!: boolean;
  await act(async () => { result = await writes.run(task); });
  expect(result).toBe(false);
  expect(task).not.toHaveBeenCalled();
  expect(visible).toBeNull();
  expect(banner).toBe(PAYER_LOADING);
  // Once known, the payer travels with the next write that starts the order.
  await act(async () => root.render(createElement(Harness, { initial: null, payer: { key: "k17customer01", customerId: "k17customer01" as never, loading: false } })));
  await act(async () => { result = await writes.run(task); });
  expect(task).toHaveBeenCalledWith(undefined, { customerId: "k17customer01" });
});

it("keeps one sale identity: reselecting the current order or this sale's own new order keeps it, anything else starts a new sale", async () => {
  let saleIds: number[] = [];
  function Ids({ initial }: { initial: OrderId | null }) {
    const [id, setId] = useState(initial);
    const current = useOrderWrites(id, setId, () => {});
    useEffect(() => { writes = current; visible = id; saleIds.push(current.saleId); setBanner = () => setId(B); }, [current, id]);
    return null;
  }
  await act(async () => root.render(createElement(StrictMode, null, createElement(Ids, { initial: null }))));
  const start = writes.saleId;
  // This sale's own write creates the order: same sale.
  await act(async () => { await writes.run(async () => ({ orderId: A })); });
  expect(visible).toBe(A);
  expect(writes.saleId).toBe(start);
  // Reselecting it while a write is pending keeps the sale, so the late completion still runs.
  const pending = deferred<null>();
  const then = vi.fn();
  let running!: Promise<boolean>;
  await act(async () => { running = writes.run(() => pending.promise, then); });
  await act(async () => writes.switchTo(A));
  expect(writes.saleId).toBe(start);
  await act(async () => { pending.resolve(null); await running; });
  expect(then).toHaveBeenCalledOnce();
  // The order changing from outside (history, a link) is a new sale.
  await act(async () => setBanner(""));
  expect(visible).toBe(B);
  expect(writes.saleId).toBe(start + 1);
  saleIds = [];
});

it("carries the payer on a tap made the moment loading ends, before any passive effect runs", async () => {
  // A sibling's layout effect runs after the hook's layout effect and before every passive effect:
  // exactly the window a tap can land in after the loaded payer is painted.
  const shared: { run?: ReturnType<typeof useOrderWrites>["run"] } = {};
  const sent: unknown[] = [];
  function Owner({ payer }: { payer: SalePayer }) {
    const [id, setId] = useState<OrderId | null>(null);
    const current = useOrderWrites(id, setId, () => {}, undefined, payer);
    useLayoutEffect(() => { shared.run = current.run; });
    return null;
  }
  function Tapper({ loaded }: { loaded: boolean }) {
    useLayoutEffect(() => {
      if (loaded) void shared.run!(async (_orderId, payerArgs) => { sent.push(payerArgs); return null; });
    }, [loaded]);
    return null;
  }
  const show = (payer: SalePayer) => act(async () => root.render(createElement(StrictMode, null, createElement(Fragment, null,
    createElement(Owner, { payer }), createElement(Tapper, { loaded: !payer.loading })))));
  await show({ key: "k17customer01", loading: true });
  await show({ key: "k17customer01", customerId: "k17customer01" as never, loading: false });
  expect(sent[0]).toEqual({ customerId: "k17customer01" });
});

it("starts a new sale on New order even with no order yet, so a late save doesn't bring staff back", async () => {
  await show(null);
  const pending = deferred<{ orderId: OrderId }>();
  let running!: Promise<boolean>;
  const before = writes.saleId;
  await act(async () => { running = writes.run(() => pending.promise); });
  await act(async () => writes.switchTo(null));
  expect(writes.saleId).toBe(before + 1);
  await act(async () => { pending.resolve({ orderId: A }); await running; });
  // The draft got its item (the write finished); the screen stays on the new empty sale.
  await expect(running).resolves.toBe(true);
  expect(visible).toBeNull();
});
