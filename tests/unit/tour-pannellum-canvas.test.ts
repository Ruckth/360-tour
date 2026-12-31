// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Room } from "@/lib/data/rooms";

vi.mock("pannellum/build/pannellum.js", () => ({}));
vi.mock("pannellum/build/pannellum.css", () => ({}));

type Listener = (value?: unknown) => void;
type SceneConfig = { panorama: string; hotSpots: { id: string; createTooltipFunc: (div: HTMLElement) => void }[] };

/** Pannellum's viewer contract as the component uses it: one scene loads at a time, then fires load or error. */
class FakeViewer {
  listeners = new Map<string, Listener[]>();
  scenes: Record<string, SceneConfig>;
  scene: string;
  loading = true;
  destroyed = false;
  yaw: number;
  pitch: number;
  hfov: number;
  hotspotHost = document.createElement("div");
  constructor(readonly container: HTMLElement, config: { default: { firstScene: string; yaw: number; pitch: number; hfov: number }; scenes: Record<string, SceneConfig> }) {
    this.scenes = { ...config.scenes };
    this.scene = config.default.firstScene;
    ({ yaw: this.yaw, pitch: this.pitch, hfov: this.hfov } = config.default);
    // The library makes its box a Tab stop and drags on this layer.
    container.tabIndex = 0;
    const canvas = document.createElement("canvas"), drag = document.createElement("div");
    drag.className = "pnlm-dragfix";
    container.append(canvas, drag, this.hotspotHost);
    viewers.push(this);
  }
  /** The file behind the local address the scene was given. */
  get path() { return this.scenes[this.scene].panorama.replace(/^blob:/, ""); }
  on(type: string, listener: Listener) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
    return this;
  }
  emit(type: string, value?: unknown) { for (const listener of this.listeners.get(type) ?? []) listener(value); }
  addScene(id: string, config: SceneConfig) { this.scenes[id] = config; return this; }
  moves: unknown[][] = [];
  loadScene(id: string, ...view: unknown[]) {
    if (this.loading) return this;
    this.moves.push(view);
    this.scene = id;
    this.loading = true;
    this.hotspotHost.replaceChildren();
    return this;
  }
  finish() {
    this.loading = false;
    for (const hotspot of this.scenes[this.scene].hotSpots) {
      const div = document.createElement("div");
      div.className = "tour-pannellum-hotspot";
      hotspot.createTooltipFunc(div);
      this.hotspotHost.append(div);
    }
    this.emit("load");
  }
  fail(message: string) { this.loading = false; this.emit("error", message); }
  getYaw() { return this.yaw; }
  getPitch() { return this.pitch; }
  getHfov() { return this.hfov; }
  getConfig() { return this; }
  setYaw(yaw: number) { this.yaw = yaw; return this; }
  setPitch(pitch: number) { this.pitch = pitch; return this; }
  setHfov() { return this; }
  setHfovBounds() { return this; }
  resize() {}
  destroyCalls = 0;
  destroy() { this.destroyCalls++; this.destroyed = true; this.container.replaceChildren(); }
}

let viewers: FakeViewer[];
const last = () => viewers[viewers.length - 1];

class NoopResizeObserver { observe() {} disconnect() {} }
vi.stubGlobal("ResizeObserver", NoopResizeObserver);

const { PannellumTourCanvas } = await import("@/components/tour/PannellumTourCanvas");

const rooms = [
  { id: "living", name: "Living", imagePath: "/pool-villa-living.webp",
    hotspots: [{ id: "to-pool", position: [300, -30, -200], targetRoomId: "pool", label: "Pool Area" }] },
  { id: "pool", name: "Pool", imagePath: "/pool-villa-pool.webp", hotspots: [] },
  { id: "suite", name: "Suite", imagePath: "/garden-suite-interior.webp", hotspots: [] },
] as unknown as Room[];
const LIVING = "/tour/panoramas/v1/pool-villa-living-2048.webp";
const POOL = "/tour/panoramas/v1/pool-villa-pool-2048.webp";
const SUITE = "/tour/panoramas/v1/garden-suite-interior-2048.webp";

