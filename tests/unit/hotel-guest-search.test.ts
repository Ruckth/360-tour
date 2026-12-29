// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const found = vi.hoisted(() => ({ count: 0 }));
vi.mock("convex/react", () => ({
  useQuery: (_ref: unknown, args: unknown) => args === "skip" ? undefined : Array.from({ length: found.count }, (_, i) => ({
    _id: `stay${i}`, guestName: `Guest ${i}`, propertyId: "p1", checkIn: "2030-01-01", checkOut: "2030-01-03", status: "confirmed", paymentStatus: "paid",
  })),
}));
vi.mock("@/components/reui/event-calendar/event-calendar", async (original) => ({
  ...await original<typeof import("@/components/reui/event-calendar/event-calendar")>(),
  useEventCalendarNavigation: () => ({ goTo: () => {} }),
}));
import { GuestSearch } from "@/components/admin/AdminBookingsView";

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("Hotel booking search (A04: 118)", () => {
  it("shows twenty stays and says when more match", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const search = async (text: string, count: number) => {
      found.count = count;
      await act(async () => root.render(createElement(GuestSearch, { properties: [], onPick: () => {} })));
      const field = host.querySelector<HTMLInputElement>('[aria-label="Search bookings"]')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, text);
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => { vi.advanceTimersByTime(300); });
    };
    await search("4821", 21);
    expect(host.querySelectorAll("li")).toHaveLength(20);
    expect(host.querySelector('[role="status"]')?.textContent).toBe("Showing the first 20. Type more to narrow it.");
    await search("44821", 20);
    expect(host.querySelectorAll("li")).toHaveLength(20);
    expect(host.textContent).not.toContain("Showing the first");
    await act(async () => root.unmount());
    host.remove();
  });
});
