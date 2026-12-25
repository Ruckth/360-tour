// @vitest-environment happy-dom
import { act, createElement, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ isLoaded: true, sessionId: "one" as string | null }));
vi.mock("@clerk/tanstack-react-start", () => ({ useAuth: () => ({ ...auth }) }));
vi.mock("@/components/admin/customer-visit/steps/hand-over/LockedScreen", () => ({ default: () => createElement("p", null, "Locked form") }));

const { default: HandOverGate } = await import("@/components/admin/customer-visit/steps/hand-over/HandOverGate");
const { startHandOver, endHandOver } = await import("@/components/admin/customer-visit/steps/hand-over/lock");

let root: Root, host: HTMLElement;
const control: { type: (value: string) => void } = { type: () => {} };
function Page() {
  const [draft, setDraft] = useState("");
  useEffect(() => { control.type = setDraft; }, []);
  return createElement("p", { id: "page" }, `Staff page ${draft}`);
}
const draw = () => act(async () => root.render(createElement(HandOverGate, null, createElement(Page))));
const page = () => document.getElementById("page");
const hidden = () => page()!.style.display === "none" || !!page()!.closest("[hidden]");
const lockNow = () => act(async () => startHandOver({ session: "one", email: "staff@example.com", visit: "a_k1", customerId: "example", formKey: "f" }));

beforeEach(() => {
  Object.assign(auth, { isLoaded: true, sessionId: "one" });
  localStorage.clear();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); document.body.innerHTML = ""; });

it("hides a page already on screen and what floats beside it, and gives back what was typed", async () => {
  const floating = document.body.appendChild(document.createElement("div"));
  await draw();
  await act(async () => control.type("with a draft"));
  await lockNow();
  await vi.waitFor(() => expect(document.body.textContent).toContain("Locked form"));
  expect(hidden()).toBe(true);
  expect([floating.hidden, floating.inert]).toEqual([true, true]);
  await act(async () => endHandOver());
  expect(hidden()).toBe(false);
  expect(page()!.textContent).toBe("Staff page with a draft");
  expect([floating.hidden, floating.inert]).toEqual([false, false]);
});

it("leaves the locked screen's own panels alone, such as the one for the staff code", async () => {
  await draw();
  await lockNow();
  await vi.waitFor(() => expect(document.body.textContent).toContain("Locked form"));
  const code = document.body.appendChild(document.createElement("div"));
  await act(async () => { await new Promise((done) => setTimeout(done, 0)); });
  expect([code.hidden, code.inert]).toEqual([false, false]);
});

it("never draws the page when the lock was there first", async () => {
  await lockNow();
  await draw();
  await vi.waitFor(() => expect(host.textContent).toContain("Locked form"));
  expect(page()).toBeNull();
});

it("stays on a reload and lifts, code and all, on a new sign-in only", async () => {
  localStorage.setItem("visitHandOverCode:staff@example.com", "salt:hash");
  await lockNow();
  await draw();
  expect(page()).toBeNull();
  auth.sessionId = "two";
  await draw();
  expect(page()!.textContent).toContain("Staff page");
  expect(localStorage.length).toBe(0);
});

it("lifts a lock it can't read on the next sign-in, not on this one", async () => {
  localStorage.setItem("visitHandOver", "{broken");
  await draw();
  await vi.waitFor(() => expect(host.textContent).toContain("Locked form"));
  expect(page()).toBeNull();
  auth.sessionId = null;
  await draw();
  auth.sessionId = "two";
  await draw();
  expect(page()).not.toBeNull();
  expect(localStorage.getItem("visitHandOver")).toBeNull();
});
