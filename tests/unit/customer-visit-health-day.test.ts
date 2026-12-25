// @vitest-environment happy-dom
import { getFunctionName } from "convex/server";
import { act, createElement, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { HealthResults } from "@/components/admin/customer-visit/health/ui/common";

const server = vi.hoisted(() => ({ opened: 0, answer: async () => {} }));
const open = vi.hoisted(() => async () => { server.opened++; await server.answer(); });
vi.mock("convex/react", () => ({
  useMutation: () => open,
  useQuery: (query: unknown, args: unknown) => args === "skip" ? undefined : getFunctionName(query as never),
}));

/** `children` is a required prop, so it is given as one (react/no-children-prop). */
const shown: ComponentProps<typeof HealthResults> = { customerId: "c1" as never, permissions: ["healthSee"], children: (data) => String(data) };
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("health results left open over midnight are put on record for the new day before they show again", async () => {
  vi.useFakeTimers({ now: Date.parse("2026-12-23T23:50:00+07:00") });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div"), root = createRoot(host);
  const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  await act(async () => root.render(createElement(HealthResults, shown)));
  await pass(9 * 60_000);
  expect(host.textContent).toBe("visits/health:results");
  expect(server.opened).toBe(1);
  let recorded = () => {};
  server.answer = () => new Promise<void>((resolve) => { recorded = resolve; });
  await pass(2 * 60_000);
  expect(server.opened).toBe(2);
  expect(host.textContent).not.toContain("visits/health:results");
  await act(async () => recorded());
  expect(host.textContent).toBe("visits/health:results");
  await act(async () => root.unmount());
});
