// @vitest-environment happy-dom
import { ConvexError } from "convex/values";
import { getFunctionName } from "convex/server";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

/** The form on a handed-over device: only for whom it was handed to, also after a reload. */
const server = vi.hoisted(() => ({ about: "customer-1", asked: [] as Record<string, unknown>[], sent: [] as Record<string, unknown>[] }));
const PAIN = { key: "pain", label: "Any new pain?", type: "yesNo", sensitivity: "plain", required: true };
vi.mock("convex/react", () => ({
  useQuery: (query: unknown, args: Record<string, unknown> | "skip") => {
    if (args === "skip") return undefined;
    if (getFunctionName(query as never) === "visits/access:mine") return { permissions: ["openAll", "treat"] };
    if (getFunctionName(query as never) !== "visits/answers:prepare") return null;
    server.asked.push(args);
    if (args.handedTo !== server.about) throw new ConvexError({ code: "other_customer", message: "This visit is for somebody else now." });
    return {
      name: "Before massage", version: 1, newest: null, kind: "form", need: "treat", area: "massage", canFill: true, questions: [PAIN], date: "2026-12-23", booking: "b",
      customerId: server.about, customerName: "Second Example", warnings: [], keepsHealth: true, openHealth: false, gentle: false, booked: [],
    };
  },
  useMutation: () => async (args: Record<string, unknown>) => { server.sent.push(args); return { answerId: "answer-1", kept: true, visitRevision: 2, warningIds: [] }; },
}));
vi.mock("@clerk/tanstack-react-start", () => ({ useClerk: () => ({ signOut: async () => {} }) }));
vi.mock("@/hooks/use-unsaved-guard", () => ({ useUnsavedGuard: () => ({ confirmDiscard: async () => true }) }));
vi.mock("@/components/admin/customer-visit/files/upload", () => ({ useUploadCustomerFile: () => async () => "file-1" }));
vi.mock("@/components/admin/staff-access", () => ({ useStaffAccess: () => ({ customerSwitches: { health: false } }) }));
vi.mock("@/components/admin/customer-visit/page/WhileOpen", () => ({ default: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/components/admin/ConfirmDialog", () => ({ ConfirmProvider: ({ children }: { children: ReactNode }) => children, useConfirm: () => async () => true }));

const { default: LockedScreen } = await import("@/components/admin/customer-visit/steps/hand-over/LockedScreen");
const { startHandOver, useHandOver, useHandOverFailed } = await import("@/components/admin/customer-visit/steps/hand-over/lock");
const { FORM_ENGLISH } = await import("@/components/admin/customer-visit/forms/form-copy");

let host: HTMLDivElement, root: Root;
function Screen() {
  const lock = useHandOver(), failed = useHandOverFailed("a_1");
  return createElement("div", { "data-failed": failed }, lock ? createElement(LockedScreen, { lock }) : null);
}
const draw = () => act(async () => root.render(createElement(Screen)));
const reload = async () => { await act(async () => root.unmount()); root = createRoot(host); await draw(); };
const failed = () => host.querySelector("[data-failed]")!.getAttribute("data-failed") === "true";
const GIVE_BACK = /give the device back/i;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(console, "error").mockImplementation(() => {});
  localStorage.clear();
  Object.assign(server, { about: "customer-1", asked: [], sent: [] });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  startHandOver({ session: "one", email: "staff@example.com", visit: "a_1", customerId: "customer-1", formKey: "before" });
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("asks the one it was handed to, and says so with the save", async () => {
  await draw();
  expect(host.textContent).toContain("Any new pain?");
  for (const name of ["No", FORM_ENGLISH.ui.save]) await act(async () => [...host.querySelectorAll("button")].find((button) => button.textContent === name)!.click());
  expect(server.sent).toMatchObject([{ handedOver: true, answers: { pain: false } }]);
  expect(failed()).toBe(false);
});

it.each(["while it is open", "before a reload"])("the visit given to somebody else %s: no question, no name, the device goes back and staff are told", async (when) => {
  if (when === "while it is open") await draw();
  server.about = "customer-2";
  await (when === "while it is open" ? act(async () => startHandOver({ session: "one", email: "staff@example.com", visit: "a_1", customerId: "customer-1", formKey: "before" })) : draw());
  await reload();
  expect(host.textContent).toMatch(GIVE_BACK);
  expect(host.textContent).not.toMatch(/Any new pain|Example|somebody else/);
  expect(host.querySelector("input")).toBeNull();
  expect(failed()).toBe(true);
  // Staff get back in as ever.
  expect([...host.querySelectorAll("button")].map((button) => button.textContent)).toContain("Staff");
});

it("a lock from before it kept whose it is asks for the device back and asks the server nothing", async () => {
  localStorage.setItem("visitHandOver", JSON.stringify({ session: "one", email: "staff@example.com", visit: "a_1", formKey: "before", tries: 0 }));
  await draw();
  expect(host.textContent).toMatch(GIVE_BACK);
  expect(server.asked).toEqual([]);
});