let root: Root;
let host: HTMLDivElement;
let props: Record<string, unknown>;
const spies = () => ({
  onTransitionComplete: vi.fn(), onLoaded: vi.fn(), onNavigate: vi.fn(), onLoadError: vi.fn(),
  onStatusChange: vi.fn(), onDetailStatusChange: vi.fn(), onFallback: vi.fn(),
});
let cb: ReturnType<typeof spies>;
const flush = () => act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); });

async function render(next: Record<string, unknown> = {}) {
  props = { ...props, ...next };
  await act(async () => root.render(createElement(PannellumTourCanvas, props as never)));
  await flush();
}
const status = () => cb.onStatusChange.mock.lastCall;
const detail = () => cb.onDetailStatusChange.mock.lastCall?.[0];
const fetched = () => vi.mocked(fetch).mock.calls.map(([path]) => path);
/** Paths the network refuses. */
let broken: Set<string>;
let revoked: string[];

beforeEach(async () => {
  viewers = [];
  (window as { pannellum?: unknown }).pannellum = { viewer: (el: HTMLElement, config: never) => new FakeViewer(el, config) };
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
  broken = new Set();
  revoked = [];
  vi.stubGlobal("fetch", vi.fn((path: string) => Promise.resolve({
    ok: !broken.has(path), status: broken.has(path) ? 503 : 200,
    blob: () => Promise.resolve(Object.assign(new Blob(), { from: path })),
  })));
  vi.stubGlobal("createImageBitmap", vi.fn(() => Promise.resolve({ close() {} })));
  vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => `blob:${(blob as Blob & { from: string }).from}`);
  vi.spyOn(URL, "revokeObjectURL").mockImplementation((url) => { revoked.push(url); });
  cb = spies();
  props = { initialTextureConfirmed: true, rooms, currentRoomId: "living", previousRoomId: null, transitioning: false, ...cb };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await render();
});
afterEach(async () => {
  await act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("loads only the current room's rendition, then reports it drawn with an accessible hotspot", async () => {
  expect(viewers).toHaveLength(1);
  expect(last().path).toBe(LIVING);
  expect(last()).toMatchObject({ yaw: -90, pitch: 0 });
  expect(status()).toEqual(["loading", null]);
  expect(fetched()).toEqual([LIVING]);

  await act(async () => last().finish());
  expect(status()).toEqual(["ready", "living"]);
  expect(cb.onLoaded).toHaveBeenCalledTimes(1);
  expect(cb.onDetailStatusChange).toHaveBeenLastCalledWith("available");

  const button = host.querySelector<HTMLButtonElement>("[data-testid=tour-hotspot]");
  expect(button?.textContent).toBe("Pool Area");
  button?.click();
  expect(cb.onNavigate).toHaveBeenCalledWith("pool");
});

it("asks a card that only takes small textures for the small rendition", async () => {
  await act(() => root.unmount());
  root = createRoot(host);
  viewers = [];
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ MAX_TEXTURE_SIZE: 1, getParameter: () => 2048, getExtension: () => null } as never);
  await render();
  expect(last().path).toBe(LIVING);
});

it("waits for a confirmed open and holds the last room while the feed is disconnected", async () => {
  await act(() => root.unmount());
  root = createRoot(host);
  viewers = [];
  await render({ initialTextureConfirmed: false, inputLocked: true });
  expect(viewers).toHaveLength(0);
  await render({ initialTextureConfirmed: true, inputLocked: false });
  expect(last().path).toBe(LIVING);
  await act(async () => last().finish());

  await render({ initialTextureConfirmed: false, inputLocked: true, currentRoomId: "pool" });
  expect(last().path).toBe(LIVING);
  await render({ initialTextureConfirmed: true, inputLocked: false });
  expect(last().path).toBe(POOL);
});

it("releases the intro once a scene that finished during a disconnect is confirmed again", async () => {
  await render({ initialTextureConfirmed: false, inputLocked: true });
  await act(async () => last().finish());
  expect(cb.onLoaded).not.toHaveBeenCalled();
  await render({ initialTextureConfirmed: true, inputLocked: false });
  expect(cb.onLoaded).toHaveBeenCalledTimes(1);
});

