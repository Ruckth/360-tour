// @vitest-environment happy-dom
import { act, createElement, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StaffAccessProvider } from "@/components/admin/staff-access";
import type { StaffAccessView } from "@/components/admin/admin-access";
import { applyOps, useCalendarPreferences } from "@/lib/admin/use-calendar-preferences";

/*
 * The account's row (`server.row`, undefined while loading) and every write, which settles only when
 * the test resolves or rejects it, so loading and in-flight states can be observed.
 */
type Write = { name: string; args: Record<string, unknown>; resolve: () => void; reject: (error: Error) => void };
const server = vi.hoisted(() => ({ row: undefined as unknown, writes: [] as Write[], listeners: new Set<() => void>() }));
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
function Probe({ legacy }: { legacy?: Parameters<typeof useCalendarPreferences>[1] }) {
  const value = useCalendarPreferences("staff", legacy);
  useEffect(() => capture(value));
  return null;
}
const access = (email: string) => ({ email, role: "manager" }) as unknown as StaffAccessView;
const render = (email: string, legacy?: Parameters<typeof useCalendarPreferences>[1]) =>
  act(async () => root.render(createElement(StaffAccessProvider, { access: access(email) }, createElement(Probe, { legacy }))));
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
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(() => act(async () => root.unmount()));

describe("calendar preferences on a shared browser", () => {
  it("never shows or saves another account's cached layout while this account's row loads", async () => {
    await render("alice@example.com");
    await setRow({ calendar: "staff", hiddenColumns: ["alice-hidden"], updatedAt: 1 });
    expect(hook.preferences.hiddenColumns).toEqual(["alice-hidden"]);

    // Bob signs in on the same browser: his row is still loading.
    server.row = undefined;
    await render("bob@example.com");
    expect(hook.preferences.hiddenColumns).toEqual([]);
    expect(hook.ready).toBe(false);
    await act(async () => hook.update({ colorBy: "service" }));
    expect(server.writes).toHaveLength(0);

    await setRow(null);
    expect(hook.ready).toBe(true);
    await act(async () => hook.update({ colorBy: "service" }));
    expect(server.writes.map((write) => write.args)).toEqual([{ calendar: "staff", colorBy: "service" }]);
  });

  it("paints this account's own cached layout before its row loads", async () => {
    await render("alice@example.com");
    await setRow({ calendar: "staff", view: "week", updatedAt: 1 });
    await act(async () => root.unmount());
    root = createRoot(document.body.appendChild(document.createElement("div")));
    server.row = undefined;
    await render("alice@example.com");
    expect(hook.preferences.view).toBe("week");
  });
});

describe("quick edits", () => {
  it("send only what changed, so a second edit never re-sends the device's old view", async () => {
    await render("ploy@example.com", { view: "resource" });
    await setRow(null);
    expect(hook.preferences.view).toBe("resource");
    await act(async () => hook.update({ view: "week" }));
    await act(async () => hook.update({ density: "compact" }));
    expect(hook.preferences).toMatchObject({ view: "week", density: "compact" });
    expect(server.writes.map((write) => write.args)).toEqual([
      { calendar: "staff", view: "week", seed: { view: "resource" } },
      { calendar: "staff", density: "compact", seed: { view: "resource" } },
    ]);
    // The first write creates the row (with the seed); the second settles while the first is reflected.
    await settle(0);
    await setRow({ calendar: "staff", view: "week", updatedAt: 2 });
    expect(hook.preferences).toMatchObject({ view: "week", density: "compact" });
    await settle(1);
    await setRow({ calendar: "staff", view: "week", density: "compact", updatedAt: 3 });
    expect(hook.preferences).toMatchObject({ view: "week", density: "compact" });
  });

  it("keep a reset when another edit follows before it is saved, even with the device's old values", async () => {
    await render("ploy@example.com", { view: "resource", hiddenColumns: ["old"] });
    await setRow(null);
    expect(hook.preferences).toMatchObject({ view: "resource", hiddenColumns: ["old"] });
    await act(async () => hook.reset());
    await act(async () => hook.update({ density: "compact" }));
    expect(hook.preferences).toMatchObject({ view: undefined, hiddenColumns: [], density: "compact" });
    const [reset, edit] = server.writes;
    expect([reset.name, reset.args]).toEqual(["settings/calendarPreferences:reset", { calendar: "staff" }]);
    // Only the changed field at the top level; the old values ride along as a seed, which the server
    // ignores because the reset has already created the row.
    expect(edit.args).toEqual({ calendar: "staff", density: "compact", seed: { view: "resource", hiddenColumns: ["old"] } });
    await settle(0);
    await setRow({ calendar: "staff", updatedAt: 2 });
    expect(hook.preferences).toMatchObject({ view: undefined, hiddenColumns: [], density: "compact" });
    await settle(1);
    await setRow({ calendar: "staff", density: "compact", updatedAt: 3 });
    expect(hook.preferences).toMatchObject({ view: undefined, hiddenColumns: [], density: "compact" });
  });

  it("roll a failed write back and say so", async () => {
    await render("ploy@example.com");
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
