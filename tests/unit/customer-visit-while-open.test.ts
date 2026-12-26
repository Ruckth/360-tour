// @vitest-environment happy-dom
import { act, createElement, useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { ConvexError } from "convex/values";
import { getFunctionName, type FunctionReference } from "convex/server";
import type { Id } from "convex/_generated/dataModel";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import WhileOpen from "@/components/admin/customer-visit/page/WhileOpen";
import { usePageData } from "@/components/admin/customer-visit/page/use-page-data";
import { useNoteDraft } from "@/components/admin/customer-visit/massage/pieces/note-draft";
import { unsent } from "@/components/admin/customer-visit/files/unsent";

/**
 * Someone without "open any customer" sees a customer only while they have a visit today. The open page asks
 * again when that ends, on a new day and on coming back. Before the end it knows of, it stays shown meanwhile;
 * from that end on, by the time counted since the last answer, it shows nothing until the server answered.
 */
type Answer = { data?: unknown; error?: Error };
const server = vi.hoisted(() => ({
  /** Every different question about "until when". */
  asked: [] as string[], answered: new Map<string, unknown>(), listeners: new Set<() => void>(), version: 0,
  /** What the server says now; undefined while the answer is on its way. */
  now: (() => undefined) as () => unknown,
  pages: new Set<string>(),
  /** What today's list keeps ready of a visit (list/parts/use-ready), by what it was asked with. */
  kept: new Map<string, unknown>(),
}));
vi.mock("convex/react", async (original) => {
  const client = { watchQuery: (_query: unknown, args: unknown) => ({ localQueryResult: () => server.kept.get(JSON.stringify(args)) }) };
  return { ...await original<typeof import("convex/react")>(), useConvex: () => client };
});
vi.mock("@/shared/convex/use-query-status", async () => {
  const { useSyncExternalStore } = await import("react");
  return { useQueryStatus: (query: FunctionReference<"query">, args: Record<string, unknown> | "skip"): Answer => {
    useSyncExternalStore((listener) => { server.listeners.add(listener); return () => server.listeners.delete(listener); }, () => server.version);
    if (args === "skip") return {};
    const key = JSON.stringify(args);
    if (getFunctionName(query) !== "visits/access:until") { server.pages.add(key); return { data: PAGE }; }
    if (!server.asked.includes(key)) server.asked.push(key);
    if (!server.answered.has(key)) { const answer = server.now(); if (answer) server.answered.set(key, answer); }
    return (server.answered.get(key) ?? {}) as Answer;
  } };
});

const customerId = "example" as Id<"customers">;
const PAGE = { visit: { key: "a_1", customerId, booking: "2026-12-23 s" }, customer: { name: "Example guest" }, visits: [] };
const at = (time: string) => Date.parse(`2026-12-${time}:00+07:00`);
const open = (until: number | null) => () => ({ data: { now: Date.now(), until, customerId } });
const refused = () => ({ error: new ConvexError({ code: "customer_unavailable", message: "This customer isn't open to you." }) });
const released = vi.fn();

function Notes() {
  const [draft, setDraft] = useNoteDraft("a_1", customerId);
  return createElement("button", { onClick: () => setDraft({ base: 0, quick: [], text: "Typed words", warn: false }) }, draft?.text ?? "No note");
}
function Panel() {
  useEffect(() => () => released(), []);
  return createPortal(createElement("div", { id: "photo" }, "Open photo"), document.body);
}
function Page({ panel }: { panel: boolean }) {
  const page = usePageData(customerId, "a_1");
  return createElement("section", null, page.data?.customer?.name, createElement("input", { "aria-label": "Answer" }), createElement(Notes), panel ? createElement(Panel) : null);
}
/** `children` is a required prop, so it is given as one (react/no-children-prop). */
const page = (everyone: boolean, children: ReactNode) => createElement(WhileOpen, Object.assign({ customerId, visit: "a_1", everyone }, { children }));
let container: HTMLElement, root: Root;
const mount = async (everyone = false, panel = true, inside: ReactNode = createElement(Page, { panel })) => {
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  await act(async () => root.render(page(everyone, inside)));
};
/** What a person can see: nothing under something hidden. */
const seen = () => [...document.body.children].filter((node) => !(node as HTMLElement).hidden).map((node) => {
  const copy = node.cloneNode(true) as HTMLElement;
  copy.querySelectorAll("[data-covered]").forEach((hidden) => hidden.remove());
  return copy.textContent;
}).join(" ");
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const answer = (say: () => unknown) => act(async () => { server.now = say; server.version++; server.listeners.forEach((listener) => listener()); });
const comeBack = () => act(async () => { window.dispatchEvent(new Event("focus")); });
const field = () => container.querySelector("input")!;
/** Past the end of access that `open(at("24T00:00"))` named, asked with no answer. */
const lapse = async () => { server.now = () => undefined; await pass(121_000); };

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ now: at("23T23:58") });
  Object.assign(server, { asked: [], answered: new Map(), version: 0, now: open(at("24T00:00")), pages: new Set(), kept: new Map() });
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  released.mockClear();
  vi.useRealTimers(); vi.unstubAllGlobals();
});