it("keeps the last room on screen while the next loads, then completes the transition", async () => {
  await act(async () => last().finish());
  await render({ currentRoomId: "pool", previousRoomId: "living", transitioning: true });
  expect(last().path).toBe(POOL);
  expect(status()).toEqual(["pending", "living"]);
  expect(cb.onTransitionComplete).not.toHaveBeenCalled();

  await act(async () => last().finish());
  expect(cb.onTransitionComplete).toHaveBeenCalledTimes(1);
  await render({ previousRoomId: null, transitioning: false });
  expect(status()).toEqual(["ready", "pool"]);
  expect(viewers).toHaveLength(1);
});

/** The library's picture of the outgoing room: see-through at once, and out of the page at its own limit. */
async function openPoolOverOutgoingPicture(prepare = () => {}) {
  await act(async () => last().finish());
  await render({ currentRoomId: "pool", previousRoomId: "living", transitioning: true });
  const picture = new Image();
  picture.className = "pnlm-fade-img";
  picture.src = "data:image/png;base64,";
  picture.style.transition = "opacity 3s";
  picture.style.opacity = "0";
  last().container.append(picture);
  vi.useFakeTimers();
  prepare();
  await act(async () => last().finish());
  return picture;
}

it("fades the outgoing room for its full time from the first drawn frame, however late that is", async () => {
  const frames: FrameRequestCallback[] = [];
  const picture = await openPoolOverOutgoingPicture(() => {
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((draw) => frames.push(draw));
  });
  expect(status()).toEqual(["crossfade", "pool"]);
  for (const wait of [500, 500]) {
    await act(async () => vi.advanceTimersByTime(wait));
    expect(picture.style.opacity).toBe("1");
    expect(status()).toEqual(["crossfade", "pool"]);
    await act(async () => frames.shift()!(0));
  }
  expect(picture.style.opacity).toBe("0");
  expect(picture.style.transition).toContain("400ms");
  await act(async () => vi.advanceTimersByTime(399));
  expect(cb.onTransitionComplete).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTime(1));
  expect(cb.onTransitionComplete).toHaveBeenCalledTimes(1);
  expect(picture.style.display).toBe("none");
  vi.mocked(window.requestAnimationFrame).mockRestore();
});

it("ends the fade when the library takes the outgoing picture away, not when it takes an older one", async () => {
  const picture = await openPoolOverOutgoingPicture();
  await act(async () => last().emit("scenechangefadedone"));
  expect(cb.onTransitionComplete).not.toHaveBeenCalled();
  picture.remove();
  await act(async () => last().emit("scenechangefadedone"));
  expect(cb.onTransitionComplete).toHaveBeenCalledTimes(1);
});

it("takes hidden arrows out of the page until the room is ready again", async () => {
  const arrows = () => host.querySelectorAll("[data-testid=tour-hotspot]").length;
  await act(async () => last().finish());
  expect(arrows()).toBe(1);
  await render({ currentRoomId: "pool", previousRoomId: "living", transitioning: true });
  expect(arrows()).toBe(0);
  // Back before the pool arrived: the pool finishes first, without arrows, then the living room returns.
  await render({ currentRoomId: "living", previousRoomId: null, transitioning: false });
  await act(async () => last().finish());
  expect(arrows()).toBe(0);
  await act(async () => last().finish());
  expect(arrows()).toBe(1);
});

it("loads the latest requested room after a rapid change during a load", async () => {
  await render({ currentRoomId: "pool" });
  await render({ currentRoomId: "suite" });
  // Pannellum ignores loadScene mid-load; the first scene finishes, then the latest request loads.
  expect(last().path).toBe(LIVING);
  await act(async () => last().finish());
  expect(cb.onLoaded).not.toHaveBeenCalled();
  expect(last().path).toBe(SUITE);
  await act(async () => last().finish());
  expect(status()).toEqual(["ready", "suite"]);
  expect(cb.onLoaded).toHaveBeenCalledTimes(1);
});

