// @vitest-environment happy-dom
import { act, createElement, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyOps, useCalendarPreferences } from "@/lib/admin/use-calendar-preferences";
import { StaffAccessProvider } from "@/components/admin/staff-access";
import type { StaffAccessView } from "@/components/admin/admin-access";

/*
 * The account's row (`server.row`, undefined while loading) and every write, which settles only when
 * the test resolves or rejects it, so loading and in-flight states can be observed.
 */
type Write = { name: string; args: Record<string, unknown>; resolve: () => void; reject: (error: Error) => void };
const server = vi.hoisted(() => ({ row: undefined as unknown, writes: [] as Write[], listeners: new Set<() => void>(), userId: "user_alice" as string | null }));
vi.mock("@clerk/tanstack-react-start", () => ({ useAuth: () => ({ userId: server.userId }) }));
vi.mock("convex/react", async () => {
  const { useSyncExternalStore } = await import("react");
  let version = 0;
  const subscribe = (listener: () => void) => { server.listeners.add(listener); return () => server.listeners.delete(listener); };
  return {
    useQuery: () => { useSyncExternalStore(subscribe, () => version); return server.row; },
    useMutation: (ref: Parameters<typeof getFunctionName>[0]) => (args: Record<string, unknown>) =>
      new Promise<void>((resolve, reject) => server.writes.push({ name: getFunctionName(ref), args, resolve, reject })),
    __bump: () => { version += 1; server.listeners.forEach((listener) => listener()); },
  };
});
const bump = async () => (await import("convex/react") as unknown as { __bump: () => void }).__bump();

