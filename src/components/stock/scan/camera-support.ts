/**
 * The browser's own barcode reader (Barcode Detection API). Chrome on Android, Samsung Internet and Chrome on a Mac
 * have it; iPhone and iPad browsers, Firefox and Chrome on Windows don't, so no camera button shows there.
 */
export type DetectedBarcode = { rawValue: string; format: string };
export type BarcodeReader = { detect: (source: HTMLVideoElement) => Promise<DetectedBarcode[]> };
type Detector = {
  new (options?: { formats: string[] }): BarcodeReader;
  getSupportedFormats: () => Promise<string[]>;
};

/** What a shop item's packet or shelf label carries. QR last: a packet's QR is often a web link. */
const FORMATS = ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "code_93", "itf", "codabar", "qr_code"];

const detector = () => (window as unknown as { BarcodeDetector?: Detector }).BarcodeDetector;

let known: string[] = [];
/** What an earlier look found, so a camera button can be there from its first render. */
export const knownScanFormats = () => known;

/** The formats to read, or none where this browser or device can't scan. */
export async function cameraScanFormats(): Promise<string[]> {
  const reader = detector();
  const devices = navigator.mediaDevices;
  if (!reader || !devices?.getUserMedia) return [];
  try {
    const [supported, found] = await Promise.all([reader.getSupportedFormats(), devices.enumerateDevices()]);
    // An Android phone without Google Play services has the class and reads nothing.
    if (!supported.includes("ean_13") || !found.some((device) => device.kind === "videoinput")) return [];
    known = FORMATS.filter((format) => supported.includes(format));
    return known;
  } catch {
    return [];
  }
}

export const createBarcodeReader = (formats: string[]) => new (detector()!)({ formats });
