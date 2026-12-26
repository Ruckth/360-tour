// @vitest-environment happy-dom
import { getFunctionName } from "convex/server";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { FormFillProps, StepBodyProps } from "@/components/admin/customer-visit/types";

const server = vi.hoisted(() => ({ answers: {} as Record<string, unknown>, sent: [] as Record<string, unknown>[], asked: [] as string[] }));
vi.mock("convex/react", () => ({
  useQuery: (query: unknown, args: unknown) => {
    if (args === "skip") return undefined;
    server.asked.push(getFunctionName(query as never));
    return server.answers[getFunctionName(query as never)];
  },
  useMutation: () => async (args: Record<string, unknown>) => {
    server.sent.push(args);
    return { kind: "started", revision: 2, appointmentRevision: 2 };
  },
}));
vi.mock("@/hooks/use-unsaved-guard", () => ({ useUnsavedGuard: () => ({ confirmDiscard: async () => true }) }));
/** The form drawn on the step: complete unless `open`, with nothing of its own to save. `pick` is what it tells the step. */
const form = vi.hoisted(() => ({ open: false } as { open: boolean; pick: (answers: Record<string, string | undefined>) => void }));
vi.mock("@/components/admin/customer-visit/forms/FormFill", () => ({
  default: ({ inline }: { inline: NonNullable<FormFillProps["inline"]> }) => {
    form.pick = inline.shared!.onAnswers;
    inline.handle.current = { ready: () => !form.open, complete: () => !form.open, save: async () => "nothing" };
    return null;
  },
}));

import { StepFrameContext } from "@/components/admin/customer-visit/steps/frame";
import StartStep from "@/components/admin/customer-visit/steps/StartStep";

const pressure = { key: "pressure", label: "Pressure today", type: "choice", choices: ["Gentle", "Medium", "Firm"], required: true, stage: "beforeService", audience: ["desk"], purpose: "x", subject: "activity", visibility: "standard" };
const visit = {
  key: "a_1", revision: 1, booking: "b", customerId: "customer-1", appointmentRevision: 1, ask: null, missing: [], missingCount: 0, missingBlocks: false,
  held: false, unlinked: false, newWarnings: [], beforeService: { revision: 3, count: 1, answers: {}, fields: [pressure] },
};
let host: HTMLDivElement, root: Root;
/** The step card's foot, where the main buttons are drawn. */
const bar = () => document.body.appendChild(Object.assign(document.createElement("div"), { id: "bar" }));
const show = (permissions = ["treat"]) => act(() => root.render(createElement(StepFrameContext.Provider, { value: { bar: bar(), aside: null, notify: () => {} } },
  createElement(StartStep, { visit, customerId: "customer-1", permissions, step: { button: "Start massage", label: "Massage" }, onDone: () => {} } as unknown as StepBodyProps))));
const button = (name: string) => [...document.querySelectorAll("button")].find((item) => item.textContent === name)!;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  server.sent = [];
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => { void act(() => root.unmount()); host.remove(); document.getElementById("bar")?.remove(); vi.unstubAllGlobals(); });

it("counts the pressure chosen on the body map for the booking's required question, and sends it with the start", async () => {
  server.answers = { "visits/care:current": { map: { pressure: "medium", scent: null } } };
  await show();
  expect(button("Medium").getAttribute("aria-pressed")).toBe("true");
  expect(button("Start massage").disabled).toBe(false);
  await act(async () => button("Start massage").click());
  expect(server.sent.at(-1)).toMatchObject({ beforeService: { expectedRevision: 3, answers: { pressure: "Medium" } } });
});

it("lets another choice be tapped over the map's", async () => {
  server.answers = { "visits/care:current": { map: { pressure: "medium", scent: null } } };
  await show();
  await act(async () => button("Firm").click());
  await act(async () => button("Start massage").click());
  expect(server.sent.at(-1)).toMatchObject({ beforeService: { answers: { pressure: "Firm" } } });
});

it("still asks while the map says nothing", async () => {
  server.answers = { "visits/care:current": { map: { pressure: null, scent: null } } };
  await show();
  expect(button("Start massage").disabled).toBe(true);
});

