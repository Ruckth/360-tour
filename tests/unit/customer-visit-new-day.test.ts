// @vitest-environment happy-dom
import { act, createElement, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getFunctionName, type FunctionReference } from "convex/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { VisitCardProps } from "@/components/admin/customer-visit/types";

/** What the server answers for each read and day; a day without an answer is still on its way. */
const server = vi.hoisted(() => ({ asked: [] as string[], answers: {} as Record<string, unknown> }));
vi.mock("convex/react", () => ({
  useQuery: (query: FunctionReference<"query">, args: { customerId?: string; seenOn?: string } | "skip") => {
    if (args === "skip") return undefined;
    server.asked.push(`${getFunctionName(query)} ${JSON.stringify(args)}`);
    return server.answers[`${getFunctionName(query)} ${args.customerId} ${args.seenOn}`];
  },
}));

const { askAhead } = await import("@/components/admin/customer-visit/load/ask-ahead");
const { default: HealthNoteCard } = await import("@/components/admin/customer-visit/massage/HealthNoteCard");
const { default: SessionsCard } = await import("@/components/admin/customer-visit/massage/SessionsCard");
const { default: RuleLine } = await import("@/components/admin/customer-visit/massage/pieces/RuleLine");

const EVENING = Date.parse("2026-12-23T23:58:30+07:00"), PERMISSIONS = ["care", "treat"] as const;
const RULES = "visits/warnings:rules", WARNINGS = "visits/warnings:list", PACKAGES = "visits/care:packages";
let root: Root;
const parts = (customerId: string, permissions: readonly string[] = PERMISSIONS) => {
  const props = { visit: { hideEmpty: false }, customerId, permissions } as unknown as VisitCardProps;
  return createElement(Fragment, null, createElement(RuleLine, props as never), createElement(HealthNoteCard, props), createElement(SessionsCard, props));
};
const show = (customerId = "ann", permissions?: readonly string[]) => act(async () => root.render(parts(customerId, permissions)));
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const text = () => document.body.textContent ?? "";
/** The rule for someone who treats (RuleLine); the health card has its own line for `care`. */
const rule = () => document.querySelector("p[role=status]")?.textContent;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.setSystemTime(EVENING);
  Object.assign(server, { asked: [], answers: {
    [`${RULES} ann 2026-12-23`]: { hold: true, gentle: false },
    [`${WARNINGS} ann 2026-12-23`]: { more: false, warnings: [{ id: "w1", text: "Ask first", detail: null, rule: "hold", source: "review", from: "2026-12-20", until: "2026-12-23", by: "Dr Som", at: 1, revision: 1, canClose: false }] },
    [`${PACKAGES} ann 2026-12-23`]: { more: false, packages: [{ name: "Ten massages", left: 3, total: 10, until: Date.parse("2026-12-24T00:00:00+07:00"), at: null }] },
  } });
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("asks again at Bangkok midnight what holds for the customer, and keeps the doctor's rule until the answer is there", async () => {
  await show();
  expect(rule()).toBe("Ask the doctor before treatment");
  expect(text()).toContain("Ten massages");
  await wait(120_000);
  for (const name of [RULES, WARNINGS, PACKAGES]) expect(server.asked.filter((read) => read.startsWith(name)).at(-1)).toContain('"seenOn":"2026-12-24"');
  // The new day's answers are on their way: the rule doesn't go away on its own.
  expect(rule()).toBe("Ask the doctor before treatment");
  expect(text()).toContain("Ten massages");

  Object.assign(server.answers, {
    [`${RULES} ann 2026-12-24`]: { hold: false, gentle: false }, [`${WARNINGS} ann 2026-12-24`]: { more: false, warnings: [] }, [`${PACKAGES} ann 2026-12-24`]: { more: false, packages: [] },
  });
  await show();
  expect(rule()).toBeUndefined();
  expect(text()).toContain("Nothing that changes the treatment.");
  expect(text()).toContain("No package sessions.");
});

it("never shows one customer's answer for another, nor after the permission is gone", async () => {
  await show();
  await show("bo");
  expect(rule()).toBeUndefined();
  expect(text()).not.toContain("Ten massages");
  await show();
  expect(rule()).toBe("Ask the doctor before treatment");
  await show("ann", ["care"]);
  expect(rule()).toBeUndefined();
});

it("is asked for ahead with the very same arguments, so nothing is read twice", async () => {
  const ahead: string[] = [];
  const visit = { key: "a_ann", customerId: "ann", currentStepId: "body", steps: [{ id: "body", kind: "body" }], cards: [{ id: "pack" }] };
  const client = {
    prewarmQuery: ({ query, args }: { query: FunctionReference<"query">; args: unknown }) => void ahead.push(`${getFunctionName(query)} ${JSON.stringify(args)}`),
    watchQuery: () => ({ localQueryResult: () => ({ visit }) }),
  };
  askAhead(client as never, PERMISSIONS, { customerId: "ann" as never, visit: "a_ann" });
  await show();
  const of = (reads: string[]) => [...new Set(reads.filter((read) => [RULES, WARNINGS, PACKAGES].some((name) => read.startsWith(name))))].sort();
  expect(of(server.asked)).toHaveLength(3);
  expect(of(ahead)).toEqual(of(server.asked));
});
