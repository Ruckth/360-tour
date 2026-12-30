/**
 * What the bytes of an upload really are. The name and the declared type are never trusted. A picture is
 * refused when it still carries location data, or anything a phone or camera app may hide it in (XMP,
 * IPTC, PNG text, bytes after the end): the page re-encodes pictures first, which leaves none of these.
 * The server checks customer files with it; a staff browser asks it whether a small photo may go up as it is.
 */
import { MAX_IMAGE_SIDE, PDF_TYPE } from './customerFiles';

/** `clean`: the bytes to keep instead, when something was left out. */
export type Inspection =
  | { ok: true; type: 'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf'; clean?: Uint8Array }
  | { ok: false; problem: 'type' | 'location' | 'damaged' | 'size' | 'active' };

const bad = (problem: 'type' | 'location' | 'damaged' | 'size' | 'active'): Inspection => ({ ok: false, problem });
const ascii = (bytes: Uint8Array, at: number, length: number) => at + length <= bytes.length ? String.fromCharCode(...bytes.subarray(at, at + length)) : '';
/** The bytes without these stretches, or undefined when there are none. */
function without(bytes: Uint8Array, cuts: readonly (readonly [number, number])[]): Uint8Array | undefined {
  if (!cuts.length) return undefined;
  const clean = new Uint8Array(bytes.length - cuts.reduce((sum, [from, to]) => sum + to - from, 0));
  let read = 0, write = 0;
  for (const [from, to] of [...cuts, [bytes.length, bytes.length] as const]) {
    clean.set(bytes.subarray(read, from), write);
    write += from - read;
    read = to;
  }
  return clean;
}
const done = (type: 'image/jpeg' | 'image/png', clean: Uint8Array | undefined): Inspection => clean ? { ok: true, type, clean } : { ok: true, type };
const fits = (width: number, height: number) => width > 0 && height > 0 && width <= MAX_IMAGE_SIDE && height <= MAX_IMAGE_SIDE;

/** Whether this TIFF block (Exif) points to a GPS directory. Unreadable counts as yes. */
function tiffHasLocation(tiff: Uint8Array): boolean {
  const order = ascii(tiff, 0, 2);
  if (order !== 'II' && order !== 'MM') return true;
  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
  const little = order === 'II';
  if (tiff.length < 8) return true;
  // IFD0 and the thumbnail's IFD1; a GPS pointer (0x8825) in either.
  let at = view.getUint32(4, little);
  for (let directory = 0; at && directory < 4; directory += 1) {
    if (at + 2 > tiff.length) return true;
    const count = view.getUint16(at, little);
    if (at + 2 + count * 12 > tiff.length) return true;
    for (let entry = 0; entry < count; entry += 1) if (view.getUint16(at + 2 + entry * 12, little) === 0x8825) return true;
    const next = at + 2 + count * 12;
    at = next + 4 <= tiff.length ? view.getUint32(next, little) : 0;
  }
  return false;
}

function jpeg(bytes: Uint8Array): Inspection {
  let at = 2;
  let sized = false;
  const cuts: [number, number][] = [];
  while (at + 2 <= bytes.length) {
    if (bytes[at] !== 0xff) return bad('damaged');
    const marker = bytes[at + 1];
    if (marker === 0xff) { at += 1; continue; }
    if (marker === 0xd9) return at + 2 !== bytes.length ? bad('location') : sized ? done('image/jpeg', without(bytes, cuts)) : bad('damaged');
    if (marker === 0x01 || marker >= 0xd0 && marker <= 0xd8) { at += 2; continue; }
    if (at + 4 > bytes.length) return bad('damaged');
    const length = (bytes[at + 2] << 8) | bytes[at + 3];
    if (length < 2 || at + 2 + length > bytes.length) return bad('damaged');
    const body = bytes.subarray(at + 4, at + 2 + length);
    if (marker === 0xe1) {
      if (ascii(body, 0, 6) !== 'Exif\0\0') return bad('location');
      if (tiffHasLocation(body.subarray(6))) return bad('location');
    }
    // IPTC can name a place. APP2 is kept for colour profiles only (MPF hides a second picture there).
    if (marker === 0xed) return bad('location');
    if (marker === 0xe2 && ascii(body, 0, 11) !== 'ICC_PROFILE') return bad('location');
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (body.length < 5 || !fits((body[3] << 8) | body[4], (body[1] << 8) | body[2])) return bad('size');
      sized = true;
    }
    // Comments, and application blocks other than JFIF, Exif, colour and Adobe's, are not kept.
    if (marker === 0xfe || marker >= 0xe3 && marker <= 0xef && marker !== 0xee) cuts.push([at, at + 2 + length]);
    at += 2 + length;
    if (marker !== 0xda) continue;
    // Compressed data runs to the next real marker.
    while (at + 1 < bytes.length && !(bytes[at] === 0xff && bytes[at + 1] !== 0 && !(bytes[at + 1] >= 0xd0 && bytes[at + 1] <= 0xd7) && bytes[at + 1] !== 0xff)) at += 1;
  }
  return bad('damaged');
}

