// @vitest-environment happy-dom
import { getFunctionName } from "convex/server";
import { act, createElement, type ComponentType } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StepBodyProps, VisitCardProps, VisitData } from "@/components/admin/customer-visit/types";

const server = vi.hoisted(() => ({ answers: {} as Record<string, unknown>, sent: [] as [string, Record<string, unknown>][], revision: 1 }));
vi.mock("convex/react", () => ({
  useQuery: (query: unknown, args: unknown) => args === "skip" ? undefined : server.answers[getFunctionName(query as never)],
  useMutation: (mutation: unknown) => async (args: Record<string, unknown>) => {
    server.sent.push([getFunctionName(mutation as never), args]);
    return { revision: server.revision };
  },
}));
vi.mock("@/hooks/use-unsaved-guard", () => ({ useUnsavedGuard: () => {} }));

import BodyMapCard from "@/components/admin/customer-visit/massage/BodyMapCard";
import HistoryCard from "@/components/admin/customer-visit/massage/HistoryCard";
import NoteStep from "@/components/admin/customer-visit/massage/NoteStep";
import PreferencesCard from "@/components/admin/customer-visit/massage/PreferencesCard";
import RunWarning from "@/components/admin/customer-visit/massage/RunWarning";
import SessionsCard from "@/components/admin/customer-visit/massage/SessionsCard";
import { StepFrameContext } from "@/components/admin/customer-visit/steps/frame";

const NOW = Date.parse("2026-12-23T10:00:00+07:00");
const CUSTOMER = "customer-1" as never;
const EVERY = ["care", "treat", "note"] as const;
const visit = (more: Partial<VisitData> = {}) => ({
  key: "a_1", revision: 0, status: "arrived", activityKey: "massage", quickNotes: ["Neck tight", "Sore feet"], hideEmpty: false,
  steps: [{ id: "body", kind: "body", state: "open" }, { id: "note", kind: "note", state: "open" }], currentStepId: "body", startedAt: null, minutes: 60, ...more,
}) as unknown as VisitData;
const map = { mapped: true, spots: [{ side: "front", zone: "knee-R", mark: "avoid" }], pressure: "medium", scent: null, note: null, asked: [], scents: ["Coconut"], gentle: false };

let host: HTMLDivElement, root: Root;
const card = (Part: ComponentType<VisitCardProps>, more: Partial<VisitCardProps> = {}) =>
  void act(() => root.render(createElement(Part, { visit: visit(), customerId: CUSTOMER, permissions: EVERY, ...more })));
/** The step's buttons are drawn where the page puts them: a row of its own, given by the step's frame. */
let bar: HTMLDivElement;
const step = (more: Partial<StepBodyProps> = {}) =>
  void act(() => root.render(createElement(StepFrameContext.Provider, { value: { bar, aside: bar, notify: () => {} } },
    createElement(NoteStep, { visit: visit(), customerId: CUSTOMER, permissions: EVERY, step: visit().steps[1], onDone: () => {}, onCancel: () => {}, ...more }))));
