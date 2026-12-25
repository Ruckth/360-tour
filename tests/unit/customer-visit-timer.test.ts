// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StepBodyProps } from "@/components/admin/customer-visit/types";

vi.mock("convex/react", () => ({ useQuery: () => undefined }));

import RunTimer from "@/components/admin/customer-visit/massage/RunTimer";
import { timeLeft } from "@/components/admin/customer-visit/massage/pieces/timer";

const START = Date.parse("2026-12-23T10:00:00+07:00");
const MINUTE = 60_000;

describe("time left of a treatment", () => {
  it("counts from the real start and says how long over", () => {
    expect(timeLeft(START, 60, START)).toMatchObject({ text: "60:00", over: false, ending: false });
    expect(timeLeft(START, 60, START + 55 * MINUTE)).toMatchObject({ text: "5:00", ending: true });
    expect(timeLeft(START, 60, START + 63 * MINUTE + 12_000)).toMatchObject({ text: "3:12", over: true, ending: false });
  });
});

describe("the running timer", () => {
  let host: HTMLDivElement;
  let root: Root;
  const vibrate = vi.fn();
  const audio = vi.fn();
  const visit = { key: "a_1", startedAt: START, minutes: 60 } as StepBodyProps["visit"];
  const render = () => {
    root = createRoot(host);
    void act(() => root.render(createElement(RunTimer, { visit, customerId: null, permissions: [], step: {} as StepBodyProps["step"], onDone: () => {}, onCancel: () => {} })));
  };
  const read = () => host.querySelector("[role=timer]")?.textContent;

  beforeEach(() => {
    vi.useFakeTimers({ now: START + 54 * MINUTE });
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("AudioContext", audio);
    Object.defineProperty(navigator, "vibrate", { configurable: true, value: vibrate });
    sessionStorage.clear();
    host = document.body.appendChild(document.createElement("div"));
  });
  afterEach(() => { void act(() => root.unmount()); host.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });

  it("warns once at five minutes, also after a reload, and makes no sound without a tap", () => {
    render();
    expect(read()).toBe("6:00");
    expect(vibrate).not.toHaveBeenCalled();
    void act(() => vi.advanceTimersByTime(MINUTE));
    expect(host.textContent).toContain("5 minutes left");
    void act(() => vi.advanceTimersByTime(MINUTE));
    void act(() => root.unmount());
    render();
    expect(read()).toBe("4:00");
    void act(() => vi.advanceTimersByTime(6 * MINUTE));
    expect(read()).toBe("2:00");
    expect(host.textContent).toContain("over");
    expect(vibrate).toHaveBeenCalledTimes(1);
    expect(audio).not.toHaveBeenCalled();
  });
});
