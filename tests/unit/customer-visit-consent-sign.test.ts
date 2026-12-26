// @vitest-environment happy-dom
import { act, createElement, useImperativeHandle, type Ref } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SignatureHandle } from "@/components/admin/customer-visit/forms/SignaturePad";

const state = vi.hoisted(() => ({ png: null as Blob | null, saved: [] as Record<string, unknown>[] }));
vi.mock("convex/react", () => ({ useMutation: () => async (args: Record<string, unknown>) => { state.saved.push(args); } }));
vi.mock("@/components/admin/customer-visit/files/upload", () => ({ useUploadCustomerFile: () => async () => "file-1" }));
/** The pad: a tap signs on it, and its picture is `state.png`. */
vi.mock("@/components/admin/customer-visit/forms/SignaturePad", () => ({
  default: function Pad({ ref, onInk }: { ref: Ref<SignatureHandle>; onInk: (ink: boolean) => void }) {
    useImperativeHandle(ref, () => ({ toPng: async () => state.png }));
    return createElement("button", { onClick: () => onInk(true) }, "Pad");
  },
}));

const { AskSheet } = await import("@/components/admin/customer-visit/health/ConsentPanel");
const { ConfirmProvider } = await import("@/components/admin/ConfirmDialog");

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.assign(state, { png: null, saved: [] });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const button = (name: string) => [...document.querySelectorAll("button")].find((item) => item.textContent === name)!;
const tap = (name: string) => act(async () => button(name).click());

it("a signature that couldn't be read is asked for again, in words, on an empty pad", async () => {
  const onClose = vi.fn();
  await act(async () => root.render(createElement(ConfirmProvider, null, createElement(AskSheet, { customerId: "c1" as never, standing: null, preferred: "en", canSign: true, onClose }))));
  await vi.waitFor(async () => { await act(async () => {}); expect(button("Sign here").disabled).toBe(false); });
  await tap("Sign here");
  await tap("Pad");
  await tap("Save signature");
  expect(document.querySelector("[role=alert]")!.textContent).toBe("Sign again, then save.");
  expect(button("Save signature").disabled).toBe(true);
  expect(state.saved).toEqual([]);
  state.png = new Blob(["ink"]);
  await tap("Pad");
  await tap("Save signature");
  expect(state.saved).toMatchObject([{ state: "agreed", how: "signed", signatureFileId: "file-1" }]);
  expect(onClose).toHaveBeenCalledOnce();
});
