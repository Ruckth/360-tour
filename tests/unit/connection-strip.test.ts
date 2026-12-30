// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConvexReactClient } from "convex/react";
import { makeFunctionReference } from "convex/server";
import { ConnectionStrip } from "@/components/global/ConnectionStrip";
import { SharedPagesClient } from "@/shared/convex/shared-pages";
import th from "../../messages/th.json";

const state = vi.hoisted(() => ({
  line: { hasEverConnected: true, isWebSocketConnected: true, inflightMutations: 0 },
  client: {} as { savesWaiting?: number },
}));
vi.mock("convex/react", async (original) => ({ ...await original<object>(), useConvex: () => state.client, useConvexConnectionState: () => state.line }));

let root: Root, seen = "visible";
const words = () => document.querySelector("[data-connection-strip]")?.textContent ?? null;
const draw = (guest = false) => act(async () => root.render(
  createElement(IntlProvider, { locale: guest ? "th" : "en", timeZone: "Asia/Bangkok", messages: guest ? { Connection: th.Connection } : {} } as ComponentProps<typeof IntlProvider>, createElement(ConnectionStrip))));
const line = (next: Partial<typeof state.line>, guest = false) => { state.line = { ...state.line, ...next }; return draw(guest); };
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 23, 7, 5) });
  Object.assign(state, { line: { hasEverConnected: true, isWebSocketConnected: true, inflightMutations: 0 }, client: {} });
  seen = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => seen as DocumentVisibilityState);
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("says nothing while the page connects for the first time, however long that takes", async () => {
  await line({ hasEverConnected: false, isWebSocketConnected: false });
  await wait(60_000);
  expect(words()).toBeNull();
});

it("says nothing about a line that is back within four seconds, then says from when the page is, and goes by itself", async () => {
  await draw();
  await line({ isWebSocketConnected: false });
  await wait(3_900);
  await line({ isWebSocketConnected: true });
  await wait(10_000);
  expect(words()).toBeNull();
  await line({ isWebSocketConnected: false });
  await wait(4_100);
  expect(words()).toBe("No connection. Showing what loaded at 14:05.");
  await line({ isWebSocketConnected: true });
  expect(words()).toBeNull();
});

it("gives a phone out of a pocket its seconds from when somebody looks", async () => {
  await draw();
  seen = "hidden";
  await line({ isWebSocketConnected: false });
  await wait(600_000);
  expect(words()).toBeNull();
  seen = "visible";
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  await wait(3_900);
  expect(words()).toBeNull();
  await wait(200);
  // From when the line went, not from when they looked.
  expect(words()).toBe("No connection. Showing what loaded at 14:05.");
});

it("says a save waits only while one does", async () => {
  state.client = { savesWaiting: 0 };
  // Something the app sends by itself is on its way: nothing a person would miss.
  await line({ isWebSocketConnected: false, inflightMutations: 1 });
  await wait(4_100);
  expect(words()).toContain("Showing what loaded");
  state.client = { savesWaiting: 1 };
  await line({ inflightMutations: 2 });
  expect(words()).toBe("No connection. Not saved yet, keep this page open.");
  state.client = { savesWaiting: 0 };
  await line({ inflightMutations: 1 });
  expect(words()).toContain("Showing what loaded");
});

it("speaks the guest's language", async () => {
  await line({ isWebSocketConnected: false }, true);
  await wait(4_100);
  expect(words()).toBe(th.Connection.shown.replace("{time}", new Date().toTimeString().slice(0, 5)));
});

it("counts what a person saved until the server answers, and nothing the app sends by itself", async () => {
  const answers: ((fails?: boolean) => void)[] = [];
  vi.spyOn(ConvexReactClient.prototype, "mutation").mockImplementation(() => new Promise((resolve, reject) => { answers.push((fails) => fails ? reject(new Error("no")) : resolve(null)); }) as never);
  const client = new SharedPagesClient("https://desk.convex.cloud", { logger: false });
  const send = (name: string) => client.mutation(makeFunctionReference<"mutation", Record<string, never>, null>(name), {}).catch(() => null);
  void send("pos/displays:heartbeat");
  expect(client.savesWaiting).toBe(0);
  const saved = send("bookings/commands/updateNotes:updateNotes"), refused = send("bookings/commands/updateNotes:updateNotes");
  expect(client.savesWaiting).toBe(2);
  answers[1]!(); answers[2]!(true);
  await Promise.all([saved, refused]);
  expect(client.savesWaiting).toBe(0);
});
