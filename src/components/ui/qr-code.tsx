import { useMemo } from "react";
import { buildQrMatrix } from "@/lib/qr-matrix";
import { cn } from "@/lib/utils";

/** Modules of white around the code: scanners need a quiet zone on any background. */
const QUIET = 4;
const INK = "#000";

/** The matrix for `value`, or null when it is too long for a QR code. */
function encode(value: string) {
  try {
    return buildQrMatrix(value);
  } catch {
    return null;
  }
}

/**
 * A real, scannable QR code for `value`, drawn as one SVG path by the app's encoder (`lib/qr-matrix`).
 * Black on its own white quiet zone, so it scans in dark mode too. Size it with `className`
 * (`size-40`). A value too long to encode renders nothing rather than a code that won't scan.
 */
export function QrCode({ value, label, className }: { value: string; label: string; className?: string }) {
  const qr = useMemo(() => encode(value), [value]);
  if (!qr) return null;
  const box = qr.size + QUIET * 2;
  return (
    <svg
      data-slot="qr-code"
      role="img"
      aria-label={label}
      viewBox={`${-QUIET} ${-QUIET} ${box} ${box}`}
      shapeRendering="crispEdges"
      className={cn("rounded-lg bg-white", className)}
    >
      <rect x={-QUIET} y={-QUIET} width={box} height={box} fill="#fff" />
      <path d={qr.path} fill={INK} />
    </svg>
  );
}

/**
 * The same code as a PNG (`scale` px per module), drawn on a canvas from the encoder's path, so
 * nothing is fetched or rasterised from markup. Rejects when the value can't be encoded or the
 * browser has no canvas.
 */
export async function qrCodePng(value: string, { scale = 12 }: { scale?: number } = {}): Promise<Blob> {
  const qr = encode(value);
  if (!qr) throw new Error("QR value too long");
  const side = (qr.size + QUIET * 2) * scale;
  const canvas = document.createElement("canvas");
  canvas.width = side;
  canvas.height = side;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas unavailable");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, side, side);
  ctx.setTransform(scale, 0, 0, scale, QUIET * scale, QUIET * scale);
  ctx.fillStyle = INK;
  ctx.fill(new Path2D(qr.path));
  return await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("PNG export failed"))), "image/png");
  });
}

/** Saves the code as `fileName` (a PNG) through the browser's download, for "Save image" / "Download PNG". */
export async function downloadQrCode(value: string, fileName: string, options?: { scale?: number }) {
  const url = URL.createObjectURL(await qrCodePng(value, options));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName.endsWith(".png") ? fileName : `${fileName}.png`;
  link.click();
  // Give the download a moment to start before the URL goes away.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