it("a first no is the page's to say, but takes away what was kept ready from before the end", async () => {
  server.now = refused;
  await mount();
  expect(seen()).toContain("Example guest");
  await act(async () => root.unmount());
  server.kept.set(JSON.stringify({ customerId, visit: "a_1", seenOn: "2026-12-23" }), PAGE);
  await mount();
  expect(seen()).not.toContain("Example guest");
  expect(seen()).toContain("isn't open to you any more");
});

it("at midnight nothing of the customer shows until the server answered, and after a no all of it is gone", async () => {
  const forget = vi.spyOn(unsent, "forget");
  await mount();
  expect(seen()).toBe("Example guestNo note Open photo");
  await act(async () => container.querySelector("button")!.click());
  server.now = () => undefined;
  await pass(119_000);
  expect(seen()).toContain("Example guestTyped words");
  await pass(2_000);
  expect(seen()).toBe("One moment…");
  expect(released).not.toHaveBeenCalled();
  await answer(refused);
  expect(document.body.textContent).toBe("This customer isn't open to you any more.You can open customers who have a visit today. What you typed or photographed here and didn't save can't be saved now.Back to customers");
  expect(released).toHaveBeenCalled();
  expect(forget).toHaveBeenCalledWith(customerId);
  // The note that was being written shows to nobody afterwards.
  await act(async () => root.unmount());
  server.now = open(at("25T00:00"));
  await mount();
  expect(seen()).toContain("No note");
});

it("a treatment still running: 12 hours after its start, by the server's clock, though this device's is an hour behind", async () => {
  vi.setSystemTime(at("24T09:55"));
  server.now = () => ({ data: { now: at("24T10:55"), until: at("24T11:00"), customerId } });
  await mount();
  await pass(4 * 60_000);
  expect(seen()).toContain("Example guest");
  server.now = refused;
  await pass(61_000);
  expect(document.body.textContent).not.toContain("Example guest");
});

it("back before the end with no connection, after the camera or a file picker: still shown, and asked in the background", async () => {
  await mount();
  field().value = "Half an answer";
  server.now = () => undefined;
  await comeBack();
  expect(server.asked).toHaveLength(2);
  expect(seen()).toBe("Example guestNo note Open photo");
  expect(container.querySelector("[data-covered]")).toBeNull();
  // A check that fails changes nothing while the end is still ahead.
  server.now = () => ({ error: new Error("Server Error") });
  await comeBack();
  expect(seen()).toBe("Example guestNo note Open photo");
  expect(field().value).toBe("Half an answer");
});

it("back after the end: hidden before any answer, and what was typed and opened is there again after a yes", async () => {
  await mount();
  field().value = "Half an answer";
  field().focus();
  // Asleep over midnight: no timer ran, only the clock moved.
  server.now = () => undefined;
  vi.setSystemTime(at("24T00:05"));
  await comeBack();
  expect(seen()).toBe("One moment…");
  expect(container.querySelector("[data-covered]")!.hasAttribute("inert")).toBe(true);
  await answer(open(at("25T00:00")));
  expect(seen()).toBe("Example guestNo note Open photo");
  expect(field().value).toBe("Half an answer");
  await pass(50);
  expect(document.activeElement).toBe(field());
  expect(released).not.toHaveBeenCalled();
});

it("a no while it is still shown takes it all away", async () => {
  await mount();
  server.now = refused;
  await comeBack();
  expect(document.body.textContent).toContain("This customer isn't open to you any more.");
  expect(document.body.textContent).not.toContain("Example guest");
  expect(released).toHaveBeenCalled();
});

