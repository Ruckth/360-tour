import "pannellum/build/pannellum.css";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import type { TourCanvas, TourSceneStatus } from "@/components/tour/TourCanvas";
import type { PanoramaDetailRequest, PanoramaDetailStatus } from "@/components/tour/useTourTextures";
import type { Room } from "@/lib/data/rooms";
import { markTourBench, tourBench } from "@/lib/tour/bench";
import { lookAround } from "@/lib/tour/look-around";
import { choosePanoramaWidth, panoramaRendition, TOUR_CANVAS_DPR } from "@/lib/tour/panoramas";
import { INITIAL_VIEW, pannellumView, tourHfov } from "@/lib/tour/pannellum-view";
import { nextRoomPrefetchOrder } from "@/lib/tour/texture-cache";

export type PannellumTourCanvasProps = ComponentProps<typeof TourCanvas> & {
  /** The Pannellum renderer cannot continue (no usable WebGL, lost context): mount the existing renderer. */
  onFallback: () => void;
};

type Camera = { yaw: number; pitch: number; hfov: number };
type PanoramaRenderer = {
  render(pitch: number, yaw: number, hfov: number, options?: { returnImage?: boolean; roll?: number }): unknown;
};
type PannellumViewer = {
  on(type: string, listener: (value?: unknown) => void): PannellumViewer;
  addScene(id: string, config: object): PannellumViewer;
  loadScene(id: string, pitch?: number | "same", yaw?: number | "same", hfov?: number | "same"): PannellumViewer;
  getRenderer(): PanoramaRenderer;
  getYaw(): number;
  getPitch(): number;
  getHfov(): number;
  /** The library's own live settings: a changed pitch shows with the next picture. */
  getConfig(): { pitch: number };
  setPitch(pitch: number, animated: false): PannellumViewer;
  setYaw(yaw: number, animated: false): PannellumViewer;
  setHfov(hfov: number, animated: false): PannellumViewer;
  setHfovBounds(bounds: [number, number]): PannellumViewer;
  resize(): void;
  destroy(): void;
};
type PannellumGlobal = { viewer(container: HTMLElement, config: object): PannellumViewer };

/** The largest picture this graphics card holds in one piece, as the older viewer asks it. */
function maxTextureSize() {
  const gl = document.createElement("canvas").getContext("webgl");
  const size = gl ? gl.getParameter(gl.MAX_TEXTURE_SIZE) as number : 4096;
  // Give the throwaway context back at once: phones allow only a few.
  gl?.getExtension("WEBGL_lose_context")?.loseContext();
  return size;
}

/** One panorama scene: the room and source it shows, the file loaded and the hotspots it carries. */
type Scene = { id: string; roomId: string; originalPath: string; path: string; room: Room };

/** Maximum wait for each stage of WebGL recovery: restoring the context, then reloading its scene. */
const CONTEXT_RESTORE_TIMEOUT_MS = 3_000;
/** Context recoveries per open tour; a device that keeps losing its context gets the existing renderer. */
const MAX_CONTEXT_RECOVERIES = 2;
/** The existing renderer's crossfade between rooms. */
const SCENE_FADE_MS = 400;
/**
 * How long the library keeps the outgoing room's picture at most. It counts from the moment the next
 * room is loaded, before that room is drawn: on a slow phone a fade timed by it is cut short and jumps.
 * So the fade is run here, from the first drawn frame, and this is only its upper limit.
 */
const OUTGOING_PICTURE_LIMIT_MS = 3_000;
const PREFETCH_LIMIT = 2;

let pannellumScript: Promise<PannellumGlobal> | undefined;
function loadPannellum(): Promise<PannellumGlobal> {
  pannellumScript ??= import("pannellum/build/pannellum.js").then(() => {
    const global = (window as { pannellum?: PannellumGlobal }).pannellum;
    if (!global) throw new Error("Pannellum did not load");
    return global;
  });
  // A failed chunk can be retried by a later open.
  void pannellumScript.catch(() => { pannellumScript = undefined; });
  return pannellumScript;
}

/**
 * Fetches a panorama and checks that it opens, then gives it a local address. Pannellum only ever gets
 * that address: on a file it cannot load it blanks the whole view, so a failure must be found here.
 */