type Hook = ReturnType<typeof useCalendarPreferences>;
let root: Root;
let hook: Hook;
const capture = (value: Hook) => { hook = value; };
/** Hands the hook's latest value to the test after each render. */
function Probe() {
  const value = useCalendarPreferences("staff");
  useEffect(() => capture(value));
  return null;
}
/** Renders as the given Clerk user (a new id with the same email is a different identity). */
const render = (userId: string | null) => {
  server.userId = userId;
  // Every identity here shares one email, as a recovered account does.
  return act(async () => root.render(createElement(StaffAccessProvider, { access: { email: "alice@example.com", role: "owner" } as unknown as StaffAccessView }, createElement(Probe))));
};
async function setRow(row: unknown) {
  server.row = row;
  await act(async () => { await bump(); });
}
async function settle(index: number, error?: Error) {
  await act(async () => {
    const write = server.writes[index];
    if (error) write.reject(error);
    else write.resolve();
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.localStorage.clear();
  server.row = undefined;
  server.writes = [];
  server.userId = "user_alice";
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(() => act(async () => root.unmount()));

describe("calendar preferences on a shared browser", () => {
  it("never shows or saves another Clerk user's cached layout while this user's row loads", async () => {
    await render("user_alice");
    await setRow({ calendar: "staff", hiddenColumns: ["alice-hidden"], updatedAt: 1 });
    expect(hook.preferences.hiddenColumns).toEqual(["alice-hidden"]);

    // Bob signs in on the same browser: his row is still loading.
    server.row = undefined;
    await render("user_bob");
    expect(hook.preferences.hiddenColumns).toEqual([]);
    expect(hook.ready).toBe(false);
    await act(async () => hook.update({ colorBy: "service" }));
    expect(server.writes).toHaveLength(0);

    await setRow(null);
    expect(hook.ready).toBe(true);
    await act(async () => hook.update({ colorBy: "service" }));
    expect(server.writes.map((write) => write.args)).toEqual([{ calendar: "staff", colorBy: "service" }]);
  });

  it("keys the cache to the Clerk user id, so a re-created identity with the same email starts clean", async () => {
    // Same email, so the staff access email would match; the Clerk user id does not.
    await render("user_alice");
    await setRow({ calendar: "staff", view: "week", hiddenColumns: ["old-identity"], updatedAt: 1 });
    server.row = undefined;
    await render("user_alice_recovered");
    expect(hook.preferences).toMatchObject({ view: undefined, hiddenColumns: [] });
  });

  it("paints this user's own cached layout before the row loads", async () => {
    await render("user_alice");
    await setRow({ calendar: "staff", view: "week", updatedAt: 1 });
    await act(async () => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement("div")));
    server.row = undefined;
    await render("user_alice");
    expect(hook.preferences.view).toBe("week");
  });

  it("never imports this browser's old per-device view or hidden staff into a fresh account", async () => {
    window.localStorage.setItem("admin.staff.view", "week");
    window.localStorage.setItem("admin.staff.hiddenStaff", JSON.stringify(["someone-elses-pick"]));
    await render("user_new");
    await setRow(null);
    expect(hook.preferences).toMatchObject({ view: undefined, hiddenColumns: [] });
    await act(async () => hook.update({ density: "compact" }));
    expect(server.writes.map((write) => write.args)).toEqual([{ calendar: "staff", density: "compact" }]);
    expect(window.localStorage.getItem("admin.staff.view")).toBeNull();
    expect(window.localStorage.getItem("admin.staff.hiddenStaff")).toBeNull();
  });
});

describe("quick edits", () => {
  it("send only what changed, so a second edit never re-sends an older value", async () => {
    await render("user_alice");
    await setRow({ calendar: "staff", view: "resource", updatedAt: 1 });
    await act(async () => hook.update({ view: "week" }));
    await act(async () => hook.update({ density: "compact" }));
    expect(hook.preferences).toMatchObject({ view: "week", density: "compact" });
    expect(server.writes.map((write) => write.args)).toEqual([
      { calendar: "staff", view: "week" },
      { calendar: "staff", density: "compact" },
    ]);
    await settle(0);
    await setRow({ calendar: "staff", view: "week", updatedAt: 2 });
    expect(hook.preferences).toMatchObject({ view: "week", density: "compact" });
    await settle(1);
    await setRow({ calendar: "staff", view: "week", density: "compact", updatedAt: 3 });
    expect(hook.preferences).toMatchObject({ view: "week", density: "compact" });
  });

  it("keep a reset when another edit follows before it is saved", async () => {
    await render("user_alice");
    await setRow({ calendar: "staff", view: "week", hiddenColumns: ["x"], updatedAt: 1 });
    await act(async () => hook.reset());
    await act(async () => hook.update({ density: "compact" }));
    expect(hook.preferences).toMatchObject({ view: undefined, hiddenColumns: [], density: "compact" });
    expect(server.writes.map((write) => [write.name, write.args])).toEqual([
      ["settings/calendarPreferences:reset", { calendar: "staff" }],
      ["settings/calendarPreferences:update", { calendar: "staff", density: "compact" }],
    ]);
    await settle(0);
    await setRow(null);
    expect(hook.preferences).toMatchObject({ view: undefined, hiddenColumns: [], density: "compact" });
    await settle(1);
    await setRow({ calendar: "staff", density: "compact", updatedAt: 3 });
    expect(hook.preferences).toMatchObject({ view: undefined, hiddenColumns: [], density: "compact" });
  });

  it("roll a failed write back and say so", async () => {
    await render("user_alice");
    await setRow({ calendar: "staff", colorBy: "status", updatedAt: 1 });
    await act(async () => hook.update({ colorBy: "service" }));
    expect(hook.preferences.colorBy).toBe("service");
    await settle(0, new Error("offline"));
    expect(hook.preferences.colorBy).toBe("status");
    expect(hook.error).toMatch(/offline|Could not save/);
  });

  it("applies pending edits in order over the saved row", () => {
    expect(applyOps({ view: "week", density: "spacious" }, [
      { kind: "patch", changes: { colorBy: "service" } },
      { kind: "reset" },
      { kind: "patch", changes: { density: "compact" } },
    ])).toEqual({ density: "compact" });
  });
});
