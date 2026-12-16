// After Kokonut UI's Contact Sheet, MIT (kokonutui.com): images by URL only, every string from `copy`.
import { Check, Download, ZoomIn } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type ContactFrame = {
  id: string;
  /** A 3:2 image URL the page already may load (the resort's own storage). */
  src: string;
  alt: string;
  /** A closer crop of the same file: where it sits (0 to 1) and how far in (1 = whole image). */
  x?: number;
  y?: number;
  zoom?: number;
};

export type ContactMark = "pick" | "strike";

export type ContactSheetCopy = {
  hint: string;
  loupe: string;
  tally: (picked: number, struck: number) => string;
  clear: string;
  action: (picked: number) => string;
  /** After `onDownload`, until the marks change. */
  done: string;
  /** Names a frame button: its number, alt text and mark. */
  frame: (number: number, alt: string, mark: ContactMark | undefined) => string;
  strip: (number: number) => string;
};

export const CONTACT_SHEET_COPY: ContactSheetCopy = {
  hint: "Click a photo to circle it, again to strike it. P picks, X strikes.",
  loupe: "Loupe",
  tally: (picked, struck) => `${picked} picked · ${struck} struck`,
  clear: "Clear",
  action: (picked) => `Download ${picked}`,
  done: "Downloaded",
  frame: (number, alt, mark) => `Photo ${number}: ${alt}${mark === "pick" ? ", picked" : mark === "strike" ? ", struck" : ""}`,
  strip: (number) => `Strip ${number}`,
};

/** How far the loupe magnifies, and its size in px. */
const ZOOM = 3;
const LOUPE = 128;

const reducedMotion = () => typeof window !== "undefined" && (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false);
const imageStyle = (frame: ContactFrame): CSSProperties => ({
  backgroundImage: `url(${JSON.stringify(frame.src)})`,
  backgroundSize: `${(frame.zoom ?? 1) * 100}%`,
  backgroundPosition: `${(frame.x ?? 0.5) * 100}% ${(frame.y ?? 0.5) * 100}%`,
});
/** Focus from the keyboard, not a click or tap (those show the loupe under the pointer, or not at all). */
const keyboardFocus = (el: Element) => {
  try {
    return el.matches(":focus-visible");
  } catch {
    return true;
  }
};
const nextMark = (mark: ContactMark | undefined): ContactMark | undefined => (!mark ? "pick" : mark === "pick" ? "strike" : undefined);

/** A china-marker loop that runs a little past its start, seeded so each frame keeps its own. */
function loopPath(seed: number) {
  let s = seed * 9301 + 49_297;
  const rand = () => { s = (s * 9301 + 49_297) % 233_280; return s / 233_280; };
  const start = -2.2 + rand() * 0.6;
  const sweep = Math.PI * 2 + 0.35 + rand() * 0.3;
  const tilt = (rand() - 0.5) * 0.12;
  const points: string[] = [];
  for (let i = 0; i <= 48; i++) {
    const t = i / 48;
    const a = start + sweep * t;
    const r = 1 + t * 0.06;
    const x = 50 + Math.cos(a) * 52 * r - Math.sin(a) * 55 * r * tilt;
    const y = 50 + Math.sin(a) * 55 * r + Math.cos(a) * 52 * r * tilt;
    points.push(`${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`);
  }
  return points.join(" ");
}

/** The mark drawn over a frame: a gold loop for a pick, a cross for a strike. It draws in once. */
function MarkStroke({ mark, seed }: { mark: ContactMark; seed: number }) {
  const svg = useRef<SVGSVGElement>(null);
  useEffect(() => {
    if (reducedMotion()) return;
    svg.current?.querySelectorAll("path").forEach((path, i) => {
      path.animate?.([{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }], { duration: 320, delay: i * 160, easing: "cubic-bezier(0.6, 0, 0.3, 1)", fill: "backwards" });
    });
  }, []);
  const paths = mark === "pick" ? [loopPath(seed)] : ["M14 16 Q 48 46 86 84", "M84 14 Q 54 50 16 86"];
  return (
    <svg ref={svg} aria-hidden viewBox="0 0 100 100" preserveAspectRatio="none" className={cn("pointer-events-none absolute -inset-1.5 z-10 h-[calc(100%+12px)] w-[calc(100%+12px)] overflow-visible", mark === "pick" ? "text-gold" : "text-destructive")}>
      {paths.map((d) => <path key={d} d={d} pathLength={1} strokeDasharray="1" fill="none" stroke="currentColor" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />)}
    </svg>
  );
}