it("tries the original when the rendition does not arrive, without the library ever seeing the failure", async () => {
  await act(async () => last().finish());
  broken.add(POOL);
  await render({ currentRoomId: "pool", previousRoomId: "living", transitioning: true });
  expect(fetched().slice(-2)).toEqual([POOL, "/pool-villa-pool.webp"]);
  expect(last().path).toBe("/pool-villa-pool.webp");
  await act(async () => last().finish());
  expect(cb.onTransitionComplete).toHaveBeenCalledTimes(1);
  await render({ previousRoomId: null, transitioning: false });
  expect(status()).toEqual(["ready", "pool"]);
  expect(cb.onLoadError).not.toHaveBeenCalledWith(true);
  expect(cb.onDetailStatusChange).toHaveBeenLastCalledWith(null);
});

it("keeps the previous room on screen when a room fails, and loads it on retry", async () => {
  await act(async () => last().finish());
  broken.add(POOL).add("/pool-villa-pool.webp");
  await render({ currentRoomId: "pool", previousRoomId: "living", transitioning: true });
  expect(status()).toEqual(["failed", "living"]);
  expect(cb.onLoadError).toHaveBeenLastCalledWith(true);
  expect(last().path).toBe(LIVING);
  expect(last().moves).toEqual([]);

  await render({ retrySignal: 1 });
  expect(status()).toEqual(["failed", "living"]);
  broken.clear();
  await render({ retrySignal: 2 });
  expect(last().path).toBe(POOL);
  await act(async () => last().finish());
  expect(cb.onTransitionComplete).toHaveBeenCalledTimes(1);
  await render({ previousRoomId: null, transitioning: false });
  expect(status()).toEqual(["ready", "pool"]);
  expect(cb.onLoadError).toHaveBeenLastCalledWith(false);
  expect(viewers).toHaveLength(1);
  expect(cb.onFallback).not.toHaveBeenCalled();
});

it("reports a first room that fails and loads it on retry", async () => {
  await act(() => root.unmount());
  root = createRoot(host);
  viewers = [];
  broken.add(LIVING).add("/pool-villa-living.webp");
  await render();
  expect(viewers).toHaveLength(0);
  expect(status()).toEqual(["failed", null]);
  broken.clear();
  await render({ retrySignal: 1 });
  expect(last().path).toBe(LIVING);
  await act(async () => last().finish());
  expect(status()).toEqual(["ready", "living"]);
});

it("does not hand over a file that does not open", async () => {
  await act(async () => last().finish());
  vi.mocked(createImageBitmap).mockRejectedValue(new Error("not a picture"));
  await render({ currentRoomId: "pool" });
  expect(status()).toEqual(["failed", "living"]);
  expect(last().path).toBe(LIVING);
});

it("falls back to the existing renderer on an unusable WebGL renderer", async () => {
  await act(async () => last().fail("tour-renderer-error"));
  expect(cb.onFallback).toHaveBeenCalledTimes(1);
});

it("shows full detail in place, keeping the view, and offers another try when it fails", async () => {
  const original = "/pool-villa-living.webp";
  await act(async () => last().finish());
  expect(detail()).toBe("available");

  broken.add(original);
  await render({ detailRequest: { roomId: "living", originalPath: original } });
  expect(detail()).toBe("failed");
  expect(status()).toEqual(["ready", "living"]);
  expect(last().path).toBe(LIVING);

  broken.clear();
  await render({ detailRequest: { roomId: "living", originalPath: original } });
  expect(detail()).toBe("loading");
  expect(status()).toEqual(["ready", "living"]);
  expect(last().path).toBe(original);
  expect(last().moves).toEqual([["same", "same", "same"]]);
  await act(async () => last().finish());
  expect(detail()).toBe("ready");
  expect(viewers).toHaveLength(1);
  expect(cb.onFallback).not.toHaveBeenCalled();
});

it("recreates the viewer on the same scene and camera after a restored context", async () => {
  await act(async () => last().finish());
  await render({ currentRoomId: "pool" });
  await act(async () => last().finish());
  const first = last();
  first.yaw = 42;
  first.pitch = -10;
  const canvas = host.querySelector("canvas")!;
  vi.useFakeTimers();

  const lost = new Event("webglcontextlost", { cancelable: true });
  await act(async () => canvas.dispatchEvent(lost));
  expect(lost.defaultPrevented).toBe(true);
  expect(status()).toEqual(["pending", "pool"]);

  await act(async () => canvas.dispatchEvent(new Event("webglcontextrestored")));
  await flush();
  expect(first.destroyed).toBe(true);
  expect(viewers).toHaveLength(2);
  expect(last()).toMatchObject({ yaw: 42, pitch: -10 });
  expect(last().path).toBe(POOL);
  await act(async () => last().finish());
  expect(status()).toEqual(["ready", "pool"]);
  await act(async () => vi.advanceTimersByTime(3_000));
  expect(cb.onFallback).not.toHaveBeenCalled();
});

