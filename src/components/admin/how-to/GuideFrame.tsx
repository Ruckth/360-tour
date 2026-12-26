import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { GuideScreen } from "convex/shared/guides/types";
import { cn } from "@/lib/utils";
import { frameAddress, store } from "./frame-files";
import type { Player } from "./player";

/** Window sizes the app's phone and computer layouts are made for. */
const SIZE: Record<GuideScreen, { w: number; h: number }> = { phone: { w: 390, h: 680 }, computer: { w: 1280, h: 760 } };
/** With less than this the app's own sheets have no room to scroll. A shorter window sees a part, and the camera follows. */
const SHORTEST = 480;
/** How long the frame waits for the step's picture, at most. */
const HEAD_START = 1200;

/**
 * The app's real screen in a locked frame: scripts run and forms save, but it has no address of its own, no storage and
 * no way to the server. The page shrinks it to fit and moves a camera over it, so the control of this step can be read.
 */
export function GuideFrame({ player: { frame, frameKey, state, tell }, screen, title, wants, picture, className, real }: {
  player: Player; screen: GuideScreen; title: string; className?: string;
  /** What it opens with, so its files are fetched together. */
  wants: (string | false)[];
  /** This step's picture, to look at while the screen itself loads. */
  picture?: string;
  /** On a phone in full screen: nothing is shrunk, so every button has its true size. */
  real?: boolean;
}) {
  // Only what it opens with: the address stays, or the browser would count another as a page visited.
  const [address] = useState(() => frameAddress(wants));
  // On a phone's line the picture gets a head start: it is there seconds before the screen, at a tenth of its size. The
  // frame never depends on it: it opens once the picture is there, has failed, is no longer wanted, or takes too long.
  // At a desk, or with the files already here, the screen is as quick as its picture and does not wait.
  const [open, setOpen] = useState(() => !picture || store.full || matchMedia("(pointer: fine)").matches);
  if (!open && (!picture || state.phase !== "loading")) setOpen(true);
  useEffect(() => {
    if (open) return;
    const timer = setTimeout(() => setOpen(true), HEAD_START);
    return () => clearTimeout(timer);
  }, [open]);
  const port = useRef<HTMLDivElement>(null), world = useRef<HTMLDivElement>(null), motion = useRef<Animation>(undefined);
  const [{ width, tall }, setPort] = useState({ width: 0, tall: 0 });
  const { w, h } = real && width && tall ? { w: width, h: Math.max(tall, SHORTEST) } : SIZE[screen];
  useLayoutEffect(() => {
    const element = port.current!;
    const measure = () => setPort({ width: element.clientWidth, tall: element.clientHeight });
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(element);
    return () => watch.disconnect();
  }, []);

  const { box, around, phase } = state, fit = width / w, small = screen === "computer" && !!width && width < 420;
  const height = real ? tall : small ? Math.round(width * 0.8) : Math.round(h * fit);
  // The camera frames the part of the screen the control belongs to: near enough to read, never past the screen's edge.
  // A bigger frame needs less of it, and keeps more of the page around the control.
  const closer = width > 640 ? 1.22 : 1.55;
  const near = small ? Math.max(fit, 0.68)
    : box && around && screen === "computer" ? Math.max(fit, Math.min(1, fit * closer, (width * 0.95) / around.w, (height * 0.95) / around.h)) : fit;
  const slide = (from: number, size: number, partFrom: number, partSize: number, view: number, whole: number) => {
    const middle = !small && partSize * near <= view ? partFrom + partSize / 2 : from + size / 2;
    return Math.min(0, Math.max(view - whole * near, view / 2 - middle * near));
  };
  const x = box && around ? slide(box.x, box.w, around.x, around.w, width, w) : 0, y = box && around ? slide(box.y, box.h, around.y, around.h, height, h) : 0;
  const view = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px) scale(${near.toFixed(4)})`;
  const shown = useRef("");
  useLayoutEffect(() => {
    const element = world.current!;
    if (!width || shown.current === view) return;
    const from = shown.current && getComputedStyle(element).transform;
    shown.current = element.style.transform = view;
    motion.current?.cancel();
    if (from && !matchMedia("(prefers-reduced-motion: reduce)").matches) motion.current = element.animate([{ transform: from }, { transform: view }], { duration: 620, easing: "cubic-bezier(.3,.7,.2,1)" });
  }, [view, width]);
  // Pause stops the camera too, not only the pointer.
  useEffect(() => { if (motion.current?.playState === "running" && phase === "paused") motion.current.pause(); else if (motion.current?.playState === "paused" && phase !== "paused") motion.current.play(); }, [phase]);
  // The frame does not know its scale until it is ready. Its pointer keeps one size whatever the scale.
  useEffect(() => { if (phase !== "loading" && near) tell({ type: "camera", scale: near }); }, [phase, near, tell]);
  useEffect(() => { if (["ready", "playing", "held"].includes(phase)) store.full = true; }, [phase]);

  const theirs = state.practise && phase !== "held";
  // The reader's turn: Tab goes on inside the screen. A finger needs no focus.
  useEffect(() => { if (phase === "yours" && matchMedia("(pointer: fine)").matches && document.activeElement !== frame.current) frame.current?.focus({ preventScroll: true }); }, [phase, frame]);
  return (
    <div ref={port} className={cn("relative overflow-hidden bg-background", className)} style={real ? undefined : { height: height || undefined, aspectRatio: height ? undefined : `${w}/${h}` }}>
      <div ref={world} className="absolute left-0 top-0 origin-top-left" style={{ width: w, height: h }}>
        {open ? <iframe
          key={frameKey} ref={frame} title={title} sandbox="allow-scripts allow-forms" src={address} width={w} height={h} className="block border-0"
          tabIndex={state.practise ? 0 : -1} aria-hidden={state.practise ? undefined : true} style={{ pointerEvents: theirs ? "auto" : "none", colorScheme: "normal" }}
        /> : null}
      </div>
      {phase === "loading" ? <div aria-hidden className={cn("absolute inset-0 bg-background", !picture && "motion-safe:animate-pulse")}>
        {/* eslint-disable-next-line react-app/no-raw-img -- a step picture made by this build, already small. */}
        {picture ? <img src={picture} alt="" fetchPriority="high" onLoad={() => setOpen(true)} onError={() => setOpen(true)} className="size-full object-cover object-top" /> : null}
      </div> : null}
    </div>
  );
}