async function loadPicture(path: string, signal: AbortSignal) {
  const response = await fetch(path, { signal });
  if (!response.ok) throw new Error(`Panorama answered ${response.status}`);
  const blob = await response.blob();
  (await createImageBitmap(blob)).close();
  return URL.createObjectURL(blob);
}

function sceneFor(room: Room, path: string): Scene {
  const hotspots = room.hotspots.map(({ id, targetRoomId, label, position }) => [id, targetRoomId, label, ...position]);
  return { id: JSON.stringify([room.id, room.imagePath, path, hotspots]), roomId: room.id, originalPath: room.imagePath, path, room };
}

/** Pannellum's scene config: the panorama and accessible hotspot buttons to rooms still in the tour. */
function sceneConfig(scene: Scene, picture: string, latest: { current: PannellumTourCanvasProps }, buttons: WeakMap<HTMLElement, HTMLButtonElement>) {
  const activeIds = new Set(latest.current.rooms.map((item) => item.id));
  return {
    type: "equirectangular",
    panorama: picture,
    // Every picture here is a full 2:1 one. A camera's own 360 notes would tilt the original away from its copies.
    ignoreGPanoXMP: true,
    hotSpots: scene.room.hotspots.filter((hotspot) => activeIds.has(hotspot.targetRoomId)).map((hotspot) => ({
      id: hotspot.id,
      ...pannellumView(hotspot.position),
      cssClass: "tour-pannellum-hotspot",
      createTooltipFunc: (holder: HTMLElement) => {
        const button = hotspotButton(hotspot.label, () => {
          // The viewer's navigation decides whether the guest may move now.
          if (latest.current.rooms.some((item) => item.id === hotspot.targetRoomId)) {
            latest.current.onNavigate(hotspot.targetRoomId);
          }
        });
        buttons.set(holder, button);
        holder.append(button);
      },
    })),
  };
}

/**
 * Pannellum places the holder of a hotspot and centres it by the size it measures, once; a holder
 * measured while hidden stays off by half. So the holder has no size and the button centres itself.
 */
const HOTSPOT_CLASS =
  "group pointer-events-auto absolute left-0 top-0 w-max -translate-x-1/2 -translate-y-1/2 flex min-h-11 items-center gap-2 whitespace-nowrap rounded-full border border-white/20 bg-black/45 px-3 py-2 text-xs font-semibold text-white shadow-xl backdrop-blur-md transition hover:bg-white hover:text-black";
const SVG_NS = "http://www.w3.org/2000/svg";

/** The guest hotspot button of the existing renderer, built as DOM because Pannellum positions it each frame. */
function hotspotButton(label: string, onClick: () => void) {
  const button = document.createElement("button");
  button.type = "button";
  button.dataset.testid = "tour-hotspot";
  button.className = HOTSPOT_CLASS;
  // Pannellum sets content-box on everything inside its container.
  button.style.boxSizing = "border-box";
  button.addEventListener("click", onClick);
  const dot = document.createElement("span");
  dot.className = "flex h-2.5 w-2.5 rounded-full bg-gold shadow-[0_0_18px_rgba(214,166,72,0.9)]";
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "h-3.5 w-3.5 transition group-hover:translate-x-0.5");
  for (const d of ["M18 8L22 12L18 16", "M2 12H22"]) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  button.append(dot, label, svg);
  return button;
}

/**
 * Guest panorama renderer on Pannellum, a drop-in for {@link TourCanvas}. It loads only the requested
 * room's rendition (the original when the rendition fails, or when the guest asks for full detail),
 * keeps the last ready room on screen while the next one loads or after it fails, and reports the same
 * scene status, load, failure, detail and transition callbacks. What it cannot do itself — no usable
 * WebGL, a context the browser does not restore in time, or repeated context loss — calls `onFallback`
 * for the existing renderer.
 */
