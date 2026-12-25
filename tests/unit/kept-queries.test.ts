// @vitest-environment happy-dom
import { ConvexProvider, ConvexReactClient } from "convex/react";
import { makeFunctionReference } from "convex/server";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { KEEP_MS, KeptQueriesProvider, useKeptQuery, useKeptQueryStatus } from "@/shared/convex/kept-queries";

/*
 * Convex's own client on a pretend socket: what these check is the messages it sends (one subscription, or a new
 * one) and what a page draws first, neither of which a stand-in client would prove.
 */
const get = makeFunctionReference<"query", { day: string }, string>("desk:get");
type Change = { type: "Add" | "Remove"; queryId: number; args?: unknown[] };
type Sent = { type: string; newVersion?: number; modifications?: Change[] };

const ts = (n: number) => {
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64LE(BigInt(n));
  return bytes.toString("base64");
};

class PretendSocket {
  static last: PretendSocket;
  readyState = 1;
  sent: Sent[] = [];
  version = { querySet: 0, identity: 0, ts: ts(0) };
  clock = 0;
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  onclose?: (event: { code: number; reason: string }) => void;
  // Without the server's regular pings the client takes the line for dead and connects again.
  ping = setInterval(() => this.onmessage?.({ data: JSON.stringify({ type: "Ping" }) }), 10_000);
  constructor() {
    PretendSocket.last = this;
    setTimeout(() => this.onopen?.(), 0);
  }
  send(data: string) {
    const message = JSON.parse(data) as Sent;
    this.sent.push(message);
    const removed = (message.modifications ?? []).filter((change) => change.type === "Remove");
    if (removed.length) setTimeout(() => this.transition(removed.map(({ queryId }) => ({ type: "QueryRemoved", queryId }))), 0);
  }
  close() {
    clearInterval(this.ping);
    setTimeout(() => this.onclose?.({ code: 1000, reason: "" }), 0);
  }
  changes() {
    return this.sent.flatMap((message) => message.modifications ?? []);
  }
  /** What the server is still asked to keep current, oldest first. */
  live() {
    const open = new Map<number, string>();
    for (const change of this.changes()) {
      if (change.type === "Add") open.set(change.queryId, (change.args![0] as { day: string }).day);
      else open.delete(change.queryId);
    }
    return open;
  }
  answer(day: string, result: { value: string } | { errorMessage: string }) {
    const [queryId] = [...this.live()].find(([, asked]) => asked === day)!;
    this.transition([{ type: "value" in result ? "QueryUpdated" : "QueryFailed", queryId, ...result, logLines: [], journal: null }]);
  }
  transition(modifications: object[]) {
    const querySet = this.sent.reduce((newest, message) => message.newVersion ?? newest, 0);
    const endVersion = { querySet, identity: 0, ts: ts(++this.clock) };
    this.onmessage?.({ data: JSON.stringify({ type: "Transition", startVersion: this.version, endVersion, modifications }) });
    this.version = endVersion;
  }
}

let client: ConvexReactClient;
let root: Root;
let drawn: string[];
const settle = (ms = 1) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const answer = (day: string, value: string) => act(async () => PretendSocket.last.answer(day, { value }));
const days = () => [...PretendSocket.last.live().values()];