/** The chunks a picture needs to look right; any other is left out. */
const PNG_KEPT = ['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'cHRM', 'gAMA', 'iCCP', 'sBIT', 'sRGB', 'bKGD', 'pHYs', 'hIST', 'sPLT', 'eXIf', 'cICP'];

function png(bytes: Uint8Array): Inspection {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 8;
  let sized = false;
  const cuts: [number, number][] = [];
  while (at + 12 <= bytes.length) {
    const length = view.getUint32(at);
    const type = ascii(bytes, at + 4, 4);
    if (at + 12 + length > bytes.length) return bad('damaged');
    if (type === 'IHDR') {
      if (length < 8 || !fits(view.getUint32(at + 8), view.getUint32(at + 12))) return bad('size');
      sized = true;
    }
    if (['tEXt', 'iTXt', 'zTXt'].includes(type)) return bad('location');
    if (type === 'eXIf' && tiffHasLocation(bytes.subarray(at + 8, at + 8 + length))) return bad('location');
    if (!PNG_KEPT.includes(type)) cuts.push([at, at + 12 + length]);
    at += 12 + length;
    if (type === 'IEND') return at !== bytes.length ? bad('location') : sized ? done('image/png', without(bytes, cuts)) : bad('damaged');
  }
  return bad('damaged');
}

function webp(bytes: Uint8Array): Inspection {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(4, true) + 8 !== bytes.length) return bad('damaged');
  let at = 12;
  let sized = false;
  while (at + 8 <= bytes.length) {
    const type = ascii(bytes, at, 4);
    const length = view.getUint32(at + 4, true);
    const start = at + 8;
    if (start + length > bytes.length) return bad('damaged');
    if (type === 'XMP ') return bad('location');
    if (type === 'EXIF') {
      const body = bytes.subarray(start, start + length);
      if (tiffHasLocation(ascii(body, 0, 6) === 'Exif\0\0' ? body.subarray(6) : body)) return bad('location');
    }
    if (type === 'ANIM' || type === 'ANMF') return bad('type');
    const byte = (offset: number) => bytes[start + offset] ?? 0;
    let width = 0, height = 0;
    if (type === 'VP8 ' && length >= 10) { width = (byte(6) | (byte(7) << 8)) & 0x3fff; height = (byte(8) | (byte(9) << 8)) & 0x3fff; }
    if (type === 'VP8L' && length >= 5) { width = 1 + (byte(1) | ((byte(2) & 0x3f) << 8)); height = 1 + ((byte(2) >> 6) | (byte(3) << 2) | ((byte(4) & 0x0f) << 10)); }
    if (type === 'VP8X' && length >= 10) { width = 1 + (byte(4) | (byte(5) << 8) | (byte(6) << 16)); height = 1 + (byte(7) | (byte(8) << 8) | (byte(9) << 16)); }
    if (type === 'VP8 ' || type === 'VP8L' || type === 'VP8X') {
      if (!fits(width, height)) return bad('size');
      sized = true;
    }
    at = start + length + (length & 1);
  }
  return at === bytes.length && sized ? { ok: true, type: 'image/webp' } : bad('damaged');
}

/**
 * Refuses a PDF that names a script, a launch action or an attached file. Compressed object streams are not
 * opened, so this stops what ordinary tools write, not a file built to hide it.
 */
function pdf(bytes: Uint8Array): Inspection {
  if (!ascii(bytes, Math.max(0, bytes.length - 1024), Math.min(1024, bytes.length)).includes('%%EOF')) return bad('damaged');
  let words = '';
  for (let at = 0; at < bytes.length; at += 8192) words += String.fromCharCode(...bytes.subarray(at, at + 8192));
  // Stream data is left out (compressed bytes can spell anything), and #xx in names is read as the letter.
  const names = words.replace(/\bstream\r?\n[\s\S]*?endstream/g, ' ').replace(/#([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  return /\/(JavaScript|JS|Launch|EmbeddedFiles?)(?![A-Za-z0-9])/.test(names) ? bad('active') : { ok: true, type: PDF_TYPE };
}

export function inspectFile(bytes: Uint8Array): Inspection {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return jpeg(bytes);
  if (ascii(bytes, 0, 8) === '\x89PNG\r\n\x1a\n') return png(bytes);
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') return webp(bytes);
  if (ascii(bytes, 0, 5) === '%PDF-') return pdf(bytes);
  return bad('type');
}
