/** Degrees the view turns for a drag as long as the view is high: the older viewer's speed, in every direction. */
const TURN_PER_HEIGHT = 162;
/** Part of what is left to turn that each picture takes, at 60 a second: a soft stop, as in the older viewer. */
const EASE = 0.12;
const FRAME_MS = 1000 / 60;
/** Less than this many degrees left is done at once. */
const REST = 0.01;

/**
 * Looking around by dragging with a finger or the mouse, starting on the part of `surface` that matches `on`.
 * Pannellum's own dragging follows the finger, so a full turn took almost twice the swipes.
 */
export function lookAround(surface: HTMLElement, on: string, turn: (yaw: number, pitch: number) => void) {
  let pointer: number | null = null;
  let x = 0, y = 0, yaw = 0, pitch = 0, last = 0, frame = 0;

  function step(now: number) {
    // Frames that come late take more, so a slow phone turns just as fast.
    const rest = Math.hypot(yaw, pitch) < REST;
    const share = rest ? 1 : 1 - (1 - EASE) ** Math.max(0, (now - last) / FRAME_MS);
    last = now;
    turn(yaw * share, pitch * share);
    yaw *= 1 - share;
    pitch *= 1 - share;
    frame = rest ? 0 : requestAnimationFrame(step);
  }
  function down(event: PointerEvent) {
    if (pointer !== null || !event.isPrimary || event.button !== 0 || !(event.target as Element).matches(on)) return;
    pointer = event.pointerId;
    ({ clientX: x, clientY: y } = event);
    surface.setPointerCapture(pointer);
  }
  function move(event: PointerEvent) {
    if (event.pointerId !== pointer) return;
    const degrees = TURN_PER_HEIGHT / Math.max(1, surface.clientHeight);
    yaw += (x - event.clientX) * degrees;
    pitch += (event.clientY - y) * degrees;
    ({ clientX: x, clientY: y } = event);
    if (frame) return;
    last = performance.now();
    frame = requestAnimationFrame(step);
  }
  function up(event: PointerEvent) {
    if (event.pointerId === pointer) pointer = null;
  }
  const listeners = { pointerdown: down, pointermove: move, pointerup: up, pointercancel: up, lostpointercapture: up };
  for (const [type, listener] of Object.entries(listeners)) surface.addEventListener(type, listener as EventListener);
  return () => {
    cancelAnimationFrame(frame);
    frame = yaw = pitch = 0;
    for (const [type, listener] of Object.entries(listeners)) surface.removeEventListener(type, listener as EventListener);
  };
}