function Page({ day }: { day: string }) {
  drawn.push(useKeptQuery(get, { day }) ?? "loading");
  return null;
}
function StatusPage({ day }: { day: string }) {
  const read = useKeptQueryStatus(get, { day });
  drawn.push(read.data ?? read.status);
  return null;
}
const show = (page: ReactNode, session = "mint", off = false) => act(async () => root.render(
  createElement(ConvexProvider, { client }, session ? createElement(KeptQueriesProvider, { key: session, off }, page) : null),
));

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  drawn = [];
  client = new ConvexReactClient("https://desk.convex.cloud", { webSocketConstructor: PretendSocket as never, logger: false });
  root = createRoot(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  const closed = client.close();
  await vi.advanceTimersByTimeAsync(1);
  await closed;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("draws a page's current data at once on return, on the same subscription", async () => {
  await show(createElement(Page, { day: "24 Dec" }));
  await settle();
  await answer("24 Dec", "2 arriving");
  await show(null);
  await settle(KEEP_MS / 2);
  // A booking came in while the page was closed.
  await answer("24 Dec", "3 arriving");
  drawn = [];
  await show(createElement(Page, { day: "24 Dec" }));
  await settle();
  expect(drawn[0]).toBe("3 arriving");
  expect(drawn).not.toContain("loading");
  expect(PretendSocket.last.changes()).toHaveLength(1);
});

it("lets go after two minutes, so a later return asks again", async () => {
  await show(createElement(Page, { day: "24 Dec" }));
  await settle();
  await answer("24 Dec", "2 arriving");
  await show(null);
  await settle(KEEP_MS - 10);
  expect(days()).toEqual(["24 Dec"]);
  await settle(20);
  expect(days()).toEqual([]);
  drawn = [];
  await show(createElement(Page, { day: "24 Dec" }));
  expect(drawn[0]).toBe("loading");
});

it("drops everything at sign-out, whether a page was open or already closed", async () => {
  await show(createElement(Page, { key: "a", day: "24 Dec" }));
  await settle();
  await answer("24 Dec", "2 arriving");
  await show(createElement(Page, { key: "b", day: "25 Dec" }));
  await settle();
  await answer("25 Dec", "1 arriving");
  expect(days()).toEqual(["24 Dec", "25 Dec"]);
  await show(null, "");
  expect(days()).toEqual([]);
  await settle();
  // The next person on this tablet starts from nothing.
  drawn = [];
  await show(createElement(Page, { day: "24 Dec" }), "nok");
  expect(drawn[0]).toBe("loading");
});

it("drops everything when another person's session replaces this one", async () => {
  await show(createElement(Page, { day: "24 Dec" }));
  await settle();
  await answer("24 Dec", "2 arriving");
  await show(null);
  expect(days()).toEqual(["24 Dec"]);
  await show(null, "nok");
  expect(days()).toEqual([]);
});

it("holds nothing while it is off, so nothing is drawn from before a new day or the end of a treatment", async () => {
  await show(createElement(Page, { day: "24 Dec" }), "mint", true);
  await settle();
  await answer("24 Dec", "Alice at 10:00");
  await show(null, "mint", true);
  expect(days()).toEqual([]);
  await settle();
  // No change in the database says their time with the customer is over: the return asks the server.
  drawn = [];
  await show(createElement(Page, { day: "24 Dec" }), "mint", true);
  expect(drawn[0]).toBe("loading");
});

it("drops what it held as soon as it is switched off", async () => {
  await show(createElement(Page, { day: "24 Dec" }));
  await settle();
  await answer("24 Dec", "Alice at 10:00");
  await show(null);
  expect(days()).toEqual(["24 Dec"]);
  await show(null, "mint", true);
  expect(days()).toEqual([]);
});

it("keeps only the last read, not the months or searches passed on the way", async () => {
  for (const day of ["22 Dec", "23 Dec", "24 Dec"]) {
    await show(createElement(Page, { day }));
    await settle();
    await answer(day, day);
  }
  await show(null);
  expect(days()).toEqual(["24 Dec"]);
});

it("does not keep a failed read, so trying again asks again", async () => {
  await show(createElement(StatusPage, { day: "24 Dec" }));
  await settle();
  await act(async () => PretendSocket.last.answer("24 Dec", { errorMessage: "Too many appointments" }));
  expect(drawn.at(-1)).toBe("error");
  await show(null);
  expect(days()).toEqual([]);

  // Nor one that fails while it is kept.
  await show(createElement(StatusPage, { day: "25 Dec" }));
  await settle();
  await answer("25 Dec", "1 arriving");
  await show(null);
  await act(async () => PretendSocket.last.answer("25 Dec", { errorMessage: "No access" }));
  expect(days()).toEqual([]);
});

it("is a plain read without a provider", async () => {
  const bare = (page: ReactNode) => act(async () => root.render(createElement(ConvexProvider, { client }, page)));
  await bare(createElement(Page, { day: "24 Dec" }));
  await settle();
  await answer("24 Dec", "2 arriving");
  expect(drawn.at(-1)).toBe("2 arriving");
  await bare(null);
  expect(days()).toEqual([]);
});
