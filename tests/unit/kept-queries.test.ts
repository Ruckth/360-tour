// @vitest-environment happy-dom
import { ConvexProvider, ConvexReactClient, usePaginatedQuery, useQuery } from "convex/react";
import { makeFunctionReference, type PaginationOptions, type PaginationResult } from "convex/server";
import { act, Component, createElement, useEffect, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { firstPage } from "@/shared/convex/first-page";
import { KEEP_LIMIT, KEEP_MS, KeptQueriesProvider, useAskAlongside, useAskBeforePage, useKeptAnswers, useKeptPaginatedQuery, useKeptQuery, useKeptQueryStatus, type AskEarly } from "@/shared/convex/kept-queries";
import { SharedPagesClient } from "@/shared/convex/shared-pages";

/*
 * Convex's own client on a pretend socket: what these check is the messages it sends (one subscription, or a new
 * one) and what a page draws first, neither of which a stand-in client would prove.
 */
const get = makeFunctionReference<"query", { day: string }, string>("desk:get");
const list = makeFunctionReference<"query", { day: string; paginationOpts: PaginationOptions }, PaginationResult<string>>("desk:list");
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
  answer(day: string, result: { value: unknown } | { errorMessage: string }) {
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
const answer = (day: string, value: unknown) => act(async () => PretendSocket.last.answer(day, { value }));
const days = () => [...PretendSocket.last.live().values()];
const adds = () => PretendSocket.last.changes().filter((change) => change.type === "Add");
/** The server's answer to one question, by its number: `answer` takes the oldest that is open for the day. */
const update = (queryId: number, result: { value: unknown } | { errorMessage: string }) => act(async () => PretendSocket.last.transition([
  { type: "value" in result ? "QueryUpdated" : "QueryFailed", queryId, ...result, logLines: [], journal: null },
]));

function Page({ day }: { day: string }) {
  drawn.push(useKeptQuery(get, { day }) ?? "loading");
  return null;
}
function StatusPage({ day }: { day: string }) {
  const read = useKeptQueryStatus(get, { day });
  drawn.push(read.data ?? read.status);
  return null;
}
const show = (page: ReactNode, session = "mint", off = false, scope = "") => act(async () => root.render(
  createElement(ConvexProvider, { client }, session ? createElement(KeptQueriesProvider, { key: session, off, scope }, page) : null),
));
function ListPage({ day }: { day: string }) {
  const { results, status } = useKeptPaginatedQuery(list, { day }, { initialNumItems: 10 });
  drawn.push(status === "LoadingFirstPage" ? "loading" : results.join());
  return null;
}
const page = (...items: string[]) => ({ page: items, isDone: false, continueCursor: "next" });
let ask: ReturnType<typeof useAskBeforePage>, answers: ReturnType<typeof useKeptAnswers<string>>;
function Frame({ children }: { children?: ReactNode }) {
  const early = useAskBeforePage(), kept = useKeptAnswers<string>("report");
  useEffect(() => { ask = early; answers = kept; });
  return children;
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  drawn = [];
  client = new SharedPagesClient("https://desk.convex.cloud", { webSocketConstructor: PretendSocket as never, logger: false });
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

it("drops everything when the person's rights or the branch change, also what the closing page would leave", async () => {
  await show(createElement(Page, { key: "a", day: "24 Dec" }), "mint", false, "owner north");
  await settle();
  await answer("24 Dec", "2 arriving");
  await show(createElement(Page, { key: "b", day: "25 Dec" }), "mint", false, "owner north");
  await settle();
  await answer("25 Dec", "1 arriving");
  expect(days()).toEqual(["24 Dec", "25 Dec"]);
  await show(null, "mint", false, "owner south");
  expect(days()).toEqual([]);
  await settle();
  drawn = [];
  await show(createElement(Page, { day: "24 Dec" }), "mint", false, "owner south");
  expect(drawn[0]).toBe("loading");
});

it("keeps no more than its limit, and lets the oldest go first", async () => {
  for (let day = 0; day <= KEEP_LIMIT + 1; day++) {
    await show(createElement(Page, { key: day, day: String(day) }));
    await settle();
    await answer(String(day), "none");
  }
  await show(null);
  expect(days()).toHaveLength(KEEP_LIMIT);
  expect(days()).not.toContain("1");
  expect(days()).toContain("2");
});

it("keeps a page that is opened and left again two minutes from the last time", async () => {
  await show(createElement(Page, { day: "24 Dec" }));
  await settle();
  await answer("24 Dec", "2 arriving");
  for (let visit = 0; visit < 3; visit++) {
    await show(null);
    await settle(KEEP_MS - 1000);
    await show(createElement(Page, { day: "24 Dec" }));
  }
  await show(null);
  await settle(KEEP_MS - 1000);
  expect(days()).toEqual(["24 Dec"]);
  expect(PretendSocket.last.changes()).toHaveLength(1);
  await settle(2000);
  expect(days()).toEqual([]);
});

it("shows a paged list's first page at once on return", async () => {
  await show(createElement(ListPage, { day: "24 Dec" }));
  await settle();
  await answer("24 Dec", page("Ann", "Bo"));
  expect(drawn.at(-1)).toBe("Ann,Bo");
  await show(null);
  await settle(KEEP_MS / 2);
  drawn = [];
  await show(createElement(ListPage, { day: "24 Dec" }));
  expect(drawn[0]).toBe("Ann,Bo");
  expect(PretendSocket.last.changes()).toHaveLength(1);
});

it("starts a paged list again when its place in the data is gone", async () => {
  await show(createElement(ListPage, { day: "24 Dec" }));
  await settle();
  await act(async () => PretendSocket.last.answer("24 Dec", { errorMessage: "InvalidCursor: the data moved" }));
  await settle();
  expect(drawn.at(-1)).toBe("loading");
  // A question of its own: the first one has only the old error to give.
  expect(adds()).toHaveLength(2);
  await update(adds()[1]!.queryId, { value: page("Cy") });
  expect(drawn.at(-1)).toBe("Cy");
});

/*
 * What a list on screen does when the server fails or refuses it. The same steps on Convex's own client, which is how
 * the app's must behave.
 */
class Caught extends Component<{ children?: ReactNode }, { error?: Error }> {
  override state: { error?: Error } = {};
  static getDerivedStateFromError(error: Error) { return { error }; }
  override render() {
    if (!this.state.error) return this.props.children;
    drawn.push(`failed: ${this.state.error.message}`);
    return null;
  }
}
let more: (count: number) => void;
function PlainList({ day }: { day: string }) {
  const { results, status, loadMore } = usePaginatedQuery(list, { day }, { initialNumItems: 10 });
  useEffect(() => { more = loadMore; });
  drawn.push(`${status}: ${results.join()}`);
  return null;
}
for (const [name, Client] of [["Convex's client", ConvexReactClient], ["the app's client", SharedPagesClient]] as const) {
  const open = async (key = "first") => {
    await act(async () => root.render(createElement(ConvexProvider, { client }, createElement(Caught, { key }, createElement(PlainList, { day: "24 Dec" })))));
    await settle();
  };
  const start = async () => {
    client = new Client("https://desk.convex.cloud", { webSocketConstructor: PretendSocket as never, logger: false });
    await open();
  };
  it(`${name}: a list the server refuses says so, and trying again asks again`, async () => {
    await start();
    await update(adds()[0]!.queryId, { errorMessage: "No access" });
    expect(drawn.at(-1)).toContain("No access");
    await open("again");
    expect(drawn.at(-1)).toBe("LoadingFirstPage: ");
    expect(adds()).toHaveLength(2);
    await update(adds()[1]!.queryId, { value: page("Ann") });
    expect(drawn.at(-1)).toBe("CanLoadMore: Ann");
  });
  it(`${name}: a list on screen whose next answer fails says so`, async () => {
    await start();
    await update(adds()[0]!.queryId, { value: page("Ann") });
    await update(adds()[0]!.queryId, { errorMessage: "Too many rows" });
    expect(drawn.at(-1)).toContain("Too many rows");
  });
  it(`${name}: "Load more" that fails says so`, async () => {
    await start();
    await update(adds()[0]!.queryId, { value: page("Ann") });
    await act(async () => more(10));
    await settle();
    await update(adds()[1]!.queryId, { errorMessage: "Too many rows" });
    expect(drawn.at(-1)).toContain("Too many rows");
  });
}

it("remembers how a list was asked only while it is on screen", async () => {
  const asked = (client as unknown as { asked: Map<string, unknown> }).asked;
  for (const day of ["22 Dec", "23 Dec", "24 Dec"]) {
    await show(createElement(ListPage, { day }));
    await settle();
    await answer(day, page(day));
  }
  expect(asked.size).toBe(1);
  await show(null);
  expect(asked.size).toBe(0);
});

it("asks early for the page about to open, once, and lets go when nobody comes", async () => {
  await show(createElement(Frame));
  await act(async () => { ask()(get, { day: "24 Dec" }); ask()(get, { day: "24 Dec" }); ask()(list, firstPage({ day: "25 Dec" }, 10)); });
  await settle();
  await answer("24 Dec", "2 arriving");
  await answer("25 Dec", page("Ann"));
  await show(createElement(Frame, null, createElement(Page, { day: "24 Dec" }), createElement(ListPage, { day: "25 Dec" })));
  expect(drawn.slice(0, 2)).toEqual(["2 arriving", "Ann"]);
  expect(PretendSocket.last.changes()).toHaveLength(2);
  await show(createElement(Frame));
  await act(async () => ask()(get, { day: "26 Dec" }));
  await settle(20_000);
  expect(days()).toEqual(["24 Dec", "25 Dec"]);
});

it("asks nothing early while it is off or after sign-out, and never throws for a refusal", async () => {
  const before = PretendSocket.last;
  await show(createElement(Frame), "mint", true);
  await act(async () => ask()(get, { day: "24 Dec" }));
  await settle();
  // The client doesn't even connect.
  expect(PretendSocket.last).toBe(before);
  await show(createElement(Frame));
  const left = ask;
  await act(async () => ask()(get, { day: "24 Dec" }));
  await settle();
  await act(async () => PretendSocket.last.answer("24 Dec", { errorMessage: "No access" }));
  expect(days()).toEqual([]);
  await show(null, "");
  await act(async () => left()(get, { day: "25 Dec" }));
  expect(days()).toEqual([]);
});

it("keeps the last six reports for the same person only", async () => {
  await show(createElement(Frame));
  for (let week = 1; week <= 7; week++) answers.set(`week ${week}`, `report ${week}`);
  expect(answers.get("week 1")).toBeUndefined();
  expect(answers.get("week 7")).toBe("report 7");
  await settle(31 * 60_000);
  expect(answers.get("week 7")).toBeUndefined();
  answers.set("week 7", "report 7");
  await show(createElement(Frame), "mint", false, "fewer rights");
  expect(answers.get("week 7")).toBeUndefined();
  answers.set("week 7", "report 7");
  await show(createElement(Frame), "nok");
  expect(answers.get("week 7")).toBeUndefined();
});

/** A page that may only draw its part once it hears whose it is, and asks for that part beside the question. */
const askPart = (early: AskEarly) => early(get, { day: "part" });
function GatedPage() {
  const mine = useQuery(get, { day: "mine?" });
  useAskAlongside(askPart);
  return mine === "yes" ? createElement(TryAgain, null, createElement(PlainPage, { day: "part" })) : null;
}
function PlainPage({ day }: { day: string }) {
  drawn.push(useQuery(get, { day }) ?? "loading");
  return null;
}
class TryAgain extends Component<{ children?: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static last: TryAgain;
  static getDerivedStateFromError = () => ({ failed: true });
  componentDidMount() { TryAgain.last = this; }
  render() { return this.state.failed ? null : this.props.children; }
}
const showPlain = (page: ReactNode) => act(async () => root.render(createElement(ConvexProvider, { client }, page)));

it("asks for a part beside the question that opens it, without a provider, and once: the part draws with the answer", async () => {
  await showPlain(createElement(GatedPage));
  await settle();
  expect(days().sort()).toEqual(["mine?", "part"]);
  await answer("part", "฿12,000");
  expect(drawn).toEqual([]);
  await answer("mine?", "yes");
  expect(new Set(drawn)).toEqual(new Set(["฿12,000"]));
  expect(adds()).toHaveLength(2);
  // The part keeps it from there on, and with the page everything goes.
  await settle(KEEP_MS + 1);
  await answer("part", "฿13,000");
  expect(drawn.at(-1)).toBe("฿13,000");
  await showPlain(null);
  expect(days()).toEqual([]);
});

it("lets a part the server refuses go: the part asks anew, says it failed, and trying again asks once more", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  await showPlain(createElement(GatedPage));
  await settle();
  await act(async () => PretendSocket.last.answer("part", { errorMessage: "Not yours" }));
  expect(days()).toEqual(["mine?"]);
  await settle();
  await answer("mine?", "yes");
  await settle();
  expect(days().sort()).toEqual(["mine?", "part"]);
  await act(async () => PretendSocket.last.answer("part", { errorMessage: "Not yours" }));
  expect(TryAgain.last.state.failed).toBe(true);
  await settle();
  await act(async () => TryAgain.last.setState({ failed: false }));
  await settle();
  await answer("part", "฿12,000");
  expect(drawn.at(-1)).toBe("฿12,000");
});
