// @vitest-environment node
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { inspectFile, withoutHiddenData } from "../../convex/shared/pictureBytes";

const text = (words: string) => new TextEncoder().encode(words);
const join = (...parts: Uint8Array[]) => new Uint8Array(Buffer.concat(parts));
const has = (bytes: Uint8Array, words: string) => Buffer.from(bytes).includes(words);
const PLACE = "8 deg 6 min North";
const GPANO = '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:Description GPano:ProjectionType="equirectangular" GPano:PosePitchDegrees="4"/></x:xmpmeta>';

/** A real picture with a camera's notes: maker, place, a colour profile and, when asked, turned on its side. */
const camera = (format: "jpeg" | "png" | "webp", turned = 1) => sharp({
  create: { width: 64, height: 32, channels: 3, background: "#37a", noise: { type: "gaussian", mean: 120, sigma: 40 } },
}).withIccProfile("p3").withExif({ IFD0: { Make: "Camera maker" }, IFD3: { GPSLatitudeRef: "N", GPSAreaInformation: PLACE } })
  .withMetadata({ orientation: turned }).withXmp(GPANO).toFormat(format).toBuffer().then((buffer) => new Uint8Array(buffer));
const pixels = (bytes: Uint8Array) => sharp(bytes).raw().toBuffer();
const segment = (marker: number, body: Uint8Array) => join(Uint8Array.of(0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 255), body);

describe("a picture without what the camera wrote beside it", () => {
  it.each(["jpeg", "png", "webp"] as const)("%s: place, maker and 360 notes go, every pixel and the colours stay", async (format) => {
    const file = await camera(format);
    expect(await sharp(file).metadata()).toMatchObject({ exif: expect.anything(), xmp: expect.anything() });
    const found = withoutHiddenData(file)!;
    expect(found.type).toBe(`image/${format}`);
    const meta = await sharp(found.clean!).metadata();
    expect([meta.exif, meta.xmp, meta.icc === undefined]).toEqual([undefined, undefined, false]);
    expect(has(found.clean!, "Camera maker") || has(found.clean!, "GPano")).toBe(false);
    expect((await pixels(found.clean!)).equals(await pixels(file))).toBe(true);
    // What the page cleaned, the server finds clean.
    expect(withoutHiddenData(found.clean!)).toEqual({ type: found.type });
    expect(inspectFile(found.clean!).ok).toBe(true);
  });

  it.each(["jpeg", "png", "webp"] as const)("%s: a picture taken on its side keeps only which way up it is", async (format) => {
    const file = await camera(format, 6);
    expect(has(file, "Camera maker")).toBe(true);
    const clean = withoutHiddenData(file)!.clean!;
    const meta = await sharp(clean).metadata();
    expect(meta.orientation).toBe(6);
    expect(has(clean, "Camera maker")).toBe(false);
    expect(withoutHiddenData(clean)).toEqual({ type: `image/${format}` });
  });

  it("JPEG: of two notes about which way up it is only the first counts, as in browsers", async () => {
    const usual = await camera("jpeg"), turned = await camera("jpeg", 6);
    const note = (file: Uint8Array) => { const at = Buffer.from(file).indexOf("Exif\0\0") - 4; return file.subarray(at, at + 2 + (file[at + 2] << 8 | file[at + 3])); };
    const both = (first: Uint8Array, second: Uint8Array) => join(usual.subarray(0, 2), note(first), note(second), withoutHiddenData(usual)!.clean!.subarray(2));
    expect((await sharp(withoutHiddenData(both(turned, usual))!.clean!).metadata()).orientation).toBe(6);
    expect((await sharp(withoutHiddenData(both(usual, turned))!.clean!).metadata()).orientation).toBeUndefined();
  });

  it("JPEG: comments, IPTC, a second picture and bytes after the end go too", async () => {
    const plain = new Uint8Array(await sharp({ create: { width: 16, height: 8, channels: 3, background: "#fff" } }).jpeg().toBuffer());
    const start = plain.subarray(0, 2), rest = plain.subarray(2);
    const noisy = join(start, segment(0xfe, text(PLACE)), segment(0xed, text(`Photoshop 3.0\0${PLACE}`)), segment(0xe2, text(`MPF\0${PLACE}`)), segment(0xe5, text(PLACE)), rest, text(PLACE));
    expect(withoutHiddenData(noisy)!.clean).toEqual(plain);
    expect(withoutHiddenData(plain)).toEqual({ type: "image/jpeg" });
  });

  it("JPEG: one that stops without its end mark gets one", async () => {
    const plain = await camera("jpeg");
    const clean = withoutHiddenData(plain.subarray(0, plain.length - 2))!.clean!;
    expect([...clean.subarray(-2)]).toEqual([0xff, 0xd9]);
    expect(withoutHiddenData(clean)).toEqual({ type: "image/jpeg" });
  });

  it("PNG and WebP: words and unknown parts go, also after the end", async () => {
    for (const format of ["png", "webp"] as const) {
      const plain = new Uint8Array(await sharp({ create: { width: 16, height: 8, channels: 3, background: "#fff" } }).toFormat(format).toBuffer());
      expect(withoutHiddenData(plain)).toEqual({ type: `image/${format}` });
      expect(withoutHiddenData(join(plain, text(PLACE)))!.clean).toEqual(plain);
    }
  });

  it("a wide 360 picture is no problem", async () => {
    const wide = new Uint8Array(await sharp({ create: { width: 8192, height: 4096, channels: 3, background: "#123" } }).jpeg().toBuffer());
    expect(withoutHiddenData(wide)).toEqual({ type: "image/jpeg" });
  });

  it("says no to what is not a whole picture", async () => {
    const png = await camera("png"), webp = await camera("webp"), jpeg = await camera("jpeg");
    for (const bytes of [text("not a picture"), text("%PDF-1.7 %%EOF"), png.subarray(0, 60), webp.subarray(0, 60), jpeg.subarray(0, 60), new Uint8Array()]) {
      expect(withoutHiddenData(bytes)).toBeNull();
    }
  });
});