type Lens = { frame: ContactFrame; left: number; top: number; size: string; position: string };

/**
 * The resort's cleared photos as film strips, to pick from: click (or Enter) circles a photo, again
 * strikes it, a third time clears it; P, X and Backspace do the same from the keyboard. A loupe follows
 * the mouse, and sits over the focused photo from the keyboard. Download hands the picked frames to
 * `onDownload`; the caller fetches them. Images load only from the frames' own URLs. No card of its own.
 */
export function ContactSheet({ frames, perStrip = 4, firstFrame = 1, defaultMarks = {}, onDownload, copy = CONTACT_SHEET_COPY, className }: {
  frames: ContactFrame[];
  perStrip?: number;
  /** Printed on the film edge for the first frame. */
  firstFrame?: number;
  /** Marks by frame id. */
  defaultMarks?: Record<string, ContactMark>;
  onDownload: (picked: ContactFrame[]) => void;
  copy?: ContactSheetCopy;
  className?: string;
}) {
  const [marks, setMarks] = useState<Record<string, ContactMark>>(defaultMarks);
  const [loupe, setLoupe] = useState(true);
  const [lens, setLens] = useState<Lens | null>(null);
  const [downloaded, setDownloaded] = useState(false);
  const sheet = useRef<HTMLDivElement>(null);

  const picked = frames.filter((frame) => marks[frame.id] === "pick");
  const struck = frames.filter((frame) => marks[frame.id] === "strike").length;
  const strips: ContactFrame[][] = [];
  for (let i = 0; i < frames.length; i += perStrip) strips.push(frames.slice(i, i + perStrip));

  const mark = (id: string, next: ContactMark | undefined) => {
    setDownloaded(false);
    setMarks((current) => {
      const copy = { ...current };
      if (next) copy[id] = next;
      else Reflect.deleteProperty(copy, id);
      return copy;
    });
  };
  /** Shows the loupe over `target` at (px, py) inside it. */
  const look = (frame: ContactFrame, target: HTMLElement, px: number, py: number) => {
    const box = sheet.current?.getBoundingClientRect();
    if (!loupe || !box) { setLens(null); return; }
    const rect = target.getBoundingClientRect();
    const zoom = frame.zoom ?? 1;
    const w = rect.width * zoom;
    const h = rect.height * zoom;
    const ix = px - (rect.width - w) * (frame.x ?? 0.5);
    const iy = py - (rect.height - h) * (frame.y ?? 0.5);
    setLens({
      frame,
      left: rect.left - box.left + px,
      top: rect.top - box.top + py,
      size: `${w * ZOOM}px ${h * ZOOM}px`,
      position: `${LOUPE / 2 - ix * ZOOM}px ${LOUPE / 2 - iy * ZOOM}px`,
    });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, frame: ContactFrame) => {
    const current = marks[frame.id];
    const keys: Record<string, ContactMark | undefined> = { p: current === "pick" ? undefined : "pick", x: current === "strike" ? undefined : "strike", Backspace: undefined, Delete: undefined };
    const k = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    if (!(k in keys) || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    mark(frame.id, keys[k]);
  };

  return (
    <div ref={sheet} data-slot="contact-sheet" className={cn("relative w-full", className)}>
      <div className="flex items-start justify-between gap-3">
        <p className="min-w-0 text-xs text-muted-foreground">{copy.hint}</p>
        <Button type="button" size="sm" variant={loupe ? "secondary" : "ghost"} aria-pressed={loupe} onClick={() => { setLoupe((on) => !on); setLens(null); }}>
          <ZoomIn aria-hidden className="size-4" />
          {copy.loupe}
        </Button>
      </div>

      <div className="mt-3 grid gap-3">
        {strips.map((strip, s) => (
          <div key={strip[0]?.id ?? s} role="group" aria-label={copy.strip(s + 1)} className="rounded-[3px] bg-navy py-1">
            <Sprockets />
            <div className="mt-1 grid grid-cols-[repeat(var(--per-strip),minmax(0,1fr))] gap-1 px-1" style={{ "--per-strip": perStrip } as CSSProperties}>
              {strip.map((frame, k) => {
                const number = firstFrame + s * perStrip + k;
                const current = marks[frame.id];
                return (
                  <div key={frame.id} className="relative">
                    <button
                      type="button"
                      aria-label={copy.frame(number, frame.alt, current)}
                      onClick={() => { setLens(null); mark(frame.id, nextMark(current)); }}
                      onKeyDown={(event) => onKeyDown(event, frame)}
                      onPointerMove={(event) => {
                        if (event.pointerType !== "mouse") return;
                        const rect = event.currentTarget.getBoundingClientRect();
                        look(frame, event.currentTarget, event.clientX - rect.left, event.clientY - rect.top);
                      }}
                      onPointerLeave={() => setLens(null)}
                      onFocus={(event) => {
                        if (!keyboardFocus(event.currentTarget)) return;
                        const rect = event.currentTarget.getBoundingClientRect();
                        look(frame, event.currentTarget, rect.width / 2, rect.height / 2);
                      }}
                      onBlur={() => setLens(null)}
                      className={cn("relative block aspect-[3/2] w-full overflow-hidden bg-navy-light outline-none focus-visible:ring-2 focus-visible:ring-gold focus-visible:ring-offset-2 focus-visible:ring-offset-navy", loupe && "pointer-fine:cursor-none")}
                    >
                      <span className={cn("absolute inset-0 bg-no-repeat transition-opacity duration-200", current === "strike" && "opacity-35")} style={imageStyle(frame)} />
                    </button>
                    {current ? <MarkStroke key={current} mark={current} seed={number} /> : null}
                  </div>
                );
              })}
            </div>
            <div aria-hidden className="mt-0.5 grid grid-cols-[repeat(var(--per-strip),minmax(0,1fr))] px-1 font-mono text-[8px] leading-3 text-gold-light/70 sm:text-[9px]" style={{ "--per-strip": perStrip } as CSSProperties}>
              {strip.map((frame, k) => {
                const number = firstFrame + s * perStrip + k;
                return <span key={frame.id} className="flex justify-between px-1"><span>{number}</span><span>▸{number}A</span></span>;
              })}
            </div>
            <Sprockets />
          </div>
        ))}
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <p aria-live="polite" className="text-xs tabular-nums text-muted-foreground">{copy.tally(picked.length, struck)}</p>
        <div className="flex items-center gap-1.5">
          <Button type="button" size="sm" variant="ghost" disabled={Object.keys(marks).length === 0} onClick={() => { setMarks({}); setDownloaded(false); }}>
            {copy.clear}
          </Button>
          <Button type="button" size="sm" variant={downloaded ? "outline" : "default"} className="tabular-nums" disabled={picked.length === 0} onClick={() => { onDownload(picked); setDownloaded(true); }}>
            {downloaded ? <Check aria-hidden className="size-4" /> : <Download aria-hidden className="size-4" />}
            {downloaded ? copy.done : copy.action(picked.length)}
          </Button>
        </div>
      </div>

      {lens ? (
        <div
          aria-hidden
          className="pointer-events-none absolute z-20 rounded-full bg-navy bg-no-repeat shadow-[0_8px_24px_rgb(0_0_0/0.35),0_0_0_1px_rgb(255_255_255/0.5),0_0_0_4px_var(--navy)]"
          style={{ width: LOUPE, height: LOUPE, left: lens.left - LOUPE / 2, top: lens.top - LOUPE / 2, backgroundImage: `url(${JSON.stringify(lens.frame.src)})`, backgroundSize: lens.size, backgroundPosition: lens.position }}
        />
      ) : null}
    </div>
  );
}

/** Sprocket holes along the film edge, showing the page through. */
function Sprockets() {
  return <div aria-hidden className="mx-1 h-[5px] bg-[repeating-linear-gradient(to_right,var(--background)_0_7px,transparent_7px_14px)]" />;
}
