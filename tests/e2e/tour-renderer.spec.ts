import sharp from "sharp";
import { expect, test } from "./fixtures";

const room = "/rooms/pool-villa";
const alternateViewer = /\/assets\/PannellumTourViewer-[^/]+\.js$/;
const standardCanvas = /\/assets\/TourCanvas-[^/]+\.js$/;

test.use({
  launchOptions: { args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] },
});

test("direct tour and reopen use the lightweight viewer without requesting Three.js", async ({ page }) => {
  const scripts: string[] = [];
  let stage = "direct";
  const heavyRequests: { stage: string; initiator: string[] }[] = [];
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Network.enable");
  cdp.on("Network.requestWillBeSent", (event) => {
    if (!standardCanvas.test(new URL(event.request.url).pathname)) return;
    heavyRequests.push({ stage, initiator: event.initiator.stack?.callFrames.map((frame) => new URL(frame.url, page.url()).pathname) ?? [] });
  });
  page.on("request", (request) => {
    if (request.resourceType() === "script") scripts.push(new URL(request.url()).pathname);
  });
  const response = await page.goto(room + "?tour=1");
  expect(response?.ok()).toBe(true);
  const html = await response!.text();
  expect(html).toMatch(/rel="modulepreload"[^>]*PannellumTourViewer-/);

  const viewer = page.getByTestId("tour-viewer");
  await expect(viewer).toHaveAttribute("data-tour-renderer", "pannellum");
  await expect(viewer).toHaveAttribute("data-shown-room", "pv-living");
  await expect(viewer).toHaveAttribute("aria-busy", "false");
  stage = "switch scene";
  await viewer.getByRole("button", { name: "Pool Area", exact: true }).last().click();
  await expect(viewer).toHaveAttribute("data-shown-room", "pv-pool");
  await expect(viewer).toHaveAttribute("aria-busy", "false");
  await expect(viewer).toHaveAttribute("data-tour-renderer", "pannellum");

  stage = "recover WebGL";
  const canvas = viewer.getByTestId("tour-pannellum").locator("canvas");
  const beforeReset = await canvas.elementHandle();
  if (!beforeReset) throw new Error("The trial did not mount a canvas");
  await beforeReset.evaluate((element) => {
    if (!(element instanceof HTMLCanvasElement)) throw new Error("Expected a panorama canvas");
    const gl = element.getContext("webgl") ?? element.getContext("webgl2");
    const extension = gl?.getExtension("WEBGL_lose_context");
    if (!extension) throw new Error("Software WebGL did not expose context recovery");
    extension.loseContext();
    window.setTimeout(() => extension.restoreContext(), 250);
  });
  await expect.poll(() => beforeReset.evaluate((element) => element.isConnected)).toBe(false);
  await expect(viewer).toHaveAttribute("data-shown-room", "pv-pool");
  await expect(viewer).toHaveAttribute("aria-busy", "false");
  const region = page.viewportSize()!;
  const pixel = await page.screenshot({ clip: { x: region.width / 2 - 40, y: region.height / 2 - 30, width: 80, height: 60 } });
  const stats = await sharp(pixel).removeAlpha().stats();
  expect(stats.channels.slice(0, 3).reduce((total, channel) => total + channel.mean, 0) / 3).toBeGreaterThan(15);
  await expect(viewer).toHaveAttribute("data-tour-renderer", "pannellum");

  stage = "close";
  await viewer.getByRole("button", { name: "Close tour", exact: true }).click();
  await expect(page).toHaveURL((url) => !url.searchParams.has("tour") && !url.searchParams.has("tourRenderer"));
  stage = "reopen";
  await page.getByRole("button", { name: /Explore (in )?360/i }).first().click();
  await expect(viewer).toHaveAttribute("data-tour-renderer", "pannellum");
  await expect(viewer).toHaveAttribute("data-shown-room", "pv-living");
  await expect(viewer).toHaveAttribute("aria-busy", "false");
  expect(scripts.some((path) => alternateViewer.test(path))).toBe(true);
  expect(heavyRequests).toEqual([]);
  expect(scripts.some((path) => standardCanvas.test(path))).toBe(false);
});

test("a failed lightweight viewer opens the older one", async ({ page }) => {
  await page.route(alternateViewer, (route) => route.abort("failed"));
  await page.goto(room + "?tour=1");
  const viewer = page.getByTestId("tour-viewer");
  await expect(viewer).toHaveAttribute("data-tour-renderer", "three");
  // The older viewer draws its first room with the processor here: 5 s on an idle machine, more on a busy one.
  await expect(viewer).toHaveAttribute("data-shown-room", "pv-living", { timeout: 25_000 });
  await expect(viewer).toHaveAttribute("aria-busy", "false");
});

