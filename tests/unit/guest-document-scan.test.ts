// @vitest-environment happy-dom

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { watchSteadyFrame } from "@/lib/intake/capture-document";
import GuestDocumentScan from "@/components/admin/intake/GuestDocumentScan";

const { readGuestDocument } = vi.hoisted(() => ({ readGuestDocument: vi.fn() }));
vi.mock("@/lib/intake/capture-document", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/intake/capture-document")>(),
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
    expect(button("Opening camera…").disabled).toBe(true);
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
    expect(document.body.textContent).not.toContain("Use details for this guest");
    expect(document.querySelector('input[type="text"]')).toBeNull();
    expect(onApply).not.toHaveBeenCalled();
    expect(onMetric).toHaveBeenCalledExactlyOnceWith("passport", "touch", expect.objectContaining({ outcome: "cancelled" }));
  } finally {
    await act(async () => root.unmount());
  }
});

function nameInput() {
  const field = [...document.querySelectorAll<HTMLInputElement>('input[type="text"]')]
    .find((input) => Array.from(input.labels ?? []).some(label => label.textContent === "Legal name"));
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
    const expand = document.querySelector<HTMLButtonElement>('button[aria-controls="' + canvas.id + '"]');
    expect(expand?.getAttribute("aria-expanded")).toBe("false");
    await act(async () => expand?.click());
    expect(expand?.getAttribute("aria-expanded")).toBe("true");
    await choosePhoto();
    expect(canvas.hidden).toBe(false);
    expect(document.body.textContent).not.toContain("Use details for this guest");
    await act(async () => retry.resolve(sampleRead(" first  OCR name ", "test-001")));
    expect(nameInput().value).toBe("Manually corrected name");
    expect(document.querySelector('button[aria-controls="' + canvas.id + '"]')?.getAttribute("aria-expanded")).toBe("false");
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
    expect(document.body.textContent).not.toContain("Use details for this guest");
    await choosePhoto();
    expect(document.body.textContent).not.toContain("Use details for this guest");
    await choosePhoto();
    await click("Use details for this guest");
    expect(onApply).toHaveBeenCalledExactlyOnceWith({ legalName: "Matching guest", documentNumber: "TEST001" });
  } finally {
    await act(async () => root.unmount());
  }
});

it("opens a touch camera once, waits for a usable frame, and releases an interrupted stream", async () => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const track = Object.assign(new EventTarget(), { stop: vi.fn() });
  const stream = Object.assign(new MediaStream(), { getTracks: () => [track], getVideoTracks: () => [track] });
  const getUserMedia = vi.fn().mockResolvedValue(stream);
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia } });
  try {
    await act(async () => root.render(createElement(GuestDocumentScan, {
      guestKey: "pending", documents: ["passport"], fields: documentFields, values: {}, onApply: vi.fn(), onMetric: vi.fn(),
    })));
    await click("Scan ID or passport");
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(button("Capture photo").disabled).toBe(true);
    const video = document.querySelector("video")!;
    await act(async () => { document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(); });
    expect(watchSteadyFrame).not.toHaveBeenCalled();
    await act(async () => { video.dispatchEvent(new Event("loadeddata")); });
    expect(button("Capture photo").disabled).toBe(true);
    Object.defineProperties(video, { videoWidth: { value: 1280 }, videoHeight: { value: 720 }, readyState: { value: 2 } });
    await act(async () => { video.dispatchEvent(new Event("resize")); });
    expect(watchSteadyFrame).toHaveBeenCalledOnce();
    expect(button("Capture photo").disabled).toBe(false);
    await act(async () => { track.dispatchEvent(new Event("ended")); });
    expect(track.stop).toHaveBeenCalledOnce();
    expect(document.querySelector("video")).toBeNull();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Camera paused");
    expect(button("Choose photo").disabled).toBe(false);
  } finally {
    Reflect.deleteProperty(navigator, "mediaDevices");
    await act(async () => root.unmount());
  }
});

it("keeps photo upload and manual entry available when camera permission is denied", async () => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {
    getUserMedia: () => Promise.reject(new DOMException("Denied", "NotAllowedError")),
  } });
  const onMetric = vi.fn();
  try {
    await act(async () => root.render(createElement(GuestDocumentScan, {
      guestKey: "pending", documents: ["passport"], fields: [], values: {}, onApply: vi.fn(), onMetric,
    })));
    await click("Scan ID or passport");
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Allow camera access");
    expect(button("Choose photo").disabled).toBe(false);
    await click("Enter manually");
    expect(onMetric).toHaveBeenCalledWith("passport", "touch", { type: "manualFallback", reason: "cameraUnavailable" });
  } finally {
    Reflect.deleteProperty(navigator, "mediaDevices");
    await act(async () => root.unmount());
  }
});

it("retains a reviewed change to the original draft after a matching retake", async () => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  readGuestDocument.mockResolvedValue(sampleRead("OCR NAME", "TEST001"));
  try {
    await act(async () => root.render(createElement(GuestDocumentScan, {
      guestKey: "pending", documents: ["passport"], fields: documentFields,
      values: { legalName: "Earlier draft" }, onApply: vi.fn(), onMetric: vi.fn(),
    })));
    await click("Scan ID or passport");
    await choosePhoto();
    expect(nameInput().value).toBe("Earlier draft");
    await correctName("Reviewed spelling");
    await choosePhoto();
    expect(nameInput().value).toBe("Reviewed spelling");
  } finally {
    await act(async () => root.unmount());
  }
});

it.each(["hidden", "ended"])("discards a camera that is %s when permission resolves", async reason => {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const permission = Promise.withResolvers<MediaStream>();
  const track = Object.assign(new EventTarget(), { readyState: reason === "ended" ? "ended" : "live", stop: vi.fn() });
  const stream = Object.assign(new MediaStream(), { getTracks: () => [track], getVideoTracks: () => [track] });
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: () => permission.promise } });
  try {
    await act(async () => root.render(createElement(GuestDocumentScan, {
      guestKey: "pending", documents: ["passport"], fields: [], values: {}, onApply: vi.fn(), onMetric: vi.fn(),
    })));
    await click("Scan ID or passport");
    if (reason === "hidden") Object.defineProperty(document, "hidden", { configurable: true, value: true });
    await act(async () => permission.resolve(stream));
    expect(track.stop).toHaveBeenCalledOnce();
    expect(document.querySelector("video")).toBeNull();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Camera paused");
  } finally {
    if (reason === "hidden") Reflect.deleteProperty(document, "hidden");
    Reflect.deleteProperty(navigator, "mediaDevices");
    await act(async () => root.unmount());
  }
});
