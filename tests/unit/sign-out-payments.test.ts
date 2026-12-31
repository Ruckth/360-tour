// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { api } from "convex/_generated/api";
import { FixtureProvider } from "../support/convex-client";
import { createFixtureBackend } from "../support/checkout-backend";

vi.mock("@/platform/navigation", () => import("../browser/navigation-mock"));
vi.mock("@/components/admin/staff-access", () => ({ useStaffAccess: () => ({ capabilities: { checkout: true }, email: "mint@example.com" }) }));
const { released, signedOut } = vi.hoisted(() => ({ released: vi.fn(), signedOut: vi.fn() }));
vi.mock("@/lib/react/held-session", () => ({ releaseSession: released }));
// Clerk's button signs out when pressed; the menu presses a hidden one once nothing stands in the way.
vi.mock("@clerk/tanstack-react-start", () => ({ SignOutButton: ({ children }: { children: React.ReactElement<{ ref?: (button: HTMLButtonElement | null) => void }> }) => createElement("span", { onClick: signedOut }, children) }));
vi.mock("@/components/admin/waiting-transfers", () => ({ useWaitingTransfers: () => undefined }));
vi.mock("@/components/staff-pay/use-my-pay", () => ({ useMyPayAvailable: () => false }));
vi.mock("@/platform/link", () => ({ default: (props: Record<string, unknown>) => createElement("a", props) }));

const { useSignOutGate } = await import("@/components/admin/sign-out-payments");
const { CashierAccountMenu } = await import("@/components/admin/CashierAccountMenu");
const bill = { orderId: "bill1", attemptId: "attempt1", title: "Order #7", tillId: "thistill", tillLabel: "Till AB12", who: "Mint", mine: true, state: "waiting", method: "promptpay", amount: 120000 };

it("asks to finish or hand over this till's open payments before signing out, and only those", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  localStorage.setItem("checkout.tillId", "thistill");
  const backend = await createFixtureBackend();
  let rows: unknown[] = [{ ...bill, orderId: "other", tillId: "another" }, { ...bill, orderId: "theirs", mine: false }];
  vi.spyOn(backend.client, "query").mockImplementation((() => Promise.resolve(rows)) as never);
  void api;
  const leave = vi.fn();
  function Menu() {
    const gate = useSignOutGate();
    return createElement("div", null, createElement("button", { onClick: () => void gate.guard(leave) }, "Sign out"), gate.dialog);
  }
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(createElement(FixtureProvider, { backend }, createElement(Menu))));
  const click = () => act(async () => { document.querySelector("button")!.click(); });
  await click();
  expect(leave).toHaveBeenCalledTimes(1);
  rows = [bill];
  await click();
  expect(leave).toHaveBeenCalledTimes(1);
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain("Order #7");
  expect(dialog.textContent).toContain("Waiting ฿1,200 PromptPay");
  const names = [...dialog.querySelectorAll("a, button")].map((el) => el.textContent?.trim());
  expect(names).toEqual(expect.arrayContaining(["Finish", "Hand over", "Sign out anyway"]));
  await act(async () => [...dialog.querySelectorAll("button")].find((el) => el.textContent === "Sign out anyway")!.click());
  expect(leave).toHaveBeenCalledTimes(2);
  await act(async () => root.unmount());
});

it("lets go of the page and signs out only after the question about an open payment is answered", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  localStorage.setItem("checkout.tillId", "thistill");
  const backend = await createFixtureBackend();
  vi.spyOn(backend.client, "query").mockImplementation((() => Promise.resolve([bill])) as never);
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(createElement(FixtureProvider, { backend }, createElement(CashierAccountMenu))));
  await act(async () => { document.querySelector<HTMLButtonElement>('[aria-label="Account menu"]')!.click(); });
  await act(async () => { [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent?.includes("Sign out"))!.click(); });
  expect(document.querySelector('[role="dialog"]')!.textContent).toContain("A payment is still open on this till");
  expect(released).not.toHaveBeenCalled();
  expect(signedOut).not.toHaveBeenCalled();
  await act(async () => { [...document.querySelectorAll("button")].find((el) => el.textContent === "Sign out anyway")!.click(); });
  expect(released).toHaveBeenCalledTimes(1);
  expect(signedOut).toHaveBeenCalledTimes(1);
  await act(async () => root.unmount());
});