const gone = () => void act(() => root.render(null));
const text = () => host.textContent ?? "";
const button = (name: string) => [...document.querySelectorAll("button")].find((item) => (item.getAttribute("aria-label") ?? item.textContent) === name);
const tap = async (name: string) => { const found = button(name); expect(found, `button ${name}`).toBeTruthy(); await act(async () => found!.click()); };
const box = () => host.querySelector("textarea")!;
const type = (value: string) => void act(() => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(box(), value);
  box().dispatchEvent(new Event("input", { bubbles: true }));
});

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  server.answers = { "visits/care:current": { map, note: null, noteVersion: 0 }, "visits/care:history": { visits: [], more: false }, "visits/warnings:rules": { hold: false, gentle: false } };
  server.sent = [];
  sessionStorage.clear();
  host = document.body.appendChild(document.createElement("div"));
  bar = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => { void act(() => root.unmount()); host.remove(); bar.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("the note", () => {
  const theirs = { "visits/care:current": { note: { text: "Their words", quick: ["Sore feet"], by: "Staff", at: NOW }, noteVersion: 1 } };

  it("reads back what was saved where the step stays open, and Change brings the boxes back", async () => {
    step({ visit: visit({ key: "a_read_back" }), permissions: ["note"] });
    type("Left shoulder better.");
    await tap("Save note");
    expect(text()).toContain("Note saved");
    expect(text()).toContain("Left shoulder better.");
    expect(box()).toBeNull();
    await tap("Change");
    expect(box()).toBeTruthy();
  });

  it("shows both texts when someone else saved meanwhile, and joins them in one tap", async () => {
    const at = { visit: visit({ key: "a_two_people" }) };
    step(at);
    type("My words");
    server.answers = { ...server.answers, ...theirs };
    step(at);
    expect(text()).toContain("Someone else saved a note");
    expect(text()).toContain("Their words");
    expect(box().value).toBe("My words");
    expect((button("Save note") as HTMLButtonElement).disabled).toBe(true);
    await tap("Join both");
    expect(box().value).toBe("Their words\nMy words");
    await tap("Save note");
    expect(server.sent.at(-1)![1]).toMatchObject({ text: "Their words\nMy words", quick: ["Sore feet"], base: 1 });
  });

  it("keeps what was typed while another step is looked at, for this visit and customer only", () => {
    const at = { visit: visit({ key: "a_kept" }) };
    step(at);
    type("Half written");
    gone();
    step({ ...at, customerId: "customer-2" as never });
    expect(box().value).toBe("");
    gone();
    step(at);
    expect(box().value).toBe("Half written");
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain("Half written");
  });

  it("asks for a warning at every visit only when switched on", async () => {
    step({ visit: visit({ key: "a_warn" }) });
    const warn = () => host.querySelector<HTMLInputElement>("[role=switch]")!;
    expect(warn().checked).toBe(false);
    await tap("Neck tight");
    await tap("Save note");
    expect(server.sent.at(-1)![1]).not.toHaveProperty("warn");
    await tap("Change");
    await tap("Neck tight");
    await act(async () => warn().click());
    await tap("Save note");
    expect(server.sent.at(-1)![1]).toMatchObject({ warn: true, quick: ["Neck tight"] });
    await tap("Change");
    expect(warn().checked).toBe(false);
  });
});

describe("the body map", () => {
  it("keeps an avoided part avoided on a Focus tap, and says how to remove it", async () => {
    card(BodyMapCard, { shownStepId: "note" });
    const knee = () => host.querySelector<SVGElement>('path[data-zone="front:knee-R"]')!;
    void act(() => void knee().dispatchEvent(new MouseEvent("click", { bubbles: true })));
    expect(knee().getAttribute("data-mark")).toBe("avoid");
    expect(text()).toContain("Right knee is marked Avoid. Remove it first.");
    await tap("Remove");
    expect(knee().getAttribute("data-mark")).toBeNull();
    expect(text()).not.toContain("Remove it first");
  });

  it("stays while another step is looked at, with L and R and larger places to tap", () => {
    card(BodyMapCard, { shownStepId: "body" });
    expect(text()).toBe("");
    card(BodyMapCard, { shownStepId: "note" });
    expect(text()).toContain("Body map");
    for (const figure of host.querySelectorAll("svg[viewBox]")) {
      const letters = [...figure.querySelectorAll("text")].sort((a, b) => Number(a.getAttribute("x")) - Number(b.getAttribute("x"))).map((item) => item.textContent);
      if (letters.length) expect(letters.join("")).toBe(figure.parentElement!.textContent!.includes("Back") ? "LR" : "RL");
    }
    expect(host.querySelectorAll("svg text")).toHaveLength(4);
    for (const zone of ["back:hand-L", "back:hand-R", "front:foot-L", "front:foot-R", "back:neck"]) {
      const area = host.querySelector(`rect[data-zone="${zone}"]`)!;
      expect(Number(area.getAttribute("height")), zone).toBeGreaterThanOrEqual(38);
      expect(Number(area.getAttribute("width")), zone).toBeGreaterThanOrEqual(38);
    }
    // An area never reaches over the middle to the other side.
    for (const area of host.querySelectorAll('rect[data-zone$="-L"], rect[data-zone$="-R"]')) {
      const [side, zone] = area.getAttribute("data-zone")!.split(":"), own = zone.endsWith("-L") === (side === "back");
      const x = Number(area.getAttribute("x")), end = x + Number(area.getAttribute("width"));
      expect(own ? end <= 100 : x >= 100, area.getAttribute("data-zone")!).toBe(true);
    }
  });
});

describe("pressure and scent", () => {
  it("sends only the tapped choice on a finished visit", async () => {
    card(PreferencesCard, { visit: visit({ status: "completed" }), shownStepId: "note" });
    await tap("Coconut");
    expect(server.sent.at(-1)![1]).toMatchObject({ scent: "Coconut" });
    expect(server.sent.at(-1)![1]).not.toHaveProperty("pressure");
  });

  it("can save again after the visit's record was replaced", async () => {
    server.revision = 5;
    card(PreferencesCard, { shownStepId: "note" });
    await tap("Firm");
    // The service changed: the new record starts over.
    card(PreferencesCard, { visit: visit({ revision: 0 }), shownStepId: "note" });
    await tap("Gentle");
    expect(server.sent.at(-1)![1]).toMatchObject({ seen: { revision: 0 } });
  });
});

describe("sessions and last visits", () => {
  it("names the last day a package can be used, and another branch", () => {
    server.answers["visits/care:packages"] = { packages: [{ name: "Ten massages", left: 2, total: 10, until: Date.parse("2026-12-31T00:00:00+07:00"), at: "Second branch" }], more: false };
    card(SessionsCard);
    expect(text()).toContain("Ten massages at Second branch. Use by");
    expect(text()).toContain("30 Dec");
    expect(text()).not.toContain("31 Dec");
  });

  it("labels the booking's own note", () => {
    server.answers["visits/care:history"] = { visits: [{ visitId: null, key: "a_0", date: "2026-12-01", activityKey: "massage", what: "Thai Massage", withName: null, booking: "Likes the corner room" }], more: false };
    card(HistoryCard);
    expect(text()).toContain("From the booking: Likes the corner room");
  });

  it("says the booking's words only when they are not the note again", () => {
    const past = (key: string, booking: string) => ({ visitId: null, key, date: "2026-12-01", activityKey: "massage", what: "Thai Massage", withName: null,
      note: { quick: ["Left shoulder tight"], text: "Liked slow stretching" }, booking });
    server.answers["visits/care:history"] = { visits: [past("a_0", "left shoulder tight. Liked slow stretching."), past("a_1", "No nut oil")], more: false };
    card(HistoryCard);
    expect(text().match(/liked slow stretching/gi)).toHaveLength(2);
    expect(text().match(/From the booking/g)).toHaveLength(1);
    expect(text()).toContain("From the booking: No nut oil");
  });
});

describe("the warning while another step is open", () => {
  it("says five minutes are left", () => {
    void act(() => root.render(createElement(RunWarning, { visit: visit({ key: "a_run", startedAt: NOW - 54 * 60_000 }) })));
    expect(text()).not.toContain("5 minutes left");
    void act(() => vi.advanceTimersByTime(60_000));
    expect(text()).toContain("5 minutes left");
  });
});