it("a clock set back while the page is open lengthens nothing: it hides and asks at once", async () => {
  vi.setSystemTime(at("24T10:58") + 30_000);
  server.now = () => ({ data: { now: Date.now(), until: at("24T11:00"), customerId } });
  await mount();
  await pass(30_000);
  server.now = () => undefined;
  vi.setSystemTime(Date.now() - 10 * 60_000);
  await pass(20_000);
  expect(seen()).toBe("One moment…");
  expect(server.asked.length).toBeGreaterThan(1);
  await pass(121_000);
  expect(seen()).toBe("One moment…");
});

it("an answer that took its time lengthens nothing: the end counts from when it was asked", async () => {
  vi.setSystemTime(at("24T10:58") + 30_000);
  server.now = open(at("24T11:00"));
  await mount();
  await pass(30_000);
  // Asked at 10:59; the answer of then arrives 35 seconds later.
  const slow = open(at("24T11:00"))();
  server.now = () => undefined;
  await comeBack();
  await pass(35_000);
  await answer(() => slow);
  expect(seen()).toContain("Example guest");
  server.now = () => undefined;
  await pass(26_000);
  expect(seen()).toBe("One moment…");
});

it("one that comes by itself later is new, and counts from then", async () => {
  vi.setSystemTime(at("24T10:00"));
  server.now = open(at("24T11:00"));
  await mount();
  await pass(30 * 60_000);
  // The start was corrected: open half an hour longer.
  server.answered.set(server.asked[0], open(at("24T11:30"))());
  await answer(() => undefined);
  await pass(59 * 60_000);
  expect(seen()).toContain("Example guest");
  await pass(61_000);
  expect(seen()).toBe("One moment…");
});

it("a panel that opens while it is hidden stays hidden too", async () => {
  await mount(false, false);
  await lapse();
  await act(async () => root.render(page(false, createElement(Page, { panel: true }))));
  await pass(10);
  expect(seen()).toBe("One moment…");
  await answer(open(at("25T00:00")));
  expect(seen()).toContain("Open photo");
});

it("on a device handed to the customer the staff's own way back stays", async () => {
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  const code = document.body.appendChild(document.createElement("div"));
  code.textContent = "Staff code";
  await act(async () => root.render(createElement(WhileOpen, Object.assign({ customerId, visit: "a_1", everyone: false, panels: false }, { children: "The form" }))));
  server.now = () => undefined;
  await comeBack();
  expect(seen()).toBe("The form Staff code");
  await lapse();
  expect(seen()).toBe("One moment… Staff code");
});

it("a tablet that slept asks when it wakes, without any event", async () => {
  vi.setSystemTime(at("23T20:00"));
  await mount();
  await pass(30_000);
  // The visit was cancelled meanwhile; the end it knew is still far off.
  server.now = refused;
  vi.setSystemTime(at("23T22:00"));
  await pass(20_000);
  expect(document.body.textContent).not.toContain("Example guest");
});

it("asks once when it opens and once when a new day starts, not over and over", async () => {
  vi.setSystemTime(at("23T22:00"));
  await mount();
  await pass(110 * 60_000);
  expect(server.asked).toHaveLength(1);
  server.now = open(at("25T00:00"));
  await pass(20 * 60_000);
  expect(server.asked.length).toBeLessThanOrEqual(3);
  expect(seen()).toContain("Example guest");
  // The page itself is read for the new day.
  expect([...server.pages].map((key) => (JSON.parse(key) as { seenOn: string }).seenOn)).toEqual(["2026-12-23", "2026-12-24"]);
});

it("at the end with no answer it hides and offers to try again; nothing is thrown away", async () => {
  await mount();
  field().value = "Half an answer";
  server.now = () => ({ error: new Error("Server Error") });
  await pass(121_000);
  expect(seen()).toBe("Couldn't check if this is still open to you.Try again");
  server.now = open(at("25T00:00"));
  await act(async () => [...container.querySelectorAll("button")].find((button) => button.textContent === "Try again")!.click());
  expect(seen()).toContain("Example guest");
  expect(field().value).toBe("Half an answer");
});

it("a first no is the page's own to say", async () => {
  server.now = refused;
  await mount(false, false, "The page's own words");
  expect(seen()).toBe("The page's own words");
});

it("someone who may open any customer is never asked about, and nothing ever hides", async () => {
  await mount(true);
  const name = container.querySelector("section");
  await comeBack();
  await pass(5 * 60_000);
  expect(server.asked).toEqual([]);
  expect(container.querySelector("section")).toBe(name);
  expect(seen()).toBe("Example guestNo note Open photo");
});
