// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";
import { readGuestDocument } from "@/lib/intake/document-reader";

const ocr = vi.hoisted(() => ({
  createWorker: vi.fn(), setParameters: vi.fn(), recognize: vi.fn(), terminate: vi.fn(),
}));
vi.mock("tesseract.js", async importOriginal => ({
  ...await importOriginal<typeof import("tesseract.js")>(), createWorker: ocr.createWorker,
}));

const numberLine = "L898902C36SWE7408122F34041592345678912345616";
const complete = "P<SWEERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<\n" + numberLine;
const damaged = "P<SWEERIKSSON<K<ANNA<KMARIA<KLLLLLLLLLLLLLLLLLLL\n" + numberLine;

beforeEach(() => {
  vi.resetAllMocks();
  ocr.createWorker.mockResolvedValue(ocr);
  ocr.setParameters.mockResolvedValue({});
  ocr.terminate.mockResolvedValue(undefined);
});

function scan(allowed: string[], signal = new AbortController().signal) {
  return readGuestDocument(document.createElement("canvas"), "passport", allowed, signal);
}

it.each([
  { reason: "the MRZ already supplies a name", text: complete, fields: ["legalName"], values: { legalName: "ANNA MARIA ERIKSSON" } },
  { reason: "the profile omits the name", text: damaged, fields: ["documentNumber"], values: { documentNumber: "L898902C3" } },
  { reason: "the MRZ fails its checksum", text: damaged.replace(/6$/, "8"), fields: ["legalName"], values: {} },
])("skips printed-name OCR when $reason", async ({ text, fields, values }) => {
  ocr.recognize.mockResolvedValueOnce({ data: { text } });
  expect((await scan(fields)).values).toEqual(values);
  expect(ocr.recognize).toHaveBeenCalledTimes(1);
  expect(ocr.terminate).toHaveBeenCalledTimes(1);
});

it("retains the checked number if the optional printed-field read fails", async () => {
  ocr.recognize.mockResolvedValueOnce({ data: { text: damaged } }).mockRejectedValueOnce(new Error("OCR unavailable"));
  const result = await scan(["legalName", "documentNumber"]);
  expect(result.values).toEqual({ documentNumber: "L898902C3" });
  expect(ocr.createWorker).toHaveBeenCalledTimes(1);
  expect(ocr.recognize).toHaveBeenCalledTimes(2);
  expect(ocr.terminate).toHaveBeenCalledTimes(1);
});

it("cancels an in-flight printed-name read and releases its worker", async () => {
  const controller = new AbortController();
  const second = Promise.withResolvers<{ data: { text: string; blocks: [] } }>();
  ocr.recognize.mockResolvedValueOnce({ data: { text: damaged } }).mockReturnValueOnce(second.promise);
  const pending = scan(["legalName"], controller.signal);
  try {
    await vi.waitFor(() => expect(ocr.recognize).toHaveBeenCalledTimes(2));
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(ocr.terminate).toHaveBeenCalledTimes(1);
  } finally {
    second.resolve({ data: { text: "", blocks: [] } });
  }
});

it("releases a worker that starts after the operator leaves the scanner", async () => {
  const controller = new AbortController();
  const starting = Promise.withResolvers<typeof ocr>();
  ocr.createWorker.mockReturnValueOnce(starting.promise);
  const pending = scan(["legalName"], controller.signal);
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  starting.resolve(ocr);
  await vi.waitFor(() => expect(ocr.terminate).toHaveBeenCalledTimes(1));
  expect(ocr.recognize).not.toHaveBeenCalled();
});

it("returns only the corroborated name when the profile requests only that field", async () => {
  const word = (text: string, x0: number, y0: number, x1: number) =>
    ({ text, confidence: 98, bbox: { x0, y0, x1, y1: y0 + 10 } });
  const lines = [
    [word("SURNAME", 10, 10, 55)],
    [word("TAN", 10, 25, 35)],
    [word("GIVEN", 10, 55, 40), word("NAMES", 45, 55, 78)],
    [word("MIRA", 10, 70, 45)],
  ].map(words => ({ words }));
  const header = "P<SGPTAN<<MIRA" + "<".repeat(19);
  const text = header + "\n" + numberLine;
  ocr.recognize.mockResolvedValueOnce({ data: { text } }).mockResolvedValueOnce({
    data: { text, blocks: [{ paragraphs: [{ lines }] }] },
  });
  expect((await scan(["legalName"])).values).toEqual({ legalName: "MIRA TAN" });
  expect(ocr.createWorker).toHaveBeenCalledTimes(1);
  expect(ocr.recognize).toHaveBeenCalledTimes(2);
});

it("keeps checked fields when the name pass exceeds the remaining scan time", async () => {
  const second = Promise.withResolvers<{ data: { blocks: [] } }>();
  ocr.recognize.mockResolvedValueOnce({ data: { text: damaged } }).mockReturnValueOnce(second.promise);
  try {
    const read = await readGuestDocument(
      document.createElement("canvas"), "passport", ["documentNumber", "legalName"],
      new AbortController().signal, performance.now() + 40,
    );
    expect(read.values).toEqual({ documentNumber: "L898902C3" });
    expect(ocr.recognize).toHaveBeenCalledTimes(2);
    expect(ocr.terminate).toHaveBeenCalledTimes(1);
  } finally {
    second.resolve({ data: { blocks: [] } });
  }
});
