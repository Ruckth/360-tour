// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { api } from "convex/_generated/api";
import { FixtureProvider } from "../support/convex-client";
import { createFixtureBackend } from "../support/checkout-backend";

vi.mock("@/platform/navigation", () => import("../browser/navigation-mock"));
vi.mock("@/components/admin/staff-access", () => ({ useStaffAccess: () => ({ capabilities: { checkout: true } }) }));

const { useSignOutGate } = await import("@/components/admin/sign-out-payments");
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
