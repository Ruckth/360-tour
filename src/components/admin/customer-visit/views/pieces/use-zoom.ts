import { useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";

/** How far in, and how far the picture is moved, as a share of its box. Two pictures share one, so they move together. */
export type Zoom = { scale: number; x: number; y: number };
type Point = { x: number; y: number };

const NO_ZOOM: Zoom = { scale: 1, x: 0, y: 0 };
const MOST = 4;

/** Never past the edge of the picture. */
function bounded({ scale, x, y }: Zoom): Zoom {
  const size = Math.min(MOST, Math.max(1, scale)), room = (size - 1) / 2;
  const within = (value: number) => Math.min(room, Math.max(-room, value));
  return { scale: size, x: within(x), y: within(y) };
}

/** `scale`, keeping what is under `from` (a share of the box from its middle) under `to`. */
function zoomedAt(zoom: Zoom, scale: number, from: Point, to: Point = from): Zoom {
  const size = Math.min(MOST, Math.max(1, scale));
  return bounded({ scale: size, x: to.x - ((from.x - zoom.x) / zoom.scale) * size, y: to.y - ((from.y - zoom.y) / zoom.scale) * size });
}

const inside = (event: PointerEvent<HTMLElement>): Point => {
  const box = event.currentTarget.getBoundingClientRect();
  return { x: (event.clientX - box.left) / box.width - 0.5, y: (event.clientY - box.top) / box.height - 0.5 };
};
const middle = ([a, b]: Point[]) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const spread = ([a, b]: Point[]) => Math.hypot(a.x - b.x, a.y - b.y);

/**
 * Pinch, double tap and drag on a picture, and the same from buttons and arrow keys. `tapZooms` and
 * `dragMoves` are off where a tap or a drag already means something else.
 */
export function useZoom() {
  const [zoom, setZoom] = useState<Zoom>(NO_ZOOM);
  const down = useRef(new Map<number, Point>());
  const moved = useRef(false);
  const tapped = useRef<{ at: number; point: Point } | null>(null);
  const gestures = ({ tapZooms, dragMoves }: { tapZooms: boolean; dragMoves: boolean }) => {
    const end = (event: PointerEvent<HTMLElement>) => {
      if (!down.current.delete(event.pointerId) || down.current.size || moved.current || !tapZooms || event.type === "pointercancel") return;
      const point = inside(event), last = tapped.current;
      if (last && event.timeStamp - last.at < 320 && Math.hypot(point.x - last.point.x, point.y - last.point.y) < 0.12) {
        tapped.current = null;
        setZoom((now) => now.scale > 1 ? NO_ZOOM : zoomedAt(now, 2.5, point));
      } else tapped.current = { at: event.timeStamp, point };
    };
    return {
      onPointerDownCapture(event: PointerEvent<HTMLElement>) {
        if (!down.current.size) moved.current = false;
        down.current.set(event.pointerId, inside(event));
      },
      onPointerMoveCapture(event: PointerEvent<HTMLElement>) {
        const before = down.current.get(event.pointerId);
        if (!before) return;
        const now = inside(event);
        const was = [...down.current.values()];
        down.current.set(event.pointerId, now);
        const is = [...down.current.values()];
        if (is.length === 2) {
          moved.current = true;
          setZoom((old) => zoomedAt(old, old.scale * (spread(is) / (spread(was) || 1)), middle(was), middle(is)));
        } else if (dragMoves && zoom.scale > 1) {
          if (Math.hypot(now.x - before.x, now.y - before.y) > 0.005) moved.current = true;
          setZoom((old) => bounded({ ...old, x: old.x + now.x - before.x, y: old.y + now.y - before.y }));
        }
      },
      onPointerUpCapture: end,
      onPointerCancelCapture: end,
      onPointerLeave: (event: PointerEvent<HTMLElement>) => { down.current.delete(event.pointerId); },
      // A drag that moved the picture is not also a tap on it.
      onClickCapture(event: MouseEvent) {
        if (!moved.current) return;
        moved.current = false;
        event.preventDefault();
        event.stopPropagation();
      },
      // The page still scrolls with one finger until the picture is zoomed in.
      style: { touchAction: zoom.scale > 1 ? "none" : "pan-y" } as const,
    };
  };
  const step = (by: number) => setZoom((now) => zoomedAt(now, now.scale + by, { x: 0, y: 0 }));
  const arrows = (event: KeyboardEvent) => {
    const by = { ArrowLeft: [0.1, 0], ArrowRight: [-0.1, 0], ArrowUp: [0, 0.1], ArrowDown: [0, -0.1] }[event.key];
    if (!by || zoom.scale === 1) return;
    event.preventDefault();
    setZoom((now) => bounded({ ...now, x: now.x + by[0], y: now.y + by[1] }));
  };
  return {
    zoom, gestures, step, arrows, reset: () => setZoom(NO_ZOOM),
    transform: { transform: `translate(${zoom.x * 100}%, ${zoom.y * 100}%) scale(${zoom.scale})` },
  };
}
export type Zooming = ReturnType<typeof useZoom>;
