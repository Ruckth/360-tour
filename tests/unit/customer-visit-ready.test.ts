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
      client.asked.push(key);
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

const row = (visit: string, start: number, more: Partial<Row> = {}) => ({ visit: `a_${visit}`, customerId: `c-${visit}`, activityKey: "massage", name: visit, start, group: "coming", myTurn: false, unconfirmed: false, ...more }) as Row;
const DAY = [row("ann", 1), row("bo", 2, { group: "finished" }), row("cy", 3), row("di", 4, { group: "here" }), row("ed", 5, { unconfirmed: true })];
/** Whose visit is kept ready. */
const ready = () => client.live.filter((key) => key.startsWith("visits/visit:open")).map((key) => key.split("a_")[1]).sort();

let host: HTMLDivElement, root: Root;
function List({ rows, current }: { rows?: Row[]; current?: string }) { useReady(rows, current); return null; }
const draw = async (rows: Row[] | undefined, current?: string) => { await act(async () => root.render(createElement(List, { rows, current }))); await act(async () => { await vi.advanceTimersByTimeAsync(20); }); };

beforeEach(() => {
  vi.useFakeTimers();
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
    expect(ready()).toEqual(["cy", "di"]);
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

  it("asks for the open step's own parts once the visit is there, lets go of a refusal, and asks for nothing that goes on record", async () => {
    client.answers["visits/warnings:list c-ann"] = new Error("Not authorized");
    await draw(DAY.slice(0, 1), "a_ann");
    expect(client.live).not.toContain("visits/warnings:list c-ann");
    expect(client.live).not.toContain("visits/care:packages c-ann");
    client.answers["visits/visit:open a_ann"] = { visit: { key: "a_ann", customerId: "c-ann", currentStepId: "body", steps: [{ id: "body", kind: "body" }], cards: [{ id: "pack" }] } };
    await act(async () => { for (const hear of [...client.heard]) hear(); });
    expect(client.live).toEqual(expect.arrayContaining(["visits/care:packages c-ann", "visits/warnings:rules c-ann"]));
    expect(client.asked.filter((key) => /files|health:(results|open)/.test(key))).toEqual([]);
    expect(new Set(client.asked).size).toBe(client.asked.length);
  });
});
