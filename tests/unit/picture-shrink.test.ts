// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withoutHiddenData } from "convex/shared/pictureBytes";
import { cleanPicture, lighterCopies, shrinkPhoto } from "@/lib/pictures/shrink";

/** A JPEG just real enough to be read: a start, an optional Exif block, its size, some picture data and the end. */
function jpeg(width: number, height: number, exif?: "gps" | "plain") {
  const bytes = [0xff, 0xd8];
  if (exif) {
    // Little-endian TIFF with one entry: a GPS pointer, or the orientation.
    const tag = exif === "gps" ? [0x25, 0x88] : [0x12, 0x01];
    const body = [..."Exif\0\0"].map((c) => c.charCodeAt(0)).concat([0x49, 0x49, 42, 0, 8, 0, 0, 0, 1, 0, ...tag, 4, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0]);
    bytes.push(0xff, 0xe1, 0, body.length + 2, ...body);
  }
  bytes.push(0xff, 0xc0, 0, 11, 8, height >> 8, height & 255, width >> 8, width & 255, 1, 1, 0x11, 0, 0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0, 1, 2, 3, 0xff, 0xd9);
  return new Uint8Array(bytes);
}

let size = { width: 4032, height: 3024 };
let readable = true;
let webp = true;
/** Chrome 111 takes a photo, but not with this option; an <img> opens it. */
let knowsOption = true;
const drawn: { width: number; height: number; type: string }[] = [];
const decode = vi.fn(async (_: Blob, options?: ImageBitmapOptions) => {
  if (!readable) throw new Error("unreadable");
  if (!knowsOption && options?.imageOrientation === "from-image") throw new TypeError("not a valid enum value of type ImageOrientation");
  return { ...size, close: vi.fn() } as unknown as ImageBitmap;
});

beforeEach(() => {
  size = { width: 4032, height: 3024 };
  readable = webp = knowsOption = true;
  drawn.length = 0;
  vi.stubGlobal("createImageBitmap", decode);
  vi.stubGlobal("Image", class {
    src = "";
    naturalWidth = size.width;
    naturalHeight = size.height;
    async decode() { if (!readable) throw new Error("unreadable"); }
  });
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
    const file = new File([jpeg(2000, 1500)], "a.jpg", { type: "image/jpeg" });
    expect(await shrinkPhoto(file)).toBe(file);
    expect(drawn).toEqual([]);
  });

  it.each(["gps", "plain"] as const)("loses the camera's notes (%s), and nothing else, when already smaller", async (exif) => {
    size = { width: 2000, height: 1500 };
    const sent = await shrinkPhoto(new File([jpeg(2000, 1500, exif)], "a.jpg", { type: "image/jpeg" }));
    expect(drawn).toEqual([]);
    expect(new Uint8Array(await sent.arrayBuffer())).toEqual(jpeg(2000, 1500));
  });

  it("is drawn again, not refused, when it has a small fault this browser shows all the same", async () => {
    size = { width: 2000, height: 1500 };
    const bytes = jpeg(2000, 1500, "gps"), loose = new Uint8Array([...bytes.slice(0, 2), 0, 0, ...bytes.slice(2)]);
    expect(withoutHiddenData(loose)).toBeNull();
    const sent = await shrinkPhoto(new File([loose], "a.jpg", { type: "image/jpeg" }));
    expect(drawn).toEqual([{ width: 2000, height: 1500, type: "image/webp" }]);
    expect(sent.name).toBe("a.webp");
  });

  it("is made smaller in Chrome 111 too, which refuses to be told how to turn it", async () => {
    knowsOption = false;
    const sent = await shrinkPhoto(new File([jpeg(4032, 3024, "gps")], "a.jpg", { type: "image/jpeg" }));
    expect(drawn).toEqual([{ width: 2560, height: 1920, type: "image/webp" }]);
    expect(sent.name).toBe("a.webp");
  });

  it("goes at full size without where it was taken when this browser cannot open it, and says so", async () => {
    readable = false;
    const told = vi.fn();
    const sent = await shrinkPhoto(new File([jpeg(4032, 3024, "gps")], "a.jpg", { type: "image/jpeg" }), told);
    expect(new Uint8Array(await sent.arrayBuffer())).toEqual(jpeg(4032, 3024));
    expect(told).toHaveBeenCalledOnce();
  });

  it("does not go when it cannot be opened and is too big or no such picture", async () => {
    readable = false;
    const told = vi.fn();
    const big = new File([jpeg(4032, 3024).slice(0, -2), new Uint8Array(9 * 1024 * 1024)], "big.jpg", { type: "image/jpeg" });
    await expect(shrinkPhoto(big, told)).rejects.toThrow("big.jpg is over 8 MB and this browser can’t make it smaller");
    await expect(shrinkPhoto(new File(["heic"], "a.heic", { type: "image/heic" }), told)).rejects.toThrow("a.heic is not a JPEG, PNG or WebP picture");
    expect(told).not.toHaveBeenCalled();
  });
});

it("a 360 original loses only the camera's notes, and gets the type it really is", async () => {
  const clean = new File([jpeg(8192, 4096)], "pool.jpg", { type: "image/jpeg" });
  expect(await cleanPicture(clean)).toBe(clean);
  const sent = await cleanPicture(new File([jpeg(8192, 4096, "gps")], "pool.png", { type: "image/png" }));
  expect([sent.type, withoutHiddenData(new Uint8Array(await sent.arrayBuffer()))]).toEqual(["image/jpeg", { type: "image/jpeg" }]);
  expect(drawn).toEqual([]);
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

  it("are made in Chrome 111 too", async () => {
    knowsOption = false;
    size = { width: 8192, height: 4096 };
    const made = await lighterCopies(new Blob(["x"]), "pool.jpg");
    expect([made.width, made.copies.map((copy) => copy.width)]).toEqual([8192, [4096, 2048]]);
  });

  it("says so when the picture cannot be read", async () => {
    readable = false;
    await expect(lighterCopies(new Blob(["x"]), "pool.jpg")).rejects.toThrow("pool.jpg could not be read");
  });
});
