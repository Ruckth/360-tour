// @vitest-environment happy-dom
import { api } from "convex/_generated/api";
import { createElement, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BulkTimeOffDialog } from "@/components/admin/AdminStaffTimeOff";
import { AdminStaffServicesManager } from "@/components/admin/AdminStaffServicesManager";
import { StaffAccessProvider } from "@/components/admin/staff-access";
import { BusinessFactFormDialog } from "@/components/admin/BusinessFactFormDialog";
import { InvitePartnerSheet } from "@/components/admin/marketing/affiliates/InvitePartnerSheet";
import { NewAppointmentDialog } from "@/components/admin/NewAppointmentDialog";
import { PackageEditor } from "@/components/admin/packages/PackageEditor";
import { ServiceDialog } from "@/components/admin/ServiceDialog";
import { hasDirtyUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { act } from "../support/checkout-act";
import { button, settle, tap, twoPeople, type } from "../support/two-people";
import { staffAccessFor } from "./admin-shell-convex";

/*
 * Typed work is asked about before it is lost. X, Escape, a tap outside and Back all reach a dialog through
 * the same onOpenChange; a link goes through the guard, which hasDirtyUnsavedGuard reads.
 */

vi.setConfig({ testTimeout: 30_000 });
vi.mock("@/platform/link", () => ({ default: ({ children, ...props }: { children: ReactNode }) => createElement("a", props, children) }));
vi.mock("@/platform/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/platform/navigation")>()),
  ...(await import("../browser/navigation-mock")),
  useRouter: () => ({ latestLocation: () => ({ pathname: "/", search: "" }), push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }), usePageSearchParams: () => new URLSearchParams(), usePathname: () => "/admin",
}));

let root: Root;
let desk: Awaited<ReturnType<typeof twoPeople>>;
const closed = vi.fn();
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  closed.mockReset();
  desk = await twoPeople();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

/** The dialog closes for real, as its page would close it. */
function Page({ shows }: { shows: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(true);
  return open ? shows(() => { closed(); setOpen(false); }) : null;
}
const show = async (shows: (close: () => void) => ReactNode) => {
  await desk.render(root, createElement(Page, { shows }));
  await settle();
};
const asked = () => document.body.textContent!.includes("Discard unsaved changes?");
const escape = async () => {
  await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  await settle();
};

/** Untouched closes at once. Typed: Escape and X ask, "Keep editing" keeps the words, "Discard" closes. */
async function asksOnlyForTyping(open: () => Promise<void>, label: string, words: string, value: () => string) {
  await open();
  await escape();
  expect(asked()).toBe(false);
  expect(closed).toHaveBeenCalledTimes(1);

  await act(async () => root.unmount());
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await open();
  await type(label, words);
  expect(hasDirtyUnsavedGuard()).toBe(true);
  await escape();
  expect(asked()).toBe(true);
  await tap("Keep editing");
  expect(value()).toBe(words);
  await tap("Close");
  expect(asked()).toBe(true);
  expect(closed).toHaveBeenCalledTimes(1);
  await tap("Discard");
  expect(closed).toHaveBeenCalledTimes(2);
  expect(hasDirtyUnsavedGuard()).toBe(false);
}
const input = (selector: string) => () => document.querySelector<HTMLInputElement>(selector)!.value;

async function spa() {
  const staffId = await desk.me.mutation(api.services.commands.createStaff.createStaff, {
    name: "Mali", role: "Therapist", color: "green", workingHours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start: "09:00", end: "18:00" })), breaks: [],
  });
  await desk.me.mutation(api.services.commands.createService.createService, {
    name: "Thai", slug: "thai", category: "Spa", description: "", currency: "THB", bufferMin: 0, durationMin: 60, price: 100_000, staffIds: [staffId],
  });
  return { services: await desk.me.query(api.services.admin.listServices, {}), staff: await desk.me.query(api.services.admin.listStaff, {}) };
}

describe("typed work is asked about", () => {
  it("New appointment", async () => {
    const data = await spa();
    await asksOnlyForTyping(
      () => show((close) => createElement(NewAppointmentDialog, { draft: { date: "2027-02-01" }, ...data, onClose: close, onCreated: vi.fn() })),
      "Guest name", "Anna", input("#na-name"));
  });

  it("New appointment: a phone alone is typing too", async () => {
    const data = await spa();
    await show((close) => createElement(NewAppointmentDialog, { draft: { date: "2027-02-01" }, ...data, onClose: close, onCreated: vi.fn() }));
    await type("Phone", "0811111111");
    await escape();
    expect(asked()).toBe(true);
  });

  it("a new package", async () => {
    await asksOnlyForTyping(
      () => show((close) => createElement(PackageEditor, { item: null, defaultDays: 180, passOnAllowed: true, splitRule: "voucher_face_value", onClose: close, onSaved: vi.fn() })),
      "Name", "Massage 5", input('[data-testid="package-editor"] input'));
  });

  it("a new service", async () => {
    await asksOnlyForTyping(
      () => show((close) => createElement(ServiceDialog, { staff: [], onClose: close })),
      "Name", "Hot stone", input("#sv-name"));
  });

  it("a partner invite", async () => {
    await asksOnlyForTyping(
      () => show((close) => createElement(InvitePartnerSheet, { open: true, onOpenChange: close, campaigns: [], onInvited: vi.fn() })),
      "Name", "Desk Example", input("#invite-name"));
  });

  it("an approved fact", async () => {
    await asksOnlyForTyping(
      () => show((close) => createElement(BusinessFactFormDialog, { target: {}, properties: [], onClose: close })),
      "Fact", "Breakfast is at seven.", input("#fact-body"));
  });

  // Finding 472.
  it("the therapist editor", async () => {
    await spa();
    const access = { ...staffAccessFor("owner"), capabilities: { ...staffAccessFor("owner").capabilities, manageTeam: false } };
    await desk.render(root, createElement(StaffAccessProvider, { access }, createElement(AdminStaffServicesManager, { section: "staff" })));
    await settle();
    await tap("Edit Mali");
    await type("Name", "Mali Gold");
    await escape();
    expect(asked()).toBe(true);
    await tap("Keep editing");
    expect(document.querySelector<HTMLInputElement>("#st-name")?.value).toBe("Mali Gold");
  });

  // Finding 473.
  it("time off for several people", async () => {
    const { staff } = await spa();
    await show((close) => createElement(BulkTimeOffDialog, { staff, onClose: close }));
    await act(async () => document.querySelector<HTMLElement>("[role='checkbox'], input[type='checkbox']")!.click());
    await escape();
    expect(asked()).toBe(true);
    await tap("Discard");
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it("a saved fact closes without the question", async () => {
    await show((close) => createElement(BusinessFactFormDialog, { target: {}, properties: [], onClose: close }));
    await type("Title", "Breakfast");
    await type("Fact", "Breakfast is at seven.");
    await type("Words guests might use", "breakfast");
    await type("Source", "Owner");
    await act(async () => document.querySelector("form")!.requestSubmit());
    await settle();
    expect(closed).toHaveBeenCalledTimes(1);
    expect(asked()).toBe(false);
    expect(hasDirtyUnsavedGuard()).toBe(false);
    expect(button("Discard")).toBeUndefined();
  });
});
