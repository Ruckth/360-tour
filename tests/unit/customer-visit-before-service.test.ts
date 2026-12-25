// @vitest-environment happy-dom
import { act, createElement, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import BeforeService from "@/components/admin/customer-visit/steps/BeforeService";
import { missingBeforeServiceFields } from "@/components/admin/customer-visit/steps/start-rules";
import { askedAgain } from "convex/services/private/intake";
import { appointmentQuestionCatalog, effectiveIntakeFields } from "convex/shared/intakeCatalog";
import type { IntakeAnswers, IntakeField } from "convex/shared/intakeRules";

/** The questions before a service: typing takes back nothing that was answered, and which ones are asked hangs on every answer. */
const field = (key: string, label: string, type: string, more: object = {}) =>
  ({ key, label, type, purpose: "x", subject: "activity", stage: "beforeService", audience: ["desk"], visibility: "standard", required: true, ...more }) as unknown as IntakeField;
const OIL = field("oil", "Oil", "choice", { choices: ["Plain", "Herbal"] }), MEETING = field("meeting", "Where to meet", "text");
const PRESSURE = field("pressure", "Pressure", "choice", { choices: ["Gentle", "Medium", "Firm", "Discuss on arrival"] });

let host: HTMLDivElement, root: Root, now: IntakeAnswers;
const keep = (answers: IntakeAnswers) => { now = answers; };
type Asked = { fields: IntakeField[]; hide?: string[]; gentle?: boolean; first?: IntakeAnswers };
function Host({ first = {}, ...asked }: Asked) {
  const [answers, onChange] = useState(first);
  useEffect(() => keep(answers), [answers]);
  return createElement(BeforeService, { prefix: "p", ...asked, answers, onChange });
}
const show = (asked: Asked) => act(async () => root.render(createElement(Host, asked)));
const buttons = () => [...host.querySelectorAll("button")].map((button) => button.textContent);
const tap = (name: string) => act(async () => [...host.querySelectorAll("button")].find((button) => button.textContent === name)!.click());
const type = async (label: string, value: string) => {
  const input = document.getElementById([...host.querySelectorAll("label")].find((item) => item.textContent!.startsWith(label))!.htmlFor) as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

it("typing keeps what was tapped, in either order, and an emptied box takes back only its own", async () => {
  await show({ fields: [OIL, MEETING] });
  await tap("Herbal");
  await type("Where to meet", "Pool");
  expect(now).toEqual({ oil: "Herbal", meeting: "Pool" });
  await tap("Plain");
  expect(now).toEqual({ oil: "Plain", meeting: "Pool" });
  await type("Where to meet", "");
  expect(now).toEqual({ oil: "Plain" });
});

it("typing and tapping keep what is asked elsewhere on the step", async () => {
  await show({ fields: [PRESSURE, OIL, MEETING], hide: ["pressure"], first: { pressure: "Firm" } });
  await type("Where to meet", "Pool");
  await tap("Herbal");
  expect(now).toEqual({ pressure: "Firm", oil: "Herbal", meeting: "Pool" });
  expect(buttons()).toEqual(["Plain", "Herbal"]);
});

it("a transfer: the flight is asked after a Yes to the airport, stays while other boxes are typed in, and goes with a No", async () => {
  const fields = appointmentQuestionCatalog("airport-transfer").filter((item) => ["pickup", "airport", "flight"].includes(item.key)).map((item) => ({ ...item, stage: "beforeService" as const }));
  await show({ fields });
  expect(host.textContent).not.toContain("Arrival flight number");
  await tap("Yes");
  await type("Arrival flight number", "XX123");
  await type("Pickup point", "Arrivals hall");
  expect(now).toEqual({ airport: true, flight: "XX123", pickup: "Arrivals hall" });
  expect(missingBeforeServiceFields(fields, now)).toEqual([]);
  await tap("No");
  expect(now).toEqual({ airport: false, pickup: "Arrivals hall" });
});

it("asked again after the guest changed, the flight has its box", async () => {
  const fields = effectiveIntakeFields(appointmentQuestionCatalog("airport-transfer"), { airport: "required", flight: "required" });
  await show({ fields: askedAgain({ snapshot: { fields, revision: "one" }, bookingAnswers: { airport: false } } as unknown as Parameters<typeof askedAgain>[0]).snapshot.fields });
  await tap("Yes");
  await type("Arrival flight number", "XX123");
  expect(now).toEqual({ airport: true, flight: "XX123" });
});

it("offers nothing firmer than gentle while a doctor's rule says so", async () => {
  await show({ fields: [PRESSURE, OIL], gentle: true });
  expect(buttons()).toEqual(["Gentle", "Discuss on arrival", "Plain", "Herbal"]);
  await show({ fields: [PRESSURE, OIL] });
  expect(buttons()).toContain("Firm");
});
