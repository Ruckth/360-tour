// After Kokonut UI's Notification Stack, MIT (kokonutui.com): an in-page stack, CSS transitions only.
import { X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type StackItem = {
  id: string;
  title: string;
  body?: ReactNode;
  /** Already formatted: "now", "2 h", "12 Jan". */
  time?: string;
  icon?: ReactNode;
};

export type NotificationStackCopy = {
  showAll: (count: number) => string;
  showLess: string;
  /** Names each card's × button. */
  dismiss: (title: string) => string;
  /** Shown once every card is gone; leave empty to show nothing. */
  empty?: string;
};

export const NOTIFICATION_STACK_COPY: NotificationStackCopy = {
  showAll: (count) => `Show all ${count}`,
  showLess: "Show less",
  dismiss: (title) => `Dismiss ${title}`,
};

/** How far each card behind the front one peeks out, and how many show. */
const PEEK = 8;
const BEHIND = 2;
/** A swipe dismisses past this distance, or on a quick flick (px per ms) away from rest. */
const DISMISS_PX = 96;
const FLICK = 0.5;
/** Movement before a gesture is read as a sideways swipe or a scroll. */
const AXIS_LOCK = 6;
const EXIT_MS = 220;

const reducedMotion = () => typeof window !== "undefined" && (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false);

type Drag = { pointerId: number; x: number; y: number; dx: number; axis: "x" | "y" | null; last: { t: number; dx: number }; velocity: number };

/**
 * What changed since the guest or partner last looked ("Since your last visit"), as a stack in the page:
 * the newest card in front, the next two peeking under it. Show all fans them out. Each card has a ×
 * button, and a sideways swipe dismisses it too; a vertical drag still scrolls the page. Never a fake
 * phone notification: it sits in the page under its own section title, and `label` names the list.
 * Dismissals are kept here and reported through `onDismiss`; focus moves to the next card.
 */
export function NotificationStack({ items, label, onDismiss, copy = NOTIFICATION_STACK_COPY, className }: {
  items: StackItem[];
  label: string;
  onDismiss?: (id: string) => void;
  copy?: NotificationStackCopy;
  className?: string;
}) {
  const listId = useId();
  const [gone, setGone] = useState<ReadonlySet<string>>(() => new Set());
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(() => new Set());
  const [expanded, setExpanded] = useState(false);
  const list = useRef<HTMLOListElement>(null);
  const cards = useRef(new Map<string, HTMLDivElement>());
  const drag = useRef<Drag | null>(null);
  // A swipe ends in a click too; it must not also fan the stack out.
  const swiped = useRef(false);
  // Where focus goes once the next card has moved to the front (it is inert until then).
  const refocus = useRef<string | null>(null);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);
  useLayoutEffect(() => {
    if (refocus.current === null) return;
    const id = refocus.current;
    refocus.current = null;
    (cards.current.get(id)?.querySelector("button") ?? list.current)?.focus();
  });

  const shown = items.filter((item) => !gone.has(item.id));
  const laidOut = shown.filter((item) => !leaving.has(item.id));
  const open = expanded && laidOut.length > 1;

  function dismiss(id: string, direction: 1 | -1) {
    if (leaving.has(id) || gone.has(id)) return;
    const card = cards.current.get(id);
    // Focus stays in the stack: the next card's ×, else the list.
    if (card?.contains(document.activeElement)) {
      const at = laidOut.findIndex((item) => item.id === id);
      refocus.current = (laidOut[at + 1] ?? laidOut[at - 1])?.id ?? "";
    }
    if (card) {
      card.style.transition = `transform ${EXIT_MS}ms ease-in, opacity ${EXIT_MS}ms ease-in`;
      card.style.opacity = "0";
      if (!reducedMotion()) card.style.transform = `translateX(${direction * 110}%)`;
    }
    setLeaving((prev) => new Set(prev).add(id));
    // Report now: the exit timer is cleared if the stack unmounts mid-animation.
    onDismiss?.(id);
    timers.current.push(setTimeout(() => {
      setGone((prev) => new Set(prev).add(id));
      setLeaving((prev) => { const next = new Set(prev); next.delete(id); return next; });
    }, EXIT_MS));
  }

  const paint = (card: HTMLElement, dx: number, animate = false) => {
    card.style.transition = animate ? "transform 200ms ease-out, opacity 200ms ease-out" : "none";
    card.style.transform = dx ? `translateX(${dx}px)` : "";
    card.style.opacity = dx ? `${Math.max(1 - Math.abs(dx) / 240, 0.3)}` : "";
  };
  const onPointerDown = (event: PointerEvent<HTMLDivElement>, front: boolean) => {
    swiped.current = false;
    if (drag.current || !front || (event.pointerType === "mouse" && event.button !== 0)) return;
    if ((event.target as HTMLElement).closest("button")) return;
    drag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, dx: 0, axis: null, last: { t: event.timeStamp, dx: 0 }, velocity: 0 };
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    const dx = event.clientX - current.x;
    if (current.axis === null) {
      const dy = event.clientY - current.y;
      if (Math.abs(dx) < AXIS_LOCK && Math.abs(dy) < AXIS_LOCK) return;
      current.axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
      if (current.axis === "x") {
        try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* not an active pointer */ }
      }
    }
    if (current.axis !== "x") return;
    const dt = event.timeStamp - current.last.t;
    if (dt > 0) current.velocity = (dx - current.last.dx) / dt;
    current.last = { t: event.timeStamp, dx };
    current.dx = dx;
    paint(event.currentTarget, dx);
  };
  const onPointerEnd = (event: PointerEvent<HTMLDivElement>, id: string) => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    drag.current = null;
    if (current.axis !== "x") return;
    swiped.current = true;
    const { dx, velocity } = current;
    const flick = Math.abs(velocity) > FLICK && Math.sign(velocity) === Math.sign(dx);
    if (Math.abs(dx) >= DISMISS_PX || flick) dismiss(id, dx > 0 ? 1 : -1);
    else paint(event.currentTarget, 0, !reducedMotion());
  };

  const peeks = Math.min(Math.max(laidOut.length - 1, 0), BEHIND);
  return (
    <div data-slot="notification-stack" className={cn("grid gap-1.5", className)}>
      <ol
        ref={list}
        id={listId}
        aria-label={label}
        tabIndex={-1}
        className={cn("m-0 grid list-none p-0 outline-none", open && "gap-2")}
        style={open ? undefined : { paddingBottom: peeks * PEEK }}
      >
        {shown.map((item) => {
          const isLeaving = leaving.has(item.id);
          const depth = isLeaving ? 0 : laidOut.indexOf(item);
          const behind = !open && depth > 0;
          const style: CSSProperties = open
            ? {}
            : {
                gridArea: "1 / 1",
                zIndex: isLeaving ? shown.length + 1 : shown.length - depth,
                transform: depth ? `translateY(${depth * PEEK}px) scale(${1 - depth * 0.04})` : undefined,
                opacity: depth > BEHIND ? 0 : 1,
              };
          return (
            <li
              key={item.id}
              inert={behind}
              aria-hidden={behind || undefined}
              className="origin-bottom transition-[transform,opacity] duration-300 ease-out motion-reduce:transition-none"
              style={style}
            >
              <div
                ref={(node) => { if (node) cards.current.set(item.id, node); else cards.current.delete(item.id); }}
                className="h-full touch-pan-y"
                onPointerDown={(event) => onPointerDown(event, open || depth === 0)}
                onPointerMove={onPointerMove}
                onPointerUp={(event) => onPointerEnd(event, item.id)}
                onPointerCancel={(event) => onPointerEnd(event, item.id)}
                onClick={() => {
                  if (swiped.current) { swiped.current = false; return; }
                  if (!open && depth === 0 && laidOut.length > 1) setExpanded(true);
                }}
              >
                <article className="flex h-full select-none gap-3 rounded-lg border border-border bg-card p-3 shadow-sm">
                  <div className={cn("flex min-w-0 flex-1 gap-3 transition-opacity duration-200", behind && "opacity-0")}>
                    {item.icon ? <div className="shrink-0">{item.icon}</div> : null}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline gap-2">
                        <p className="min-w-0 flex-1 truncate text-sm font-medium">{item.title}</p>
                        {item.time ? <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{item.time}</span> : null}
                      </div>
                      {item.body ? <div className="line-clamp-2 text-sm text-muted-foreground">{item.body}</div> : null}
                    </div>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={copy.dismiss(item.title)}
                    className="-my-1 -mr-1 size-7 rounded-full text-muted-foreground hover:text-foreground"
                    onClick={(event) => { event.stopPropagation(); dismiss(item.id, 1); }}
                  >
                    <X aria-hidden className="size-3.5" />
                  </Button>
                </article>
              </div>
            </li>
          );
        })}
      </ol>
      {laidOut.length === 0 && copy.empty ? <p className="py-2 text-center text-sm text-muted-foreground">{copy.empty}</p> : null}
      {laidOut.length > 1 ? (
        <Button type="button" variant="ghost" size="sm" aria-expanded={open} aria-controls={listId} className="justify-self-end" onClick={() => setExpanded((value) => !value)}>
          {open ? copy.showLess : copy.showAll(laidOut.length)}
        </Button>
      ) : null}
    </div>
  );
}