export function PannellumTourCanvas({ onFallback, ...props }: PannellumTourCanvasProps) {
  const {
    rooms, currentRoomId, transitioning, onTransitionComplete, onLoadError, onStatusChange,
    retrySignal, detailRequest, onDetailStatusChange, initialTextureConfirmed,
    inputLocked = false, prefetchAllowed = false, onLoaded,
  } = props;
  const containerRef = useRef<HTMLDivElement>(null);
  // Event handlers run outside React: they read the committed props, never a stale render.
  const latest = useRef<PannellumTourCanvasProps>({ ...props, onFallback });
  useLayoutEffect(() => {
    latest.current = { ...props, onFallback };
  });
  // One entry size per open tour, as in the existing renderer. Pannellum splits wide images across two
  // textures and reports an oversized one as a renderer error, which falls back.
  const [{ maxTexture, panoramaWidth }] = useState(() => {
    const max = maxTextureSize();
    return { maxTexture: max, panoramaWidth: choosePanoramaWidth(window.innerWidth, Math.min(window.devicePixelRatio || 1, TOUR_CANVAS_DPR[1]), max) };
  });

  const room = rooms.find((item) => item.id === currentRoomId);
  const rendition = room ? panoramaRendition(room.imagePath, panoramaWidth, room.lighter) : null;
  const roomKey = room ? `${room.id}\n${room.imagePath}` : null;
  // A rendition that fails to load is replaced by the original, as in the existing renderer.
  const [originalFor, setOriginalFor] = useState<string | null>(null);
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const [failedDetail, setFailedDetail] = useState<PanoramaDetailRequest | null>(null);
  // A new requested room (or a retry) is a new attempt: earlier failures do not carry over.
  const attempt = `${roomKey}\n${retrySignal}`;
  const [lastAttempt, setLastAttempt] = useState(attempt);
  if (attempt !== lastAttempt) {
    setLastAttempt(attempt);
    setOriginalFor(null);
    setFailedKey(null);
  }

  const canLoadDetail = !!rendition?.originalWidth && Math.min(rendition.originalWidth, maxTexture) > panoramaWidth;
  const detail = canLoadDetail && room && detailRequest?.roomId === room.id &&
    detailRequest.originalPath === room.imagePath ? detailRequest : null;
  const useOriginal = !!room && (originalFor === roomKey || (!!detail && detail !== failedDetail));
  const wanted = useMemo(() => room
    ? sceneFor(room, useOriginal ? room.imagePath : panoramaRendition(room.imagePath, panoramaWidth, room.lighter).path)
    : null, [panoramaWidth, room, useOriginal]);
  const wantedPath = wanted?.path ?? null;

  const [shown, setShown] = useState<Scene | null>(null);
  const [fading, setFading] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [library, setLibrary] = useState<PannellumGlobal>();
  const [arrived, setArrived] = useState<ReadonlySet<string>>(() => new Set());
  const [started, setStarted] = useState(false);
  const mountViewer = !!library && !!wanted && (started || (initialTextureConfirmed && arrived.has(wanted.path)));
  // Once mounted, keep the last confirmed room visible if the catalog connection drops.
  if (mountViewer && !started) setStarted(true);

  /** Each hotspot holder's button: taken out of the page while arrows are hidden, as in the existing renderer. */
  const buttons = useRef(new WeakMap<HTMLElement, HTMLButtonElement>());
  /** Fetched and checked panoramas: path → local address. Holds the one on screen and the one wanted. */
  const pictures = useRef(new Map<string, string>());
  const viewerRef = useRef<PannellumViewer | null>(null);
  const loadingRef = useRef<Scene | null>(null);
  const shownRef = useRef<Scene | null>(null);
  const wantedRef = useRef(wanted);
  const detailRef = useRef(detail);
  const recoveringRef = useRef(false);
  const waitingForConfirmation = useRef<Scene | null>(null);
  const recoveries = useRef(0);
  const fellBack = useRef(false);
  useLayoutEffect(() => {
    wantedRef.current = wanted;
    detailRef.current = detail;
  });

  const fallback = useCallback(() => {
    if (fellBack.current) return;
    fellBack.current = true;
    markTourBench("pannellum_fallback");
    latest.current.onFallback();
  }, []);

  /** Shows the wanted scene once its picture is here and the viewer is idle; Pannellum ignores loadScene mid-load. */
  const reconcile = useCallback(() => {
    const viewer = viewerRef.current;
    const next = wantedRef.current;
    if (!viewer || !next || loadingRef.current || recoveringRef.current || !latest.current.initialTextureConfirmed) return;
    if (shownRef.current?.id === next.id) return;
    const picture = pictures.current.get(next.path);
    if (!picture) return;
    loadingRef.current = next;
    viewer.addScene(next.id, sceneConfig(next, picture, latest, buttons.current));
    viewer.loadScene(next.id, "same", "same", "same");
  }, []);

  useEffect(() => {
    let active = true;
    void loadPannellum().then(
      (loaded) => { if (active) setLibrary(loaded); },
      () => { if (active) fallback(); },
    );
    return () => { active = false; };
  }, [fallback]);

  useEffect(() => {
    const held = pictures.current;
    return () => {
      for (const picture of held.values()) URL.revokeObjectURL(picture);
      held.clear();
    };
  }, []);

  // Fetches the wanted panorama. It starts before the library has arrived, and a failure leaves the
  // room on screen as it is.
  useEffect(() => {
    const next = wantedRef.current;
    if (!next || !initialTextureConfirmed) return;
    if (pictures.current.has(next.path)) {
      reconcile();
      return;
    }
    const controller = new AbortController();
    void loadPicture(next.path, controller.signal).then(
      (picture) => {
        if (controller.signal.aborted) {
          URL.revokeObjectURL(picture);
          return;
        }
        pictures.current.set(next.path, picture);
        setArrived((paths) => new Set(paths).add(next.path));
        setFailedKey(null);
        reconcile();
      },
      () => {
        if (controller.signal.aborted) return;
        const key = `${next.roomId}\n${next.originalPath}`;
        const onScreen = shownRef.current;
        if (next.path !== next.originalPath) {
          setOriginalFor(key);
        } else if (detailRef.current && onScreen?.roomId === next.roomId && onScreen.originalPath === next.originalPath) {
          // Only the sharper picture failed: the room stays, with a "try again" on the detail button.
          setFailedDetail(detailRef.current);
        } else {
          markTourBench("texture_load_failed");
          setFailedKey(key);
        }
      },
    );
    return () => controller.abort();
  }, [initialTextureConfirmed, reconcile, retrySignal, roomKey, wantedPath]);

  // Viewer lifecycle: create only after confirmation, and destroy on unmount.
  useEffect(() => {
    const container = containerRef.current;
    const first = shownRef.current ?? wantedRef.current;
    if (!container || !first || !library || !mountViewer) return;
    let disposed = false;
    let camera: Camera | null = null;
    let awaitingContext = false;
    let restoreTimer: number | undefined;
    let instance: { viewer: PannellumViewer; host: HTMLDivElement } | null = null;
    /** The outgoing pictures that still cover the room, and the frame or timer their fade waits for. */
    let outgoing: HTMLElement[] = [];
    let fadeFrame = 0;
    let fadeTimer: number | undefined;

    function stopFade() {
      window.cancelAnimationFrame(fadeFrame);
      window.clearTimeout(fadeTimer);
    }

    function endFade() {
      stopFade();
      // The library takes them out of the page itself, at its limit.
      for (const picture of outgoing) {
        picture.style.display = "none";
        picture.removeAttribute("src");
      }
      outgoing = [];
      setFading(false);
    }

    /** Fades the outgoing room out over the one just loaded, once that one has been drawn. */
    function startFade() {
      stopFade();
      outgoing = [...container!.querySelectorAll<HTMLElement>(".pnlm-fade-img[src]")];
      setFading(outgoing.length > 0);
      if (!outgoing.length) return;
      for (const picture of outgoing) {
        picture.style.transition = "none";
        picture.style.opacity = "1";
      }
      fadeFrame = window.requestAnimationFrame(() => {
        fadeFrame = window.requestAnimationFrame(() => {
          for (const picture of outgoing) {
            picture.style.transition = `opacity ${SCENE_FADE_MS}ms`;
            picture.style.opacity = "0";
          }
          fadeTimer = window.setTimeout(endFade, SCENE_FADE_MS);
        });
      });
    }

    function disposeInstance(viewer: PannellumViewer, host: HTMLDivElement) {
      try {
        viewer.destroy();
      } finally {
        host.remove();
      }
    }

    function disposeCurrent() {
      const previous = instance;
      stopFade();
      outgoing = [];
      instance = null;
      viewerRef.current = null;
      if (previous) disposeInstance(previous.viewer, previous.host);
    }

    function create(global: PannellumGlobal, scene: Scene, view: Camera | null) {
      const picture = pictures.current.get(scene.path);
      if (!picture) throw new Error("No picture for this scene");
      const hfov = view?.hfov ?? tourHfov(container!.clientWidth, container!.clientHeight);
      loadingRef.current = scene;
      // A late completion belongs to this host only. Pannellum clears its host in destroy().
      const host = document.createElement("div");
      Object.assign(host.style, { position: "absolute", inset: "0", background: "#000", fontFamily: "inherit", lineHeight: "inherit" });
      container!.append(host);
      const config = {
        default: {
          firstScene: scene.id,
          autoLoad: true,
          showControls: false,
          compass: false,
          mouseZoom: false,
          doubleClickZoom: false,
          keyboardZoom: false,
          disableKeyboardCtrl: true,
          // Look-around matches the existing renderer: drag only, no zoom, and its speed (`lookAround`).
          draggable: false,
          hfov,
          minHfov: hfov,
          maxHfov: hfov,
          yaw: view?.yaw ?? INITIAL_VIEW.yaw,
          pitch: view?.pitch ?? INITIAL_VIEW.pitch,
          sceneFadeDuration: OUTGOING_PICTURE_LIMIT_MS,
          backgroundColor: [0, 0, 0],
        },
        scenes: { [scene.id]: sceneConfig(scene, picture, latest, buttons.current) },
      };
      let viewer: PannellumViewer;
      try {
        viewer = global.viewer(host, config);
      } catch (error) {
        host.remove();
        throw error;
      }
      // The library makes its box a Tab stop, for keys that are off here: nothing to do there, and no name.
      host.removeAttribute("tabindex");
      instance = { viewer, host };
      viewerRef.current = viewer;

      function isCurrent() {
        if (!disposed && viewerRef.current === viewer) return true;
        // The library's image request can finish after destroy() and allocate a renderer and
        // document listeners. Dispose again once that callback stack has returned.
        queueMicrotask(() => disposeInstance(viewer, host));
        return false;
      }
      let instrumented: PanoramaRenderer | undefined;
      viewer.on("load", () => {
        if (!isCurrent() || awaitingContext) return;
        const loaded = loadingRef.current;
        loadingRef.current = null;
        if (!loaded) return;
        window.clearTimeout(restoreTimer);
        markTourBench("pannellum_scene_loaded");
        shownRef.current = loaded;
        // Keep the pictures on screen and wanted next; the browser's cache has the others.
        for (const [path, held] of pictures.current) {
          if (path === loaded.path || path === wantedRef.current?.path) continue;
          URL.revokeObjectURL(held);
          pictures.current.delete(path);
        }
        const probe = tourBench();
        if (probe) {
          // The load event precedes the library's first draw. Observe its actual render call,
          // excluding the offscreen snapshots it uses to build a scene transition.
          const renderer = viewer.getRenderer();
          if (renderer !== instrumented) {
            const draw = renderer.render;
            renderer.render = (...args) => {
              const result = draw.apply(renderer, args);
              const visible = shownRef.current;
              if (!disposed && viewerRef.current === viewer && visible && !recoveringRef.current && !args[3]?.returnImage) {
                probe.frame(args[1], visible.roomId);
              }
              return result;
            };
            instrumented = renderer;
          }
        }
        recoveringRef.current = false;
        setRecovering(false);
        setShown(loaded);
        startFade();
        const current = latest.current;
        waitingForConfirmation.current = null;
        if (current.currentRoomId === loaded.roomId &&
          current.rooms.find((item) => item.id === loaded.roomId)?.imagePath === loaded.originalPath) {
          if (current.initialTextureConfirmed) current.onLoaded();
          else waitingForConfirmation.current = loaded;
        }
        reconcile();
      });
      viewer.on("scenechangefadedone", () => {
        // The limit of an earlier room's picture must not end the fade of a later one.
        if (!disposed && viewerRef.current === viewer && outgoing.length && !outgoing.some((picture) => picture.isConnected)) endFade();
      });
      // The picture was fetched and opened already, so what fails here is the renderer itself.
      viewer.on("error", () => {
        if (!isCurrent() || awaitingContext) return;
        loadingRef.current = null;
        fallback();
      });
    }

    function onContextLost(event: Event) {
      if (!(event.target instanceof HTMLCanvasElement)) return;
      const viewer = viewerRef.current;
      if (!viewer) return;
      // Allow the browser to restore the context; until then the scene is not interactive.
      event.preventDefault();
      awaitingContext = true;
      camera = { yaw: viewer.getYaw(), pitch: viewer.getPitch(), hfov: viewer.getHfov() };
      recoveringRef.current = true;
      setRecovering(true);
      window.clearTimeout(restoreTimer);
      restoreTimer = window.setTimeout(fallback, CONTEXT_RESTORE_TIMEOUT_MS);
    }
    function onContextRestored(event: Event) {
      if (!(event.target instanceof HTMLCanvasElement) || !awaitingContext) return;
      awaitingContext = false;
      window.clearTimeout(restoreTimer);
      if (++recoveries.current > MAX_CONTEXT_RECOVERIES) {
        fallback();
        return;
      }
      // Pannellum cannot rebuild its GPU state: replace the viewer on the same scene and camera.
      disposeCurrent();
      loadingRef.current = null;
      const scene = shownRef.current ?? wantedRef.current;
      if (!scene || !library || !latest.current.initialTextureConfirmed) {
        fallback();
        return;
      }
      try {
        create(library, scene, camera);
        restoreTimer = window.setTimeout(fallback, CONTEXT_RESTORE_TIMEOUT_MS);
      } catch {
        fallback();
      }
    }
    container.addEventListener("webglcontextlost", onContextLost, true);
    container.addEventListener("webglcontextrestored", onContextRestored, true);

    try {
      create(library, first, null);
      markTourBench("pannellum_created");
    } catch {
      fallback();
    }

    const stopLooking = lookAround(container, ".pnlm-dragfix", (yaw, pitch) => {
      const viewer = viewerRef.current;
      if (!viewer || loadingRef.current || recoveringRef.current || latest.current.inputLocked) return;
      // Each setter draws at once: draw one picture for both directions.
      if (yaw) {
        viewer.getConfig().pitch += pitch;
        viewer.setYaw(viewer.getYaw() + yaw, false);
      } else viewer.setPitch(viewer.getPitch() + pitch, false);
    });

    const resize = new ResizeObserver(() => {
      const viewer = viewerRef.current;
      if (!viewer || recoveringRef.current) return;
      const hfov = tourHfov(container.clientWidth, container.clientHeight);
      viewer.resize();
      viewer.setHfovBounds([hfov, hfov]);
      viewer.setHfov(hfov, false);
    });
    resize.observe(container);

    return () => {
      disposed = true;
      window.clearTimeout(restoreTimer);
      stopLooking();
      resize.disconnect();
      container.removeEventListener("webglcontextlost", onContextLost, true);
      container.removeEventListener("webglcontextrestored", onContextRestored, true);
      disposeCurrent();
      loadingRef.current = null;
      shownRef.current = null;
      recoveringRef.current = false;
      waitingForConfirmation.current = null;
    };
    // One viewer per open tour once a first scene exists; later scenes reconcile into it.
  }, [fallback, library, mountViewer, reconcile]);

  useEffect(() => reconcile(), [reconcile, wanted, initialTextureConfirmed]);

  const currentFailed = roomKey !== null && failedKey === roomKey;
  const currentReady = !!shown && !!room && shown.roomId === room.id && shown.originalPath === room.imagePath &&
    !currentFailed && !recovering;
  const status: TourSceneStatus = currentFailed
    ? "failed"
    : !shown
      ? "loading"
      : !currentReady
        ? "pending"
        : transitioning
          ? fading ? "crossfade" : "pending"
          : "ready";
  const shownRoomId = shown?.roomId ?? null;

  let detailStatus: PanoramaDetailStatus = null;
  if (currentReady && canLoadDetail) {
    const sharp = shown.path === shown.originalPath;
    if (detail) detailStatus = sharp ? "ready" : detail === failedDetail ? "failed" : "loading";
    else if (!sharp) detailStatus = "available";
  }

  useEffect(() => {
    if (!initialTextureConfirmed || !currentReady || !shown || waitingForConfirmation.current !== shown) return;
    waitingForConfirmation.current = null;
    onLoaded();
  }, [currentReady, initialTextureConfirmed, onLoaded, shown]);
  useEffect(() => { onLoadError?.(currentFailed); }, [currentFailed, onLoadError]);
  useEffect(() => { onStatusChange?.(status, shownRoomId); }, [onStatusChange, shownRoomId, status]);
  useEffect(() => { onDetailStatusChange?.(detailStatus); }, [detailStatus, onDetailStatusChange]);
  useEffect(() => {
    if (transitioning && currentReady && !fading) onTransitionComplete();
  }, [currentReady, fading, onTransitionComplete, transitioning]);

  // Warm the HTTP cache for likely next rooms only once the guest can use the current one.
  const prefetchPaths = useMemo(() => {
    if (status !== "ready" || !prefetchAllowed || inputLocked || !room) return [];
    const order = nextRoomPrefetchOrder({
      currentRoomId: room.id,
      hotspotTargetIds: room.hotspots.map((hotspot) => hotspot.targetRoomId),
      orderedRoomIds: rooms.map((item) => item.id),
    });
    return order.slice(0, PREFETCH_LIMIT).flatMap((id) => {
      const next = rooms.find((item) => item.id === id);
      return next ? [panoramaRendition(next.imagePath, panoramaWidth, next.lighter).path] : [];
    });
  }, [inputLocked, panoramaWidth, prefetchAllowed, room, rooms, status]);
  const prefetchKey = prefetchPaths.join("\n");
  useEffect(() => {
    if (!prefetchKey) return;
    const controller = new AbortController();
    let afterPaint: number | undefined;
    const beforePaint = window.requestAnimationFrame(() => {
      afterPaint = window.requestAnimationFrame(() => {
        for (const path of prefetchKey.split("\n")) {
          void fetch(path, { signal: controller.signal }).then((response) => response.blob()).catch(() => undefined);
        }
      });
    });
    return () => {
      window.cancelAnimationFrame(beforePaint);
      if (afterPaint !== undefined) window.cancelAnimationFrame(afterPaint);
      controller.abort();
    };
  }, [prefetchKey]);

  useEffect(() => markTourBench("canvas_mounted"), []);

  const showHotspots = !transitioning && currentReady;
  useLayoutEffect(() => {
    for (const holder of containerRef.current!.querySelectorAll<HTMLElement>(".tour-pannellum-hotspot")) {
      const button = buttons.current.get(holder);
      if (!button) continue;
      if (!showHotspots) button.remove();
      else if (button.parentNode !== holder) holder.append(button);
    }
  }, [showHotspots, shown]);

  return (
    <div
      ref={containerRef}
      data-testid="tour-pannellum"
      data-renderer="pannellum"
      // Pannellum's unlayered stylesheet outranks utilities: keep the full-screen box, black backdrop and
      // site type inline.
      style={{ position: "absolute", inset: 0, background: "#000", fontFamily: "inherit", lineHeight: "inherit" }}
      className={[
        // Pannellum draws its own load and error boxes; the viewer shows the tour's.
        "[&_.pnlm-load-box]:!hidden [&_.pnlm-error-msg]:!hidden [&_.pnlm-about-msg]:!hidden",
        "[&_.pnlm-dragfix]:cursor-grab [&_.pnlm-dragfix]:touch-none [&_.pnlm-dragfix]:active:cursor-grabbing",
        // Drag stops while locked; hotspot buttons still receive clicks and the viewer decides.
        inputLocked && "[&_.pnlm-dragfix]:pointer-events-none",
      ].filter(Boolean).join(" ")}
    />
  );
}
