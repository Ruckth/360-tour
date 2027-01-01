// @vitest-environment happy-dom
import { act } from '../support/checkout-act';
import { createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "convex/_generated/dataModel";
import type { CheckoutActions, OrderId } from "@/components/checkout/types";
import { FixtureProvider } from "../support/convex-client";
import { CheckoutView } from "@/components/checkout/CheckoutView";
import { serviceScheduleValue, serviceStartLabel } from "@/components/checkout/service-row-dates";
import { receiptSchedule, scheduleLabel } from "@/components/checkout/checkout-ui";
import { createFixtureBackend, type CheckoutFixture } from "../support/checkout-backend";
import { changeSchedule } from "convex/shared/serviceSchedule";

// The page keeps its view in the address: the browser fixtures' stand-in router reads and records it.
vi.mock("@/platform/navigation", () => import("../browser/navigation-mock"));

/** A resort (Bangkok, UTC+7) wall-clock time, whatever zone the test machine runs in. */
const at = (date: string, time: string) => Date.parse(`${date}T${time}:00+07:00`);
const NOW = at("2026-10-28", "10:00");

describe("optional service date and time", () => {
  it("changes each part independently, clears either, and refuses invalid values instead of guessing", () => {
    expect(changeSchedule({}, { date: "2026-11-12" })).toEqual({ schedule: { date: "2026-11-12" } });
    expect(changeSchedule({ date: "2026-11-12" }, { time: "14:30" })).toEqual({ schedule: { date: "2026-11-12", time: "14:30" } });
    expect(changeSchedule({ date: "2026-11-12", time: "14:30" }, { date: null })).toEqual({ schedule: { time: "14:30" } });
    expect(changeSchedule({ time: "14:30" }, { time: "" })).toEqual({ schedule: {} });
    expect(changeSchedule({}, { date: "2026-02-31" })).toHaveProperty("problem");
    expect(changeSchedule({}, { time: "24:00" })).toHaveProperty("problem");
  });

  it("labels unset parts as unset, never as now", () => {
    expect(scheduleLabel({}, NOW)).toBe("Not scheduled");
    expect(scheduleLabel({ date: "2026-11-12" }, NOW)).toBe("Thu 12 Nov · time not set");
    expect(scheduleLabel({ date: "2026-10-28" }, NOW)).toBe("Today · time not set");
    expect(scheduleLabel({ time: "14:30" }, NOW)).toBe("14:30 · date not set");
    expect(scheduleLabel({ date: "2027-01-05", time: "09:00" }, NOW)).toBe("Tue 5 Jan 2027, 09:00");
    // Legacy rows keep their own label.
    expect(scheduleLabel(undefined, NOW)).toBeNull();
    expect(receiptSchedule(undefined)).toBeNull();
    expect(receiptSchedule({})).toBeNull();
    expect(receiptSchedule({ date: "2026-11-12" })).toBe("Thu 12 Nov 2026 · time to be confirmed");
    expect(receiptSchedule({ time: "14:30" })).toBe("14:30 · date to be confirmed");
  });

  it("keeps unset schedule parts blank after the cutover", () => {
    expect(serviceScheduleValue({ schedule: { date: "2026-10-26", time: "14:30" } })).toEqual({ date: "2026-10-26", time: "14:30" });
    expect(serviceScheduleValue({})).toEqual({ date: "", time: "" });
    expect(serviceScheduleValue({ schedule: { time: "09:15" } })).toEqual({ date: "", time: "09:15" });
  });

  it("labels legacy rows with their date unless they are today", () => {
    expect(serviceStartLabel(at("2026-10-28", "14:30"), NOW)).toBe("14:30");
    expect(serviceStartLabel(at("2026-10-26", "14:30"), NOW)).toBe("Mon 26 Oct, 14:30");
    expect(serviceStartLabel(at("2025-12-31", "14:30"), NOW)).toBe("Wed 31 Dec 2025, 14:30");
  });
});

let root: Root;
function Page({ start }: { start: OrderId | null }) {
  const [orderId, setOrderId] = useState<OrderId | null>(start);
  return createElement(CheckoutView, { orderId, onOrderChange: setOrderId, onPaid: () => {} });
}
const show = (backend: CheckoutFixture, start: OrderId | null) =>
  act(async () => root.render(createElement(FixtureProvider, { backend }, createElement(Page, { start }))));
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(200); });
const click = (el: Element | null | undefined) => act(async () => (el as HTMLElement).click());
const panel = () => document.querySelector<HTMLElement>('aside[aria-label="Order"]')!;
const row = (name: string) => [...panel().querySelectorAll("li")].find((li) => li.querySelector("button")?.textContent?.startsWith(name))!;
const subtitle = (name: string) => row(name).querySelector('[data-slot="row-subtitle"]')?.textContent ?? "";
const timeInput = () => panel().querySelector<HTMLInputElement>('input[aria-label="Service time"]')!;
const dateButton = () => panel().querySelector<HTMLButtonElement>('button[aria-label="Service date"]')!;
const day = (iso: string) => document.querySelector<HTMLElement>(`[data-day="${iso}"]:not([data-outside])`);
const buttonNamed = (text: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((el) => el.textContent?.trim() === text || el.getAttribute("aria-label") === text);
function type(el: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}
async function pickDate(iso: string) {
  await click(dateButton());
  const cell = day(iso);
  expect(cell, `calendar shows ${iso}`).not.toBeNull();
  await click(cell!.querySelector("button"));
  await settle();
}

/** The fixture backend, with every `updateLine` call recorded. */
async function recordingBackend() {
  const backend = await createFixtureBackend();
  const actions = backend.useActions();
  return { backend, actions, updateLine: vi.spyOn(actions, "updateLine") };
}

async function orderWithMassage(actions: CheckoutActions) {
  const adding = actions.addItem({ item: { kind: "service", serviceId: "fxsvc000001" as Id<"services"> } });
  await vi.advanceTimersByTimeAsync(200);
  return (await adding).orderId;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("a service row's optional date and time at checkout", () => {
  it("restores the saved time when saving or clearing fails", async () => {
    const { backend, actions, updateLine } = await recordingBackend();
    await show(backend, await orderWithMassage(actions));
    await click(row("Thai massage 60").querySelector("button"));
    // Therapist, date and time sit behind the editor's Schedule row.
    await click([...row("Thai massage 60").querySelectorAll("button")].find((b) => b.textContent?.startsWith("Schedule")));
    updateLine.mockRejectedValueOnce(new Error("Connection lost"));
    type(timeInput(), "14:30");
    await settle();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Connection lost");
    expect(timeInput().value).toBe("");
    type(timeInput(), "14:30");
    await settle();
    expect(timeInput().value).toBe("14:30");
    updateLine.mockRejectedValueOnce(new Error("Clear failed"));
    await click(buttonNamed("Clear service time"));
    await settle();
    expect(timeInput().value).toBe("14:30");
    expect(subtitle("Thai massage 60")).toContain("14:30");
  });

  it("starts blank with two plain optional fields, and sets and clears each part on its own", async () => {
    const { backend, actions, updateLine } = await recordingBackend();
    await show(backend, await orderWithMassage(actions));
    await click(row("Thai massage 60").querySelector("button"));
    // Therapist, date and time sit behind the editor's Schedule row.
    await click([...row("Thai massage 60").querySelectorAll("button")].find((b) => b.textContent?.startsWith("Schedule")));
    // The open editor shows the schedule state once, in its Schedule row.
    expect([...row("Thai massage 60").querySelectorAll("button")].find((button) => button.textContent?.startsWith("Schedule"))?.textContent).toContain("Not scheduled");
    expect(panel().textContent).toContain("Date (optional)");
    expect(panel().textContent).toContain("Time (optional)");
    // No mode choice: blank is simply unset, until somebody presses the "Now" shortcut.
    expect(buttonNamed("Now")).toBeDefined();
    expect(updateLine).not.toHaveBeenCalled();
    expect(timeInput().value).toBe("");
    expect(dateButton().textContent).toContain("No date");

    type(timeInput(), "14:30");
    await settle();
    expect(updateLine).toHaveBeenLastCalledWith(expect.objectContaining({ serviceTime: "14:30" }));
    expect(updateLine.mock.lastCall?.[0]).not.toHaveProperty("serviceDate");
    expect(subtitle("Thai massage 60")).toContain("14:30 · date not set");

    await pickDate("2026-10-30");
    expect(updateLine).toHaveBeenLastCalledWith(expect.objectContaining({ serviceDate: "2026-10-30" }));
    expect(subtitle("Thai massage 60")).toContain("Fri 30 Oct, 14:30");

    await click(buttonNamed("Clear service time"));
    await settle();
    expect(updateLine).toHaveBeenLastCalledWith(expect.objectContaining({ serviceTime: null }));
    expect(subtitle("Thai massage 60")).toContain("Fri 30 Oct · time not set");
    expect(timeInput().value).toBe("");

    await click(dateButton());
    await click(buttonNamed("Clear"));
    await settle();
    expect(updateLine).toHaveBeenLastCalledWith(expect.objectContaining({ serviceDate: null }));
    // The open editor shows the schedule state once, in its Schedule row.
    expect([...row("Thai massage 60").querySelectorAll("button")].find((button) => button.textContent?.startsWith("Schedule"))?.textContent).toContain("Not scheduled");
  });

  it("fills the date and the time when somebody presses Now", async () => {
    const { backend, actions, updateLine } = await recordingBackend();
    await show(backend, await orderWithMassage(actions));
    await click(row("Thai massage 60").querySelector("button"));
    await click([...row("Thai massage 60").querySelectorAll("button")].find((b) => b.textContent?.startsWith("Schedule")));
    await click(buttonNamed("Now"));
    await settle();
    expect(updateLine).toHaveBeenLastCalledWith(expect.objectContaining({ serviceDate: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), serviceTime: expect.stringMatching(/^\d{2}:\d{2}$/) }));
    expect(timeInput().value).not.toBe("");
  });

  it("never fills the other part in from the clock", async () => {
    const { backend, actions, updateLine } = await recordingBackend();
    await show(backend, await orderWithMassage(actions));
    await click(row("Thai massage 60").querySelector("button"));
    // Therapist, date and time sit behind the editor's Schedule row.
    await click([...row("Thai massage 60").querySelectorAll("button")].find((b) => b.textContent?.startsWith("Schedule")));
    await pickDate("2026-10-27");
    const { swapOwner: _till, ...edit } = updateLine.mock.lastCall![0] as Record<string, unknown>;
    void _till;
    expect(edit).toEqual({ lineId: expect.any(String), serviceDate: "2026-10-27" });
    expect(timeInput().value).toBe("");
    expect(subtitle("Thai massage 60")).toContain("Tue 27 Oct · time not set");
  });
});
