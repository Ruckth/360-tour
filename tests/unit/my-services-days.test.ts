// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const rows = vi.hoisted(() => ({ value: [] as unknown[] }));
vi.mock("@clerk/tanstack-react-start", () => ({ SignInButton: () => null, SignOutButton: () => null }));
vi.mock("convex/react", async () => {
  const { getFunctionName } = await import("convex/server");
  return {
    useConvexAuth: () => ({ isAuthenticated: true, isLoading: false }),
    useQuery: (ref: Parameters<typeof getFunctionName>[0]) => getFunctionName(ref) === "services/intake:listAssignedFulfillment" ? rows.value : undefined,
  };
});
vi.mock("@/components/staff-pay/use-my-pay", () => ({ useMyPayAvailable: () => false }));
vi.mock("@/platform/link", () => ({ default: ({ children, href, ...props }: { children: ReactNode; href: string }) => createElement("a", { href, ...props }, children) }));
import { MyServices } from "@/components/my-services/MyServices";

const at = (date: string, time: string) => Date.parse(`${date}T${time}:00+07:00`);
const row = (id: string, start: number, status = "booked") => ({ id, service: `Massage ${id}`, start, status, guest: id });
let root: Root, host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(at("2026-12-01", "09:00"));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it("shows today first with large times and a status badge, and folds each later day with its count (20)", async () => {
  rows.value = [row("yesterday", at("2026-11-30", "23:00"), "in_service"), row("today", at("2026-12-01", "14:00"), "arrived"), row("tomorrow", at("2026-12-02", "10:00")), row("tomorrow2", at("2026-12-02", "12:00")), row("later", at("2026-12-05", "10:00"))];
  await act(async () => root.render(createElement(MyServices)));
  const today = host.querySelector('section[aria-label="Today"]')!;
  expect([...today.querySelectorAll("li")].map((li) => li.querySelector("time")!.textContent)).toEqual(["23:00", "14:00"]);
  expect(today.textContent).toContain("30 Nov");
  expect(today.textContent).toContain("Arrived");
  expect(today.querySelector("time")!.className).toContain("text-2xl");
  const later = [...host.querySelectorAll("details")];
  expect(later.map((fold) => [fold.open, fold.querySelector("summary")!.textContent])).toEqual([[false, "Wed 2 Dec · 2"], [false, "Sat 5 Dec · 1"]]);
});

it("says so when nothing is left today", async () => {
  rows.value = [row("tomorrow", at("2026-12-02", "10:00"))];
  await act(async () => root.render(createElement(MyServices)));
  expect(host.querySelector('section[aria-label="Today"]')!.textContent).toContain("Nothing today.");
});
