// @vitest-environment happy-dom
import { getFunctionName } from "convex/server";
import { act, createElement, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FormFillProps, InlineForm } from "@/components/admin/customer-visit/types";

const server = vi.hoisted(() => ({ answers: {} as Record<string, unknown>, sent: [] as Record<string, unknown>[] }));
vi.mock("convex/react", () => ({
  useQuery: (query: unknown, args: unknown) => args === "skip" ? undefined : server.answers[getFunctionName(query as never)],
  useMutation: () => async (args: Record<string, unknown>) => {
    server.sent.push(args);
    return { answerId: "answer-1", kept: true, visitRevision: 2, warningIds: [] };
  },
}));
vi.mock("@/hooks/use-unsaved-guard", () => ({ useUnsavedGuard: () => ({ confirmDiscard: async () => true }) }));

vi.mock("@/components/admin/customer-visit/files/upload", () => ({ useUploadCustomerFile: () => async () => "file-1" }));

const switches = vi.hoisted(() => ({ health: false }));
vi.mock("@/components/admin/staff-access", () => ({ useStaffAccess: () => ({ customerSwitches: switches }) }));

import FormFill from "@/components/admin/customer-visit/forms/FormFill";

const choice = (key: string, label: string, choices: string[]) => ({ key, label, type: "choice", choices, sensitivity: "plain", required: false });
const PRESSURE = choice("pressure", "Pressure", ["Gentle", "Medium", "Firm"]);
const PAIN = { key: "pain", label: "Any new pain?", type: "yesNo", sensitivity: "plain", required: true };
const prepared = (questions: object[]) => ({
  name: "Before massage", version: 1, newest: null, kind: "form", need: "treat", area: "massage", canFill: true, questions, date: "2026-12-23", booking: {},
  customerId: "customer-1", customerName: "Nicha Sutham", warnings: [], keepsHealth: true, openHealth: false, gentle: false, booked: [],
});

let host: HTMLDivElement, root: Root;
const handle = createRef<InlineForm>();
const told = vi.fn();
function show(more: Partial<FormFillProps> = {}) {
  void act(() => root.render(createElement(FormFill, {
    visitKey: "a_1", visitRevision: 1, formKey: "before", permissions: ["treat"], onDone: () => {}, onCancel: () => {},
    inline: { handle, shared: { extra: { pressure: undefined }, onAnswers: told } }, ...more,
  })));
}
const chosen = () => [...host.querySelectorAll("[data-question] button")].filter((item) => item.getAttribute("data-state") === "on").map((item) => item.textContent);
const tap = async (name: string) => {
  const found = [...host.querySelectorAll("button")].find((item) => item.textContent === name);
  expect(found, `button ${name}`).toBeTruthy();
  await act(async () => found!.click());
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  server.answers = { "visits/answers:prepare": prepared([PRESSURE, PAIN]), "visits/care:current": { map: { pressure: "medium", scent: null } }, "visits/answers:last": null };
  server.sent = [];
  told.mockClear();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => { void act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

describe("pressure chosen on the body map", () => {
  it("shows as chosen in the form asked on a step, needs no tap and is saved with the answers", async () => {
    show();
    expect(chosen()).toEqual(["Medium"]);
    expect(host.textContent).toContain("From the body map");
    // Nothing tapped and another question still open: the step is not told, so leaving asks nothing.
    expect(told).toHaveBeenLastCalledWith({ pressure: undefined });
    await tap("No");
    expect(told).toHaveBeenLastCalledWith({ pressure: "Medium" });
    await act(async () => { await handle.current!.save(); });
    expect(server.sent.at(-1)).toMatchObject({ answers: { pressure: "Medium", pain: false } });
  });

  it("reaches the booking's answer at once when it is all the step asks", () => {
    server.answers["visits/answers:prepare"] = prepared([PRESSURE]);
    show();
    expect(told).toHaveBeenLastCalledWith({ pressure: "Medium" });
  });

  it("is not stored as an unfinished set when nobody answered anything", async () => {
    show();
    await act(async () => { await handle.current!.save(true); });
    expect(server.sent).toEqual([]);
  });

  it("gives way to what is tapped, and isn't replaced by last time's", async () => {
    server.answers["visits/answers:last"] = { id: "old", at: Date.parse("2026-11-01T10:00:00+07:00"), date: "2026-11-01", by: "Staff", complete: true, outcome: null, questions: [PRESSURE, PAIN], answers: { pressure: "Firm", pain: false }, hidden: [] };
    show();
    await tap("Same as last time");
    expect(chosen()).toEqual(["Medium", "No"]);
    await tap("Gentle");
    expect(chosen()).toEqual(["Gentle", "No"]);
  });

  it("is not filled in on the customer's own screen", () => {
    show({ handedOver: true, inline: undefined });
    expect(chosen()).toEqual([]);
  });
});

describe("health answers that aren’t stored", () => {
  const health = { ...PAIN, sensitivity: "health" };
  beforeEach(() => { server.answers["visits/answers:prepare"] = { ...prepared([health]), keepsHealth: false }; });

  it("says the agreement is missing when records are on", () => {
    switches.health = true;
    show({ inline: undefined });
    expect(host.textContent).toContain("Nicha hasn’t agreed to us keeping health answers");
    switches.health = false;
  });

  it("says nothing about an agreement while records are off", () => {
    show({ inline: undefined });
    expect(host.textContent).toContain("Health answers aren’t stored now");
    expect(host.textContent).not.toContain("agreed");
  });
});
