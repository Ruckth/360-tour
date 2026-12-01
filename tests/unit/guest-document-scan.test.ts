// @vitest-environment happy-dom

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import GuestDocumentScan from "@/components/admin/intake/GuestDocumentScan";

const { readGuestDocument } = vi.hoisted(() => ({ readGuestDocument: vi.fn() }));
vi.mock("@/lib/intake/capture-document", () => ({
  captureFrame: vi.fn(),
  readPhoto: () => Promise.resolve(document.createElement("canvas")),
  watchSteadyFrame: vi.fn(),
}));
vi.mock("@/lib/intake/document-reader", () => ({ readGuestDocument }));

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  readGuestDocument.mockReset();
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

function button(label: string) {
  const control = [...document.querySelectorAll("button")].find((candidate) => candidate.textContent === label);
  if (!control) throw new Error("Missing button " + label);
  return control;
}

async function click(label: string) {
  await act(async () => button(label).click());
}

async function choosePhoto() {
  const picker = document.querySelector('input[type="file"]');
  if (!picker) throw new Error("Missing document upload");
  await act(async () => {
    Object.defineProperty(picker, "files", { configurable: true, value: [new File([], "fixture.jpg", { type: "image/jpeg" })] });
    picker.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

it("reports a single corrected attempt using field keys only, after local approval", async () => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const onApply = vi.fn();
  const onMetric = vi.fn();
  readGuestDocument.mockResolvedValue({ values: { legalName: "Synthetic name" }, warnings: [] });
  try {
    await act(async () => root.render(createElement(GuestDocumentScan, {
      guestKey: "synthetic-occupant", documents: ["passport"], fields: [{ key: "legalName", label: "Legal name" }],
      values: {}, onApply, onMetric,
    })));
    await click("Scan ID or passport");
    await choosePhoto();
    const input = document.querySelector<HTMLInputElement>('input[type="text"]');
    if (!input) throw new Error("Missing suggested legal name");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "Corrected synthetic name");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(onMetric).not.toHaveBeenCalled();
    await click("Use details for this guest");
    expect(onApply).toHaveBeenCalledExactlyOnceWith({ legalName: "Corrected synthetic name" });
    expect(onMetric).toHaveBeenCalledExactlyOnceWith("passport", "touch", {
      type: "attempt", outcome: "applied", latency: expect.any(String), corrections: ["legalName"],
    });
  } finally {
    await act(async () => root.unmount());
  }
});

it("reports manual fallback after an unreadable attempt without applying details", async () => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const onApply = vi.fn();
  const onMetric = vi.fn();
  readGuestDocument.mockResolvedValue({ values: {}, warnings: [] });
  try {
    await act(async () => root.render(createElement(GuestDocumentScan, {
      guestKey: "synthetic-occupant", documents: ["passport"], fields: [], values: {}, onApply, onMetric,
    })));
    await click("Scan ID or passport");
    await choosePhoto();
    await click("Enter manually");
    expect(onApply).not.toHaveBeenCalled();
    expect(onMetric.mock.calls).toEqual([
      ["passport", "touch", { type: "attempt", outcome: "unreadable", latency: expect.any(String), corrections: [] }],
      ["passport", "touch", { type: "manualFallback", reason: "unreadable" }],
    ]);
  } finally {
    await act(async () => root.unmount());
  }
});

it("releases camera tracks if permission resolves after the scan is cancelled", async () => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const permission = Promise.withResolvers<{ getTracks: () => { stop: () => void }[] }>();
  const stop = vi.fn();
  const onApply = vi.fn();
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: () => permission.promise } });
  try {
    await act(async () => root.render(createElement(GuestDocumentScan, {
      guestKey: "initial-guest", documents: ["passport"], fields: [], values: {}, onApply, onMetric: vi.fn(),
    })));
    await click("Scan ID or passport");
    await click("Use camera");
    await click("Cancel");
    await act(async () => permission.resolve({ getTracks: () => [{ stop }] }));
    expect(stop).toHaveBeenCalledExactlyOnceWith();
    expect(document.querySelector("video")).toBeNull();
    expect(onApply).not.toHaveBeenCalled();
  } finally {
    Reflect.deleteProperty(navigator, "mediaDevices");
    await act(async () => root.unmount());
  }
});

