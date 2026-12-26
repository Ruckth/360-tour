// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getFunctionName, type FunctionReference } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CustomerPermission } from "convex/shared/customerPermissions";
import type { Row } from "@/components/admin/customer-visit/list/parts/rows";

/** A client that keeps what is watched, by name and the customer or visit asked about. */
const client = vi.hoisted(() => ({ live: [] as string[], asked: [] as string[], answers: {} as Record<string, unknown>, heard: [] as (() => void)[] }));
const mine = vi.hoisted(() => ({ permissions: ["care", "treat", "money"] as CustomerPermission[] }));
const watchQuery = vi.hoisted(() => (query: FunctionReference<"query">, args: { customerId?: string; visit?: string }) => {
  const key = `${getFunctionName(query)} ${args.visit ?? args.customerId}`;
  return {
    localQueryResult: () => { const answer = client.answers[key]; if (answer instanceof Error) throw answer; return answer; },
    onUpdate: (hear: () => void) => {
      // As in the real client, one answer for all who watch the same.
      if (!client.live.includes(key)) client.asked.push(key);
      client.live.push(key);
      client.heard.push(hear);
      return () => { client.live.splice(client.live.indexOf(key), 1); client.heard.splice(client.heard.indexOf(hear), 1); };
    },
  };
});
const convex = vi.hoisted(() => ({ watchQuery, prewarmQuery: () => {} }));
vi.mock("convex/react", () => ({ useConvex: () => convex }));
vi.mock("@/components/admin/customer-visit/use-my-permissions", () => ({ useMyPermissions: () => mine.permissions }));
vi.mock("@/components/admin/customer-visit/load/when-idle", () => ({ whenIdle: (run: () => void) => { const timer = setTimeout(run, 10); return () => clearTimeout(timer); } }));
const { likelyNext, useReady } = await import("@/components/admin/customer-visit/list/parts/use-ready");

const NOON = Date.parse("2026-12-23T12:00:00+07:00"), DAY_MS = 86_400_000;
const row = (visit: string, start: number, more: Partial<Row> = {}) => ({ visit: `a_${visit}`, customerId: `c-${visit}`, activityKey: "massage", name: visit, start: NOON + start, group: "coming", myTurn: false, unconfirmed: false, ...more }) as Row;
const DAY = [row("ann", 1), row("bo", 2, { group: "finished" }), row("cy", 3), row("di", 4, { group: "here" }), row("ed", 5, { unconfirmed: true })];
/** Whose page is kept ready, and whose visit alone. */
const visits = () => [...new Set(client.live.filter((key) => key.startsWith("visits/visit:open")).map((key) => key.split("a_")[1]!))].sort();
const whole = (name: string) => client.live.includes(`visits/care:current a_${name}`);
const ready = () => visits().filter(whole);
const alone = () => visits().filter((name) => !whole(name));

let host: HTMLDivElement, root: Root;
function List({ rows, current }: { rows?: Row[]; current?: string }) { useReady(rows, current); return null; }
const draw = async (rows: Row[] | undefined, current?: string) => { await act(async () => root.render(createElement(List, { rows, current }))); await act(async () => { await vi.advanceTimersByTimeAsync(20); }); };