it("disposes a late load again without clearing the reopened viewer's host", async () => {
  const first = last();
  await act(() => root.unmount());
  expect(first.destroyCalls).toBe(1);
  root = createRoot(host);
  await render();
  const reopened = last();

  await act(async () => first.finish());
  await flush();
  expect(first.destroyCalls).toBe(2);
  expect(reopened.destroyCalls).toBe(0);
  expect(host.querySelectorAll("canvas")).toHaveLength(1);
});

it("falls back when a lost context is not restored in time", async () => {
  await act(async () => last().finish());
  vi.useFakeTimers();
  await act(async () => host.querySelector("canvas")!.dispatchEvent(new Event("webglcontextlost", { cancelable: true })));
  await act(async () => vi.advanceTimersByTime(3_000));
  expect(cb.onFallback).toHaveBeenCalledTimes(1);
});

it("falls back when the replacement viewer cannot reload the panorama", async () => {
  await act(async () => last().finish());
  const canvas = host.querySelector("canvas")!;
  await act(async () => canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true })));
  await act(async () => canvas.dispatchEvent(new Event("webglcontextrestored")));

  expect(viewers).toHaveLength(2);
  await act(async () => last().fail("tour-file-error:<a>x</a>"));
  expect(cb.onFallback).toHaveBeenCalledTimes(1);
});

it("falls back when the restored context never finishes loading a panorama", async () => {
  await act(async () => last().finish());
  vi.useFakeTimers();
  const canvas = host.querySelector("canvas")!;
  await act(async () => canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true })));
  await act(async () => canvas.dispatchEvent(new Event("webglcontextrestored")));

  expect(viewers).toHaveLength(2);
  await act(async () => vi.advanceTimersByTime(3_000));
  expect(cb.onFallback).toHaveBeenCalledTimes(1);
});

it("prefetches likely next rooms only once the scene accepts input, and destroys the viewer on unmount", async () => {
  await act(async () => last().finish());
  vi.mocked(fetch).mockClear();
  vi.useFakeTimers();
  await render({ prefetchAllowed: true });
  expect(fetch).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTime(60));
  expect(fetched()).toEqual([POOL, SUITE]);
  const viewer = last();
  await act(() => root.unmount());
  expect(viewer.destroyed).toBe(true);
  expect(revoked).toEqual([`blob:${LIVING}`]);
  root = createRoot(host);
});

it("a drag turns the view both ways once it is ready, never while the viewer is locked", async () => {
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, value: 810 });
  HTMLElement.prototype.setPointerCapture ??= () => {};
  const drag = async () => {
    const layer = host.querySelector(".pnlm-dragfix")!;
    for (const [type, x, y] of [["pointerdown", 100, 100], ["pointermove", 50, 90], ["pointerup", 50, 90]] as const) {
      layer.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, isPrimary: true, clientX: x, clientY: y }));
    }
    await new Promise((done) => setTimeout(done, 1000));
  };
  try {
    await drag();
    expect(last()).toMatchObject({ yaw: -90, pitch: 0 });
    await act(async () => last().finish());
    await drag();
    expect(last().yaw).toBeCloseTo(-80, 1);
    expect(last().pitch).toBeCloseTo(-2, 1);
    await render({ inputLocked: true });
    await drag();
    expect(last().yaw).toBeCloseTo(-80, 1);
  } finally {
    Reflect.deleteProperty(HTMLElement.prototype, "clientHeight");
  }
}, 15_000);

it("the picture is no Tab stop: it has no name and keys do nothing there", () => {
  expect(last().container.hasAttribute("tabindex")).toBe(false);
  expect(host.querySelectorAll("[tabindex='0']")).toHaveLength(0);
});
