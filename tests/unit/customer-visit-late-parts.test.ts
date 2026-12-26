// @vitest-environment happy-dom
import { act, createElement, type ComponentType, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inspectArchitecture } from "../../scripts/lib/architecture.mjs";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { unsent } from "@/components/admin/customer-visit/files/unsent";
import { lazyPart } from "@/components/admin/customer-visit/load/lazy-part";
import { loadPart, PartNotLoaded } from "@/components/admin/customer-visit/load/load-part";
import UntilLoaded from "@/components/admin/customer-visit/page/UntilLoaded";

let host: HTMLDivElement, root: Root;
const draw = (node: ReactNode) => act(async () => root.render(node));
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const tap = (name: string) => act(async () => [...host.querySelectorAll("button")].find((item) => item.textContent === name)!.click());
const text = () => host.textContent ?? "";
const button = (name: string) => [...host.querySelectorAll("button")].some((item) => item.textContent === name);
const Card = ({ name }: { name: string }) => createElement("p", null, `card of ${name}`);
/** A part whose file is refused `failures` times. */
const file = (failures: number) => vi.fn(async () => {
  if (failures-- > 0) throw new TypeError("Failed to fetch dynamically imported module");
  return { default: Card as ComponentType<{ name: string }> };
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(console, "error").mockImplementation(() => {});
  unsent.count = 0;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => { void act(() => root.unmount()); host.remove(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("a part that is loaded late", () => {
  it("is asked for once more by itself", async () => {
    const load = file(1);
    const loaded = loadPart(load);
    await vi.advanceTimersByTimeAsync(400);
    await expect(loaded).resolves.toHaveProperty("default");
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("is not asked for at all while offline, so the browser has no failure to remember", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    const load = file(0);
    await expect(loadPart(load)).rejects.toBeInstanceOf(PartNotLoaded);
    expect(load).not.toHaveBeenCalled();
  });

  it("fails inside its own place, and “Try again” asks again", async () => {
    const load = file(3);
    const Part = lazyPart(load);
    await draw([createElement("p", { key: "a" }, "the bill"), createElement(Part, { key: "b", name: "Nicha" })]);
    await wait(500);
    expect(text()).toContain("the bill");
    expect(text()).toContain("Couldn’t load this.");
    expect(button("Reload page")).toBe(false);
    await tap("Try again");
    await wait(500);
    expect(load).toHaveBeenCalledTimes(4);
    expect(text()).toContain("card of Nicha");
  });

  it("offers a reload only after a second failure, and never while photos wait to be sent", async () => {
    const Part = lazyPart(file(100));
    const show = async () => { await draw(createElement(Part, { name: "Nicha" })); await wait(500); await tap("Try again"); await wait(500); };
    await show();
    expect(button("Reload page")).toBe(true);
    await draw(null);
    unsent.count = 2;
    await show();
    expect(button("Reload page")).toBe(false);
    expect(text()).toContain("photos are still waiting to upload");
  });

  it("leaves a fault of the part itself to whoever handled it before", async () => {
    const Broken = (): ReactNode => { throw new Error("broken"); };
    const Part = lazyPart(async () => ({ default: Broken }));
    await draw(createElement(InlineErrorBoundary, { message: "The card's own message" } as never, createElement(Part)));
    await wait(10);
    expect(text()).toContain("The card's own message");
  });
});

describe("what waits under the open step", () => {
  const hidden = () => host.firstElementChild!.classList.contains("invisible");
  const under = (child: ReactNode) => createElement(UntilLoaded, {} as never, child);

  it("stays unseen while a placeholder is there, and shows soon after it has gone", async () => {
    await draw(under(createElement(SkeletonRows, { label: "Loading last visits" })));
    await wait(1500);
    expect(hidden()).toBe(true);
    await draw(under(createElement("p", null, "visits")));
    await wait(200);
    expect(hidden()).toBe(false);
  });

  const loading = createElement(SkeletonRows, { label: "Loading" });
  /** Two columns of cards by name; a name with "…" still loads, "" draws nothing. */
  const columns = (main: string[], side: string[]) => under([main, side].map((names, column) => createElement("div", { key: column, "data-column": column },
    names.map((name, index) => createElement("div", { key: index, style: { display: "contents" }, title: name }, name.endsWith("…") ? loading : name ? createElement("p", null, name) : null)))));
  const seen = () => [...host.querySelectorAll("[data-ready]")].map((card) => card.getAttribute("title"));
  /** Where the browser puts the columns: under each other, or side by side. */
  const place = (stacked: boolean) => vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) { return stacked && this.dataset.column === "1" ? 500 : 0; });

  it("shows the cards one by one from the top, never one that another can still push down", async () => {
    place(true);
    await draw(columns(["history", "sessions…", "health"], ["photos"]));
    await wait(200);
    expect(hidden()).toBe(true);
    expect(seen()).toEqual(["history"]);
    await draw(columns(["history", "sessions", "health"], ["photos…", "forms"]));
    await wait(200);
    expect(host.querySelectorAll("[data-ready]")).toHaveLength(3);
    expect(host.querySelector("[title='forms']")!.hasAttribute("data-ready")).toBe(false);
    await draw(columns(["history", "sessions", "health"], ["photos", "forms"]));
    await wait(200);
    expect(hidden()).toBe(false);
  });

  it("side by side, waits until it is known whether each column draws anything: an empty one gives its width away", async () => {
    place(false);
    await draw(columns(["history", "sessions…"], ["", "photos…"]));
    await wait(200);
    expect(seen()).toEqual([]);
    await draw(columns(["history", "sessions…"], ["", "photos"]));
    await wait(200);
    expect(seen()).toEqual(["history", "", "photos"]);
  });

  it("shows no card before the open step itself has loaded", async () => {
    place(true);
    await draw(createElement("div", null, createElement("div", { key: "step" }, loading), columns(["history", "sessions…"], [])));
    await wait(200);
    expect(seen()).toEqual([]);
    await draw(createElement("div", null, createElement("div", { key: "step" }, "the step"), columns(["history", "sessions…"], [])));
    await wait(200);
    expect(seen()).toEqual(["history"]);
  });

  it("never stays unseen for longer than two seconds", async () => {
    await draw(under(createElement(SkeletonRows, { label: "Loading last visits" })));
    await wait(2000);
    expect(hidden()).toBe(false);
  });
});

it("is the only place that may import an address worked out at run time", () => {
  const source = "const load = (file: string, here: string) => import(`${new URL(file, here).href}?again=${1}`);";
  const found = (path: string) => inspectArchitecture(path, source).map((issue) => issue.message).filter((message) => message.includes("literal module path"));
  expect(found("src/components/admin/customer-visit/load/load-part.ts")).toEqual([]);
  expect(found("src/components/admin/customer-visit/load/another.ts")).toHaveLength(1);
});
