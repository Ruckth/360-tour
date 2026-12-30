// Shared geometry of the 360° tour, used by the public tour and the admin hotspot editor.

export type HotspotPosition = [number, number, number];

/** The panorama sphere (`RoomSphere`): radius, width/height segments, its turn around Y and its scale. */
export const SPHERE_RADIUS = 500;
export const SPHERE_SEGMENTS = [60, 40] as const;
export const SPHERE_ROTATION_Y = Math.PI;
/** The photo is seen from inside the sphere, so x is flipped to show it as it was taken. */
export const SPHERE_SCALE = [-1, 1, 1] as const;

/**
 * Where a saved arrow sits in the scene. Arrows are saved as they were before the sphere was flipped
 * (all bundled and stored ones), so saved and scene positions differ by the sign of x, both ways.
 */
export function arrowInScene([x, y, z]: readonly number[]): HotspotPosition {
  return [-x || 0, y, z];
}

/** Distance from the viewer where new hotspots go: inside the sphere, like the seeded ones (~360). */
export const HOTSPOT_RADIUS = 360;

/** Elevation clamp (degrees) so keyboard positioning never reaches the degenerate ±90° poles. */
const MAX_HOTSPOT_ELEVATION_DEG = 85;

/**
 * A scene point on (or towards) the panorama, such as a raycast hit → the stored hotspot position:
 * same place, at `HOTSPOT_RADIUS`, rounded to 0.1.
 */
export function toHotspotPosition(point: readonly number[]): HotspotPosition {
  const [x, y, z] = arrowInScene(point);
  const length = Math.hypot(x, y, z);
  if (!length) return [0, 0, -HOTSPOT_RADIUS];
  const scale = HOTSPOT_RADIUS / length;
  return [round(x * scale), round(y * scale), round(z * scale)];
}

/** Normalizes compass heading degrees into [0, 360). */
function normalizeHeading(degrees: number): number {
  if (!Number.isFinite(degrees)) return 0;
  const wrapped = ((degrees % 360) + 360) % 360;
  const rounded = round(wrapped);
  return rounded >= 360 ? 0 : rounded;
}

/** Clamps elevation degrees into [-85, 85]. */
function clampElevation(degrees: number): number {
  if (!Number.isFinite(degrees)) return 0;
  return round(Math.max(-MAX_HOTSPOT_ELEVATION_DEG, Math.min(MAX_HOTSPOT_ELEVATION_DEG, degrees)));
}

/** Converts a stored hotspot position to the viewer's heading [0, 360, to the right) and elevation [-85, 85]. */
export function hotspotPositionToAngles(position: readonly number[]): { heading: number; elevation: number } {
  const [x, y, z] = arrowInScene(position);
  const length = Math.hypot(x, y, z);
  if (!length) return { heading: 0, elevation: 0 };
  const elevationRad = Math.asin(Math.max(-1, Math.min(1, y / length)));
  const headingRad = Math.atan2(x, -z);
  return {
    heading: normalizeHeading((headingRad * 180) / Math.PI),
    elevation: clampElevation((elevationRad * 180) / Math.PI),
  };
}

/** Converts the viewer's heading and elevation degrees to a stored hotspot position at `HOTSPOT_RADIUS`. */
export function anglesToHotspotPosition(headingDeg: number, elevationDeg: number): HotspotPosition {
  const heading = (normalizeHeading(headingDeg) * Math.PI) / 180;
  const elevation = (clampElevation(elevationDeg) * Math.PI) / 180;
  const cosEl = Math.cos(elevation);
  return toHotspotPosition([
    cosEl * Math.sin(heading),
    Math.sin(elevation),
    -cosEl * Math.cos(heading),
  ]);
}

/** Nudges an existing hotspot position by heading and elevation degree deltas, preserving radius and bounds. */
export function nudgeHotspotPosition(
  position: readonly number[],
  deltaHeadingDeg: number,
  deltaElevationDeg: number,
): HotspotPosition {
  const { heading, elevation } = hotspotPositionToAngles(position);
  return anglesToHotspotPosition(heading + deltaHeadingDeg, elevation + deltaElevationDeg);
}

const round = (value: number) => Math.round(value * 10) / 10 || 0;