beforeEach(() => {
  vi.useFakeTimers({ now: NOON });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.assign(client, { live: [], asked: [], answers: {}, heard: [] });
  mine.permissions = ["care", "treat", "money"];
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("who is likely opened next", () => {
  it("the next of the day with something left to do, then the first again", () => {
    expect(likelyNext(DAY, "a_ann")?.visit).toBe("a_cy");
    expect(likelyNext(DAY, "a_bo")?.visit).toBe("a_cy");
    expect(likelyNext(DAY, "a_di")?.visit).toBe("a_ann");
    expect(likelyNext([DAY[0]!], "a_ann")).toBeUndefined();
  });
  it("from the list, whose turn it is for this person, in the list's order", () => {
    expect(likelyNext(DAY, undefined)?.visit).toBe("a_di");
    expect(likelyNext([...DAY, row("flo", 9, { myTurn: true })], undefined)?.visit).toBe("a_flo");
    expect(likelyNext([], undefined)).toBeUndefined();
  });
});

describe("what is kept ready", () => {
  it("the open one, the next one, and for a minute the one just left", async () => {
    await draw(DAY, "a_ann");
    expect(ready()).toEqual(["ann", "cy"]);
    // Whoever else is in the house: the visit, not what its page asks for.
    expect(alone()).toEqual(["di"]);
    await draw(DAY, "a_cy");
    expect(ready()).toEqual(["ann", "cy", "di"]);
    // Nothing that was live is asked for a second time.
    expect(new Set(client.asked).size).toBe(client.asked.length);
    await act(async () => { await vi.advanceTimersByTimeAsync(61_000); });
    expect(ready()).toEqual(["cy", "di"]);
  });

  it("goes at once with its row, as on a new day, and all of it with the list", async () => {
    await draw(DAY, "a_ann");
    await draw(DAY, "a_cy");
    await draw(DAY.filter((item) => item.visit !== "a_ann"), "a_cy");
    expect(visits()).toEqual(["cy", "di"]);
    await draw([], "a_cy");
    expect(client.live).toEqual([]);
    await draw(DAY, "a_cy");
    expect(client.live.length).toBeGreaterThan(0);
    await act(async () => root.render(null));
    expect(client.live).toEqual([]);
  });

  it("is asked anew when what this person may see changes, and not at all without a permission", async () => {
    await draw(DAY, "a_ann");
    mine.permissions = [];
    await draw([...DAY], "a_ann");
    expect(client.live).toEqual([]);
  });

  it("of a full house the first six, and nobody who isn't there yet", async () => {
    const house = Array.from({ length: 9 }, (_, index) => row(`h${9 - index}`, 9 - index, { group: index % 2 ? "here" : "inProgress" }));
    await draw([...house, row("late", 90), row("later", 91)], "a_late");
    expect(ready()).toEqual(["late", "later"]);
    expect(alone()).toEqual(["h1", "h2", "h3", "h4", "h5", "h6"]);
  });

  it("one going on from yesterday isn't kept for someone it closes to some hours later", async () => {
    const late = row("late", -DAY_MS / 2 - 1, { group: "inProgress" }), stay = row("stay", 0, { start: null, group: "inProgress" });
    await draw([late, stay, DAY[0]!], "a_late");
    expect(visits()).toEqual(["ann", "stay"]);
    mine.permissions = ["openAll", "care"];
    await draw([late, stay, DAY[0]!], "a_late");
    expect(visits()).toEqual(["ann", "late", "stay"]);
    // Asked for the day: all of it again on a new one, where today's have become yesterday's.
    mine.permissions = ["care", "treat", "money"];
    await draw([DAY[0]!, stay], "a_ann");
    expect(visits()).toEqual(["ann", "stay"]);
    await act(async () => { await vi.advanceTimersByTimeAsync(DAY_MS / 2 + 1000); });
    await act(async () => { await vi.advanceTimersByTimeAsync(20); });
    expect(visits()).toEqual(["stay"]);
    expect(client.asked.filter((key) => key === "visits/visit:open a_stay").length).toBeGreaterThan(1);
  });

  it("asks for the open step's own parts once the visit is there, lets go of a refusal, and asks for nothing that goes on record", async () => {
    client.answers["visits/warnings:list c-ann"] = new Error("Not authorized");
    await draw(DAY.slice(0, 1), "a_ann");
    expect(client.asked).toContain("visits/warnings:list c-ann");
    expect(client.live).not.toContain("visits/warnings:list c-ann");
    expect(client.live).not.toContain("visits/care:packages c-ann");
    client.answers["visits/visit:open a_ann"] = { visit: { key: "a_ann", customerId: "c-ann", currentStepId: "body", steps: [{ id: "body", kind: "body" }], cards: [{ id: "pack" }] } };
    await act(async () => { for (const hear of [...client.heard]) hear(); });
    expect(client.live).toEqual(expect.arrayContaining(["visits/care:packages c-ann", "visits/warnings:rules c-ann"]));
    expect(new Set(client.asked).size).toBe(client.asked.length);
    // The next step is a form, and there is a doctor's plan; the health cards' own forms have no questions to ask for.
    mine.permissions = ["healthSee"];
    const at = (currentStepId: string, formKey: string) => { client.answers["visits/visit:open a_ann"] = { visit: { key: "a_ann", customerId: "c-ann", currentStepId, steps: [{ id: currentStepId, kind: "form", mine: true, formKey }], cards: [{ id: "plan" }] } }; };
    at("v", "vitals");
    await draw([DAY[0]!], "a_ann");
    expect(client.live).toContain("visits/health:standing c-ann");
    expect(client.live).not.toContain("visits/answers:prepare a_ann");
    at("q", "healthq");
    await act(async () => { for (const hear of [...client.heard]) hear(); });
    expect(client.live).toContain("visits/answers:prepare a_ann");
    expect(client.asked.filter((key) => /files|health:(results|open)|answers:last/.test(key))).toEqual([]);
  });
});