const withMap = async (map: object, beforeService: object = {}) => {
  server.answers["visits/care:current"] = { map: { pressure: null, scent: null, ...map } };
  Object.assign(visit, { beforeService: { ...first, ...beforeService } });
  await show();
};
const first = visit.beforeService, meeting = { ...pressure, key: "meeting", label: "Where to meet", type: "text", choices: undefined, required: false };
const type = async (value: string) => {
  const input = document.getElementById([...document.querySelectorAll("label")].find((item) => item.textContent!.startsWith("Where to meet"))!.htmlFor) as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
afterEach(() => { Object.assign(visit, { beforeService: first, ask: null, missing: [], missingCount: 0, newWarnings: [] }); server.answers = {}; form.open = false; });

it("typing beside it takes away neither the map's choice nor one tapped here", async () => {
  await withMap({ pressure: "medium" }, { fields: [pressure, meeting] });
  await type("Pool");
  expect(button("Medium").getAttribute("aria-pressed")).toBe("true");
  await act(async () => button("Firm").click());
  await type("Lobby");
  await act(async () => button("Start massage").click());
  expect(server.sent.at(-1)).toMatchObject({ beforeService: { answers: { pressure: "Firm", meeting: "Lobby" } } });
});

it("answers a question of the booking that may be left open too, and one the question doesn't offer is left out", async () => {
  await withMap({ pressure: "medium", scent: "Rose" }, { count: 0, fields: [{ ...pressure, required: false }, { ...pressure, key: "scent", label: "Scent", choices: ["Coconut"], required: false }] });
  expect(button("Medium").getAttribute("aria-pressed")).toBe("true");
  await act(async () => button("Start massage").click());
  expect(server.sent.at(-1)).toMatchObject({ beforeService: { answers: { pressure: "Medium" } } });
  expect((server.sent.at(-1)!.beforeService as { answers: object }).answers).toEqual({ pressure: "Medium" });
});

it("a tap on the question itself still decides", async () => {
  await withMap({ pressure: "medium" }, { count: 0, fields: [{ ...pressure, required: false }] });
  await act(async () => button("Gentle").click());
  await act(async () => button("Start massage").click());
  expect(server.sent.at(-1)).toMatchObject({ beforeService: { answers: { pressure: "Gentle" } } });
});

it("asks about a doctor's rule only for someone who treats", async () => {
  server.asked = [];
  await withMap({}, {});
  expect(server.asked).toContain("visits/warnings:rules");
  server.asked = [];
  await show(["note"]);
  expect(server.asked).not.toContain("visits/warnings:rules");
});

it("a newer choice on the map stands over the answer kept from before", async () => {
  await withMap({ pressure: "gentle" }, { answers: { pressure: "Firm" } });
  expect(button("Gentle").getAttribute("aria-pressed")).toBe("true");
  await act(async () => button("Start massage").click());
  expect(server.sent.at(-1)).toMatchObject({ beforeService: { answers: { pressure: "Gentle" } } });
});

it.each([["the map", { pressure: "firm" }, {}], ["the booking", {}, { answers: { pressure: "Firm" } }]])("a doctor's rule since: a firm one %s kept counts no more, and gentle is asked for", async (_, map, more) => {
  server.answers["visits/warnings:rules"] = { gentle: true, hold: false };
  await withMap(map, more);
  expect([button("Medium"), button("Firm")]).toEqual([undefined, undefined]);
  expect(button("Start massage").disabled).toBe(true);
  await act(async () => button("Gentle").click());
  await act(async () => button("Start massage").click());
  expect(server.sent.at(-1)).toMatchObject({ beforeService: { answers: { pressure: "Gentle" } } });
});

it.each([["one choice", ["Gentle"]], ["one choice, then the booking's own", ["Gentle", "Medium"]]])("picked in the form and taken back (%s): the map's newer choice stands again", async (_, picks) => {
  server.answers["visits/answers:prepare"] = { canFill: true, questions: [{ ...pressure, sensitivity: "plain" }] };
  Object.assign(visit, { ask: "massageq", missing: [{ key: "massageq", label: "Before massage" }], missingCount: 1 });
  await withMap({ pressure: "firm" }, { answers: { pressure: "Medium" } });
  await vi.waitFor(() => expect(button("Start massage").disabled).toBe(false));
  for (const pressure of picks) await act(async () => form.pick({ pressure }));
  await act(async () => form.pick({ pressure: undefined }));
  await act(async () => button("Start massage").click());
  expect(server.sent.at(-1)).toMatchObject({ beforeService: { answers: { pressure: "Firm" } } });
});

const warning = { answerId: "answers-1", formKey: "another", text: "Allergy", detail: "Example" };
it.each([
  ["may be left open", {}, [], true], ["must be answered", { mustAnswer: true }, [], false], ["may be left open, beside a warning nobody read", {}, [warning], false],
])("the form on the step %s: is \"Start anyway\" offered after a tap on Start?", async (_, more, newWarnings, offered) => {
  form.open = true;
  server.answers["visits/answers:prepare"] = { canFill: true, questions: [] };
  Object.assign(visit, { ask: "massageq", missing: [{ key: "massageq", label: "Before massage", ...more }], missingCount: 1, newWarnings });
  await withMap({ pressure: "medium" });
  await vi.waitFor(() => expect(button(newWarnings.length ? "Start with this warning" : "Start massage").disabled).toBe(false));
  expect(button("Start anyway")).toBeUndefined();
  await act(async () => button(newWarnings.length ? "Start with this warning" : "Start massage").click());
  expect(server.sent).toEqual([]);
  expect(!!button("Start anyway")).toBe(offered);
});
