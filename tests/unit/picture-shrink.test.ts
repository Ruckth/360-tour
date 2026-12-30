// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { lighterCopies, shrinkPhoto } from "@/lib/pictures/shrink";

/** A JPEG just real enough to be read: a start, an optional Exif block, its size and the end. */
function jpeg(width: number, height: number, exif?: "gps" | "plain") {
  const bytes = [0xff, 0xd8];
  if (exif) {
    // Little-endian TIFF with one entry: a GPS pointer, or the orientation.
    const tag = exif === "gps" ? [0x25, 0x88] : [0x12, 0x01];
    const body = [..."Exif\0\0"].map((c) => c.charCodeAt(0)).concat([0x49, 0x49, 42, 0, 8, 0, 0, 0, 1, 0, ...tag, 4, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0]);
    bytes.push(0xff, 0xe1, 0, body.length + 2, ...body);
  }
  bytes.push(0xff, 0xc0, 0, 11, 8, height >> 8, height & 255, width >> 8, width & 255, 1, 1, 0x11, 0, 0xff, 0xd9);
  return new Uint8Array(bytes);
}

let size = { width: 4032, height: 3024 };
let readable = true;
let webp = true;
const drawn: { width: number; height: number; type: string }[] = [];
const decode = vi.fn<typeof createImageBitmap>(async () => {
  if (!readable) throw new Error("unreadable");
  return { ...size, close: vi.fn() } as unknown as ImageBitmap;
});

beforeEach(() => {
  size = { width: 4032, height: 3024 };
  readable = webp = true;
  drawn.length = 0;
  vi.stubGlobal("createImageBitmap", decode);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ fillRect: vi.fn(), drawImage: vi.fn() } as never);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (this: HTMLCanvasElement, done, type) {
    const made = type === "image/webp" && !webp ? "image/png" : type!;
    drawn.push({ width: this.width, height: this.height, type: made });
    done(new Blob(["small"], { type: made }));
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); decode.mockClear(); });

describe("a villa photo before it goes up", () => {
  it("is made 2560 on its long side, turned by what the camera recorded", async () => {
    const file = new File([jpeg(4032, 3024, "gps")], "DSC 01.JPG", { type: "image/jpeg" });
    const sent = await shrinkPhoto(file);
    expect(decode).toHaveBeenCalledWith(file, { imageOrientation: "from-image" });
    expect(drawn).toEqual([{ width: 2560, height: 1920, type: "image/webp" }]);
    expect([sent.name, sent.type]).toEqual(["DSC 01.webp", "image/webp"]);
  });

  it("is JPEG where the browser cannot write WebP", async () => {
    webp = false;
    const sent = await shrinkPhoto(new File([jpeg(4032, 3024)], "a.jpg", { type: "image/jpeg" }));
    expect([sent.name, sent.type]).toEqual(["a.jpg", "image/jpeg"]);
  });

  it("is sent as it is when already smaller", async () => {
    size = { width: 2000, height: 1500 };
    const file = new File([jpeg(2000, 1500, "plain")], "a.jpg", { type: "image/jpeg" });
    expect(await shrinkPhoto(file)).toBe(file);
    expect(drawn).toEqual([]);
  });

  it("is written again, same size, when a smaller one still says where it was taken", async () => {
    size = { width: 2000, height: 1500 };
    const file = new File([jpeg(2000, 1500, "gps")], "a.jpg", { type: "image/jpeg" });
    expect(await shrinkPhoto(file)).not.toBe(file);
    expect(drawn).toEqual([{ width: 2000, height: 1500, type: "image/webp" }]);
  });

  it("is sent as before when the browser cannot read it", async () => {
    readable = false;
    const file = new File(["heic"], "a.heic", { type: "image/heic" });
    expect(await shrinkPhoto(file)).toBe(file);
  });
});

describe("lighter copies of a 360 picture", () => {
  it.each([
    [8192, 4096, [[4096, 2048], [2048, 1024]]],
    [4096, 2048, [[2048, 1024]]],
    [2048, 1024, []],
  ])("from %i wide", async (width, height, sizes) => {
    size = { width, height };
    const made = await lighterCopies(new Blob(["x"]), "pool.jpg");
    expect(made.width).toBe(width);
    expect(made.copies.map((copy) => copy.width)).toEqual(sizes.map(([w]) => w));
    expect(drawn.map((d) => [d.width, d.height])).toEqual(sizes);
  });

  it("says so when the picture cannot be read", async () => {
    readable = false;
    await expect(lighterCopies(new Blob(["x"]), "pool.jpg")).rejects.toThrow("pool.jpg could not be read");
  });
});