test("a failed older canvas download stays inside the tour and can retry from a fresh page", async ({ page }) => {
  await page.route(standardCanvas, (route) => route.abort("failed"));
  await page.goto(room + "?tour=1");
  const viewer = page.getByTestId("tour-viewer");
  await expect(viewer).toHaveAttribute("data-tour-renderer", "pannellum");
  await expect(viewer).toHaveAttribute("aria-busy", "false");

  await viewer.getByTestId("tour-pannellum").locator("canvas").dispatchEvent("webglcontextlost");
  await expect(viewer).toHaveAttribute("data-scene-status", "failed");
  const error = viewer.getByRole("alert");
  await expect(error.getByRole("button", { name: "Close", exact: true })).toBeVisible();

  await page.unroute(standardCanvas);
  await error.getByRole("button", { name: "Try again", exact: true }).click();
  await expect(page).toHaveURL((url) => url.searchParams.get("tour") === "1" && url.searchParams.get("tourRenderer") === "three");
  await expect(viewer).toHaveAttribute("data-tour-renderer", "three");
  await expect(viewer).toHaveAttribute("data-shown-room", "pv-living");
  await expect(viewer).toHaveAttribute("aria-busy", "false");
});

test("closing during the first panorama leaves no Pannellum listeners behind", async ({ page }) => {
  await page.addInitScript(() => {
    const add = EventTarget.prototype.addEventListener;
    const remove = EventTarget.prototype.removeEventListener;
    const listeners = new Set<EventListenerOrEventListenerObject>();
    const counts = { everAdded: 0, current: 0 };
    Object.defineProperty(window, "__trialListeners", { value: counts });
    EventTarget.prototype.addEventListener = function (type, listener, options) {
      if (this === window && type === "orientationchange" && listener && new Error().stack?.includes("/pannellum-")) {
        listeners.add(listener);
        counts.everAdded++;
        counts.current = listeners.size;
      }
      add.call(this, type, listener, options);
    };
    EventTarget.prototype.removeEventListener = function (type, listener, options) {
      if (this === window && type === "orientationchange" && listener && listeners.delete(listener)) {
        counts.current = listeners.size;
      }
      remove.call(this, type, listener, options);
    };
  });
  const counts = () => page.evaluate(() =>
    (window as unknown as { __trialListeners: { everAdded: number; current: number } }).__trialListeners,
  );

  const image = /\/tour\/panoramas\/v1\/pool-villa-living-\d+\.webp$/;
  let requested!: () => void;
  let release!: () => void;
  const requestStarted = new Promise<void>((resolve) => { requested = resolve; });
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route(image, async (route) => {
    requested();
    await held;
    await route.continue();
  });
  await page.goto(room + "?tour=1");
  try {
    await requestStarted;
    await page.getByTestId("tour-viewer").getByRole("button", { name: "Close", exact: true }).click();
    await expect(page.getByTestId("tour-viewer")).toHaveCount(0);
  } finally {
    release();
  }
  // The closed tour's picture was given up, so it never reaches the library.
  await page.getByRole("button", { name: /Explore (in )?360/i }).first().click();
  await expect(page.getByTestId("tour-viewer")).toHaveAttribute("data-shown-room", "pv-living");
  await expect(page.getByTestId("tour-viewer")).toHaveAttribute("data-tour-renderer", "pannellum");
  await expect.poll(async () => (await counts()).current).toBe(1);
  await page.getByTestId("tour-viewer").getByRole("button", { name: "Close tour", exact: true }).click();
  await expect.poll(async () => (await counts()).current).toBe(0);
});

for (const [name, viewport, from, to, swipes] of [
  ["finger", { width: 390, height: 844 }, 330, 70, 7.3],
  ["mouse", { width: 1280, height: 800 }, 900, 400, 3.7],
] as const) {
  test.describe(`looking around with a ${name}`, () => {
    test.use({ viewport, hasTouch: name === "finger", isMobile: name === "finger" });
    test("goes all the way round in no more swipes than the older viewer", async ({ page }) => {
      await page.addInitScript(() => {
        const turned = { yaw: 0, last: undefined as number | undefined };
        Object.assign(window, { turned, __tourBench: { mark() {}, frame(yaw: number) {
          if (turned.last !== undefined) turned.yaw += Math.atan2(Math.sin(yaw - turned.last), Math.cos(yaw - turned.last));
          turned.last = yaw;
        } } });
      });
      await page.goto(room + "?tour=1");
      const viewer = page.getByTestId("tour-viewer");
      await expect(viewer).toHaveAttribute("data-scene-status", "ready");
      await expect(viewer).toHaveAttribute("aria-busy", "false");
      const turned = () => page.evaluate(() => (window as unknown as { turned: { yaw: number } }).turned.yaw * 180 / Math.PI);
      const start = await turned();
      const steps = 10, x = (i: number) => from + (to - from) * i / steps;
      if (name === "mouse") {
        await page.mouse.move(from, 250);
        await page.mouse.down();
        for (let i = 1; i <= steps; i++) await page.mouse.move(x(i), 250);
        await page.mouse.up();
      } else {
        const touch = await page.context().newCDPSession(page);
        await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: from, y: 420 }] });
        for (let i = 1; i <= steps; i++) await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x(i), y: 420 }] });
        await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      }
      await expect.poll(async () => 360 / Math.abs(await turned() - start)).toBeLessThanOrEqual(swipes);
      // The picture is no Tab stop of its own: each one has a name.
      for (let i = 0; i < 8; i++) {
        await page.keyboard.press("Tab");
        expect(await page.evaluate(() => (document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent ?? "").trim())).not.toBe("");
      }
    });
  });
}
