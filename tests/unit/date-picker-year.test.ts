// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DatePicker } from "@/components/ui/date-picker";

let root: Root;
const changed = vi.fn();
const render = (props: ComponentProps<typeof DatePicker>) => act(async () => root.render(createElement(DatePicker, { id: "d", onValueChange: changed, ...props })));
const click = (element: Element) => act(async () => (element as HTMLElement).click());
const open = () => click(document.getElementById("d")!);
const lists = () => [...document.querySelectorAll("select")];
const years = () => [...lists()[0]!.options].map((option) => Number(option.value));
const day = (iso: string) => document.querySelector(`[data-day="${iso}"] button`)!;
const chooseYear = (year: number) => act(async () => {
  const select = lists()[0]!;
  select.value = String(year);
  select.dispatchEvent(new Event("change", { bubbles: true }));
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 22));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  changed.mockClear();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the date picker's year list", () => {
  it("is not there unless asked for", async () => {
    await render({ value: "2028-03-15" });
    await open();
    expect(lists()).toHaveLength(0);
    expect(document.body.textContent).toContain("March 2028");
  });

  it("offers two years back to ten ahead and keeps the month when the year changes", async () => {
    await render({ value: "2028-03-15", yearSelect: true });
    await open();
    expect(lists()).toHaveLength(1);
    expect(lists()[0]!.getAttribute("aria-label")).toBe("year");
    expect(years()).toEqual(Array.from({ length: 15 }, (_, i) => 2024 + i));
    await chooseYear(2027);
    await click(day("2027-03-15"));
    expect(changed).toHaveBeenCalledWith("2027-03-15");
  });

  it("stretches to include a year typed far wrong", async () => {
    await render({ value: "2062-03-15", yearSelect: true });
    await open();
    expect([years()[0], years().at(-1)]).toEqual([2024, 2072]);
  });

  it("stays inside min and max", async () => {
    await render({ value: "2027-03-15", yearSelect: true, min: "2026-12-01", max: "2029-06-30" });
    await open();
    expect(years()).toEqual([2026, 2027, 2028, 2029]);
  });

  it("names months and years in the picker's locale", async () => {
    await render({ value: "2027-03-15", yearSelect: true, locale: "th" });
    await open();
    expect(lists()[0]!.selectedOptions[0]!.textContent).toContain("2570");
    expect(lists()[0]!.getAttribute("aria-label")).toBe("ปี");
    expect(document.body.textContent).toContain("มีนาคม");
  });
});
