// @vitest-environment happy-dom
import { act } from "../support/checkout-act";
import { createElement, useSyncExternalStore } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getFunctionName, type FunctionReference } from "convex/server";
import { resetTillAdmission, tillLoad, useCommerceAccess } from "@/components/checkout/pay-desk-backend";
import { rememberTill } from "@/components/checkout/pay-desk";

/*
 * What this device may sell comes in one answer, with the branches; becoming a till runs beside it and
 * only taking payment waits for it. This fake convex/react re-renders only when an answer changes, as
 * Convex does, so a step that changes no React state would leave the panel on loading.
 */

vi.mock("convex/react", () => ({
  useQuery: (ref: FunctionReference<"query">, args: unknown) => fake.useQuery(ref, args),
  useMutation: (ref: FunctionReference<"mutation">) => fake.useMutation(ref),
}));

const DEVICE = "front-desk-ipad-0000000000000001";
const TILL = "till-front-desk";
const BRANCH = { _id: "branch-resort", name: "Resort" };
let root: Root;
let till: { tillId: string; retired: boolean } | null;
let answer: unknown;
let sent: unknown[];
let acknowledging: { resolve: () => void; reject: (error: Error) => void } | null;
const listeners = new Set<() => void>();
const serve = () => {
  answer = { settingsRevision: 7, switches: { products: "everyone" }, canSell: { products: true }, branches: [BRANCH], till };
  listeners.forEach((fn) => fn());
};
const fake = {
  useQuery: (ref: FunctionReference<"query">, args: unknown) => {
    useSyncExternalStore((fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; }, () => answer);
    expect(getFunctionName(ref)).toBe("commerce/settings:getAccess");
    expect(args).toEqual({ deviceKey: DEVICE });
    return answer;
  },
  useMutation: (ref: FunctionReference<"mutation">) => {
    expect(getFunctionName(ref)).toBe("commerce/tills:acknowledge");
    return (args: unknown) => new Promise((resolve, reject) => {
      sent.push(args);
      acknowledging = {
        resolve: () => { till = { tillId: TILL, retired: false }; resolve({ tillId: TILL }); serve(); },
        reject,
      };
    });
  },
};

/** Two readers, as the products tab and the pay panel each read access. */
function Reader() {
  const access = useCommerceAccess();
  return createElement("p", null, access ? `${access.branches.map((branch) => branch.name).join()} · products ${access.canSell.products} · pay ${access.pay}` : "loading");
}
const shown = () => [...document.querySelectorAll("p")].map((node) => node.textContent);
const both = (text: string) => [text, text];
const step = (work: () => void) => act(async () => { work(); await Promise.resolve(); });

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.setItem("checkout.deviceKey", DEVICE);
  till = null;
  answer = undefined;
  sent = [];
  acknowledging = null;
  resetTillAdmission();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  localStorage.clear();
  vi.unstubAllGlobals();
});
const open = () => act(async () => root.render(createElement("div", null, createElement(Reader), createElement(Reader))));

it("shows what a new device sells before it is a till, and lets it take payment once it is", async () => {
  await open();
  expect(shown()).toEqual(both("loading"));
  expect(sent).toEqual([]);
  await step(serve);
  // Products can be sold now; only payment waits, and nothing names a till the server hasn't admitted.
  expect(shown()).toEqual(both("Resort · products true · pay loading"));
  expect(tillLoad()).toEqual({});
  expect(sent).toEqual([{ deviceKey: DEVICE }]);
  await step(() => acknowledging!.resolve());
  expect(shown()).toEqual(both("Resort · products true · pay ready"));
  expect(tillLoad()).toEqual({ load: { tillId: TILL, deviceKey: DEVICE } });
  expect(sent).toHaveLength(1);
});

it("takes payment at once on a device that is a till already, asking for nothing more", async () => {
  till = { tillId: TILL, retired: false };
  rememberTill(TILL as never);
  await open();
  await step(serve);
  expect(shown()).toEqual(both("Resort · products true · pay ready"));
  expect(sent).toEqual([]);
});

it("uses the server's till for this device, not another one the browser remembers", async () => {
  till = { tillId: TILL, retired: false };
  rememberTill("till-of-another-day" as never);
  await open();
  await step(serve);
  expect(shown()).toEqual(both("Resort · products true · pay ready"));
  expect(tillLoad()).toEqual({ load: { tillId: TILL, deviceKey: DEVICE } });
});

it("keeps selling but asks for a reload when the device couldn't become a till, without asking again and again", async () => {
  await open();
  await step(serve);
  await step(() => acknowledging!.reject(new Error("Connection lost")));
  expect(shown()).toEqual(both("Resort · products true · pay reload"));
  await step(serve);
  expect(sent).toHaveLength(1);
});

it("never makes a retired device a till again", async () => {
  till = { tillId: TILL, retired: true };
  rememberTill(TILL as never);
  await open();
  await step(serve);
  expect(shown()).toEqual(both("Resort · products true · pay retired"));
  expect(sent).toEqual([]);
});
