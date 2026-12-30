// Pure geometry and error rules for the Pannellum guest renderer. Hotspot positions are stored as in
// tour-geometry; Pannellum addresses the same image point by yaw/pitch.

import { SPHERE_ROTATION_Y } from "@/lib/tour-geometry";

const DEG = 180 / Math.PI;

/** Wraps an angle in degrees to (-180, 180]. */
function wrapDegrees(value: number) {
  const wrapped = ((value + 180) % 360 + 360) % 360 - 180;
  return wrapped === -180 ? 180 : wrapped;
}

/**
 * The yaw/pitch of the equirectangular image point a stored hotspot position marks. Stored positions
 * are those of the sphere turned by `SPHERE_ROTATION_Y`, which maps image column u to azimuth
 * φ = 2πu (x = -cos φ, z = sin φ); `RoomSphere`'s flip in x comes after and is not part of them.
 */
export function pannellumView([x, y, z]: readonly number[]) {
  const length = Math.hypot(x, y, z);
  if (!length) return { yaw: 0, pitch: 0 };
  const cos = Math.cos(-SPHERE_ROTATION_Y);
  const sin = Math.sin(-SPHERE_ROTATION_Y);
  // Undo the sphere's turn, then read the azimuth of the unrotated geometry.
  const localX = x * cos + z * sin;
  const localZ = -x * sin + z * cos;
  const phi = Math.atan2(localZ, -localX);
  const yaw = wrapDegrees(phi * DEG - 180);
  const pitch = Math.asin(Math.max(-1, Math.min(1, y / length))) * DEG;
  return { yaw: Math.round(yaw * 100) / 100 || 0, pitch: Math.round(pitch * 100) / 100 || 0 };
}

/** The existing renderer opens looking down -Z; start Pannellum on the same image point. */
export const INITIAL_VIEW = pannellumView([0, 0, -1]);

/** Vertical field of view of the existing tour camera, in degrees. */
const TOUR_VERTICAL_FOV = 75;

/** Pannellum takes a horizontal field of view; keep the existing renderer's vertical one. */
export function tourHfov(width: number, height: number) {
  const aspect = width > 0 && height > 0 ? width / height : 1;
  const hfov = 2 * Math.atan(Math.tan(TOUR_VERTICAL_FOV / 2 / DEG) * aspect) * DEG;
  return Math.min(120, Math.max(30, Math.round(hfov * 10) / 10));
}
