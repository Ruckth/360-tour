// @vitest-environment happy-dom
import { getFunctionName } from "convex/server";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Id } from "convex/_generated/dataModel";
import PastForms from "@/components/admin/customer-visit/page/PastForms";

const server = vi.hoisted(() => ({ bookings: [] as unknown[] }));
vi.mock("convex/react", () => ({ useQuery: (query: unknown) => getFunctionName(query as never).endsWith(":pastBookings") ? { bookings: server.bookings } : { forms: [], more: false, everyKind: false } }));
vi.mock("@/components/ui/sheet", () => {
  const Sheet = ({ children }: { children: ReactNode }) => createElement("aside", null, children);
  const pass = ({ children, header }: { children: ReactNode; header?: ReactNode }) => createElement("div", null, header, children);
  return { Sheet, SheetContent: pass, SheetHeader: pass, SheetTitle: pass };
});

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

const entry = (date: string, id: string, value: string) => ({ date, id, service: id, answers: [{ key: "pickup", label: "Pickup", value }] });
const today = entry("2026-12-24", "Morning", "Lobby"), earlier = entry("2026-12-23", "Earlier", "Private place");
const show = (bookings: unknown[]) => act(async () => {
  server.bookings = bookings;
  root.render(createElement(PastForms, { customerId: "example" as Id<"customers">, permissions: ["treat"] }));
});
const sheet = () => host.querySelector("aside")?.textContent;

it("an open sheet says what the list says now, and closes for good once its entry is gone", async () => {
  await show([today, earlier]);
  await act(async () => host.querySelectorAll("button")[1].click());
  expect(sheet()).toContain("Private place");
  await show([today, entry("2026-12-23", "Earlier", "Garden")]);
  expect(sheet()).toContain("Garden");
  expect(sheet()).not.toContain("Private place");
  await show([today]);
  expect(sheet()).toBeUndefined();
  expect(host.textContent).not.toContain("Garden");
  await show([today, earlier]);
  expect(sheet()).toBeUndefined();
});

it("the last one gone closes it too", async () => {
  await show([earlier]);
  await act(async () => host.querySelector("button")!.click());
  await show([]);
  expect(host.textContent).toContain("No forms you can open.");
  await show([earlier]);
  expect(sheet()).toBeUndefined();
});