it("discards a late OCR result and frees its image immediately when changing guests", async () => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const late = Promise.withResolvers<{ values: Record<string, string>; warnings: string[] }>();
  const started = Promise.withResolvers<{ canvas: HTMLCanvasElement; signal: AbortSignal }>();
  const onApply = vi.fn();
  const onMetric = vi.fn();
  readGuestDocument.mockImplementationOnce((canvas: HTMLCanvasElement, _kind: string, _fields: string[], signal: AbortSignal) => {
    started.resolve({ canvas, signal });
    return late.promise;
  });
  const props = { documents: ["passport"], fields: [{ key: "legalName", label: "Legal name" }], values: {}, onApply, onMetric };
  try {
    await act(async () => root.render(createElement(GuestDocumentScan, { ...props, guestKey: "initial-guest" })));
    await click("Scan ID or passport");
    await choosePhoto();
    const { canvas, signal } = await started.promise;
    expect(canvas.width).toBeGreaterThan(0);
    await act(async () => root.render(createElement(GuestDocumentScan, { ...props, guestKey: "next-guest" })));
    expect(signal.aborted).toBe(true);
    expect([canvas.width, canvas.height]).toEqual([0, 0]);
    await act(async () => late.resolve({ values: { legalName: "Stale suggestion" }, warnings: [] }));
    expect(button("Use details for this guest").disabled).toBe(true);
    expect(document.querySelector('input[type="text"]')).toBeNull();
    expect(onApply).not.toHaveBeenCalled();
    expect(onMetric).toHaveBeenCalledExactlyOnceWith("passport", "touch", expect.objectContaining({ outcome: "cancelled" }));
  } finally {
    await act(async () => root.unmount());
  }
});

function nameInput() {
  const field = [...document.querySelectorAll<HTMLInputElement>('input[type="text"]')]
    .find((input) => input.closest("label")?.textContent?.includes("Legal name"));
  if (!field) throw new Error("Missing legal name suggestion");
  return field;
}

async function correctName(value: string) {
  const input = nameInput();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const documentFields = [{ key: "legalName", label: "Legal name" }, { key: "documentNumber", label: "Document number" }];
const sampleRead = (legalName: string, documentNumber = "") => ({ values: { legalName, ...(documentNumber ? { documentNumber } : {}) }, warnings: [] });

it("clears the previous preview on retry and carries reviewed edits only for the matching document number and name", async () => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const retry = Promise.withResolvers<ReturnType<typeof sampleRead>>();
  const onApply = vi.fn();
  readGuestDocument.mockResolvedValueOnce(sampleRead("First OCR name", "TEST001"))
    .mockReturnValueOnce(retry.promise)
    .mockResolvedValueOnce(sampleRead("Different document", "TEST001"));
  try {
    await act(async () => root.render(createElement(GuestDocumentScan, {
      guestKey: "initial-guest", documents: ["passport"], fields: documentFields, values: {}, onApply, onMetric: vi.fn(),
    })));
    await click("Scan ID or passport");
    await choosePhoto();
    await correctName("Manually corrected name");
    const canvas = document.querySelector<HTMLCanvasElement>('canvas[aria-label="Captured document for review"]');
    if (!canvas) throw new Error("Missing image preview");
    expect(canvas.width).toBeGreaterThan(0);
    await choosePhoto();
    expect([canvas.width, canvas.height]).toEqual([0, 0]);
    expect(button("Use details for this guest").disabled).toBe(true);
    await act(async () => retry.resolve(sampleRead(" first  OCR name ", "test-001")));
    expect(nameInput().value).toBe("Manually corrected name");
    await choosePhoto();
    expect(nameInput().value).toBe("Different document");
    await click("Use details for this guest");
    expect(onApply).toHaveBeenCalledExactlyOnceWith({ legalName: "Different document", documentNumber: "TEST001" });
    expect([canvas.width, canvas.height]).toEqual([0, 0]);
  } finally {
    await act(async () => root.unmount());
  }
});

it("blocks mismatched and unverified documents when a document number is already on the draft", async () => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const onApply = vi.fn();
  readGuestDocument.mockResolvedValueOnce(sampleRead("Other guest", "TEST002"))
    .mockResolvedValueOnce(sampleRead("Unverified guest"))
    .mockResolvedValueOnce(sampleRead("Matching guest", "test-001"));
  try {
    await act(async () => root.render(createElement(GuestDocumentScan, {
      guestKey: "initial-guest", documents: ["passport"], fields: documentFields, values: { documentType: "passport", documentNumber: "TEST001" },
      onApply, onMetric: vi.fn(),
    })));
    await click("Scan ID or passport");
    await choosePhoto();
    expect(document.body.textContent).toContain("could not be matched");
    expect(button("Use details for this guest").disabled).toBe(true);
    await choosePhoto();
    expect(button("Use details for this guest").disabled).toBe(true);
    await choosePhoto();
    await click("Use details for this guest");
    expect(onApply).toHaveBeenCalledExactlyOnceWith({ legalName: "Matching guest", documentNumber: "TEST001" });
  } finally {
    await act(async () => root.unmount());
  }
});
