// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { Id } from "convex/_generated/dataModel";

// Signing out while photos are not saved (audit 3). Clerk's account button is a stand-in here.
const signOut = vi.fn(async () => {});
const asked = vi.fn<(options: { title: string }) => Promise<boolean>>(async () => false);
vi.mock("@clerk/tanstack-react-start", () => {
  function MenuItems({ children }: { children?: ReactNode }) { return createElement("div", null, children); }
  function Action({ label, onClick }: { label: string; onClick: () => void }) { return createElement("button", { onClick }, label); }
  function UserButton({ children }: { children?: ReactNode }) { return createElement("div", null, "Account", children); }
  UserButton.MenuItems = MenuItems;
  UserButton.Action = Action;
  return { UserButton, useClerk: () => ({ signOut }), useAuth: () => ({ getToken: async () => null }) };
});
vi.mock("@/components/admin/ConfirmDialog", () => ({ useConfirm: () => asked }));
vi.mock("@/components/admin/staff-access", () => ({ useStaffAccess: () => ({ email: "narin@example.com" }) }));

it("asks before signing out with unsaved photos, then throws them away", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  URL.createObjectURL = () => "blob:invented";
  URL.revokeObjectURL = () => {};
  vi.stubGlobal("fetch", async () => { throw new TypeError("offline"); });
  const queue = await import("@/components/admin/customer-visit/files/queue");
  const { AccountButton } = await import("@/components/admin/customer-visit/files/pieces/AccountButton");
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () => root.render(createElement(AccountButton)));
  const leave = () => act(async () => host.querySelector("button")!.click());
  // Nothing waiting: it signs out without a question.
  await leave();
  expect([asked.mock.calls.length, signOut.mock.calls.length]).toEqual([0, 1]);
  signOut.mockClear();
  const deps = { getToken: async () => null, begin: async () => ({ ticket: "t" }) };
  await act(async () => queue.enqueue("narin@example.com", deps, [{ customerId: "c" as Id<"customers">, takenAt: 1, prepared: { file: new Blob(["x"]), thumb: null }, purpose: { kind: "photo", area: "massage" } }]));
  await leave();
  expect(asked.mock.calls[0]![0].title).toBe("1 photo or file is not saved yet");
  expect([signOut.mock.calls.length, queue.unsentCount()]).toEqual([0, 1]);
  asked.mockResolvedValueOnce(true);
  await leave();
  expect([signOut.mock.calls.length, queue.unsentCount()]).toEqual([1, 0]);
  root.unmount();
  vi.unstubAllGlobals();
});
