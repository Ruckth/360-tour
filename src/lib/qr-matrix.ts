import qrcode from "qrcode-generator";

/** QR modules as one SVG path, so the page needs no injected markup. */
export function buildQrMatrix(payload: string) {
  const qr = qrcode(0, "M");
  // The library reads each char code as one byte; hand it UTF-8 bytes so non-ASCII payloads encode correctly.
  qr.addData(String.fromCharCode(...new TextEncoder().encode(payload)));
  qr.make();
  const size = qr.getModuleCount();
  let path = "";
  for (let row = 0; row < size; row += 1) {
    for (let col = 0; col < size; col += 1) {
      if (qr.isDark(row, col)) path += `M${col} ${row}h1v1h-1z`;
    }
  }
  return { size, path };
}
