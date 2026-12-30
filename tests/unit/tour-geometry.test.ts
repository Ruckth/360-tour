import { Mesh, MeshBasicMaterial, BackSide, Raycaster, SphereGeometry, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import { RoomSphere } from "@/components/tour/RoomSphere";
import { arrowInScene, hotspotPositionToAngles, HOTSPOT_RADIUS, SPHERE_RADIUS, SPHERE_SEGMENTS, toHotspotPosition } from "@/lib/tour-geometry";

function sphereWith(rotation: [number, number, number], scale: readonly [number, number, number]) {
  const mesh = new Mesh(new SphereGeometry(SPHERE_RADIUS, ...SPHERE_SEGMENTS), new MeshBasicMaterial({ side: BackSide }));
  mesh.rotation.set(...rotation);
  mesh.scale.set(...scale);
  mesh.updateMatrixWorld();
  return mesh;
}

/** The panorama sphere with the turn and scale `RoomSphere` really gives its mesh. */
function roomSphere() {
  const { rotation = [0, 0, 0], scale = [1, 1, 1] } = RoomSphere({ texture: null as never }).props;
  return sphereWith(rotation, scale);
}

/** The sphere every arrow up to now was saved on: turned by π, and seen mirrored. */
const sphereAsSaved = () => sphereWith([0, Math.PI, 0], [1, 1, 1]);

/** Where a click in the direction of `[x, y, z]` from the viewer hits the sphere. */
function hitToward(sphere: Mesh, [x, y, z]: number[]) {
  const hit = new Raycaster(new Vector3(0, 0, 0), new Vector3(x, y, z).normalize()).intersectObject(sphere)[0];
  if (!hit?.uv) throw new Error("missed the sphere");
  return hit;
}

const expectClose = (actual: number[], expected: number[], precision = 0.2) =>
  actual.forEach((value, axis) => expect(Math.abs(value - expected[axis])).toBeLessThanOrEqual(precision));

describe("toHotspotPosition", () => {
  it("keeps the point and places the hotspot at HOTSPOT_RADIUS", () => {
    expect(toHotspotPosition([0, 0, -SPHERE_RADIUS])).toEqual([0, 0, -HOTSPOT_RADIUS]);
    const position = toHotspotPosition([300, -30, -200]);
    expect(Math.hypot(...position)).toBeCloseTo(HOTSPOT_RADIUS, 0);
    expectClose(arrowInScene(position), [298.5, -29.9, -199]);
  });

  it("rounds to 0.1 and falls back to straight ahead for a zero vector", () => {
    for (const value of toHotspotPosition([123.456, 78.9, -321])) expect(Math.round(value * 10) / 10).toBe(value);
    expect(toHotspotPosition([0, 0, 0])).toEqual([0, 0, -HOTSPOT_RADIUS]);
  });
});

describe("hotspot positions on the panorama sphere", () => {
  const sphere = roomSphere();
  const saved = [[300, -30, -200], [-300, 0, 200], [250, -30, 300], [-250, 0, -300], [10, 340, 5], [20, -355, 5]]
    .map((point) => point.map((value) => (value * HOTSPOT_RADIUS) / Math.hypot(...point)));

  it("shows the photo as taken: what is further right in the view is further right in the photo", () => {
    // Texture u runs 0→1 across the equirectangular image; the viewer starts facing -z, with +x on the right.
    const ahead = hitToward(sphere, [0, 0, -1]).uv!;
    expect(ahead.x).toBeCloseTo(0.25, 2);
    expect(ahead.y).toBeCloseTo(0.5, 2);
    expect(hitToward(sphere, [0.2, 0, -1]).uv!.x).toBeGreaterThan(ahead.x);
    expect(hitToward(sphere, [-0.2, 0, -1]).uv!.x).toBeLessThan(ahead.x);
  });

  it("keeps every saved arrow on the same point of the photo, without changing what is saved", () => {
    const before = sphereAsSaved();
    for (const stored of saved) {
      const then = hitToward(before, stored).uv!;
      const now = hitToward(sphere, arrowInScene(stored)).uv!;
      expect(now.x).toBeCloseTo(then.x, 3);
      expect(now.y).toBeCloseTo(then.y, 3);
    }
  });

  it("saves a newly placed arrow so that it means the same as an old one", () => {
    for (const stored of saved.map((point) => point.map((value) => Math.round(value * 10) / 10))) {
      const hit = hitToward(sphere, arrowInScene(stored));
      expect(hit.point.length()).toBeLessThanOrEqual(SPHERE_RADIUS + 0.01);
      expect(hit.point.length()).toBeGreaterThan(SPHERE_RADIUS * 0.99);
      expectClose(toHotspotPosition(hit.point.toArray()), stored);
    }
  });

  it("counts headings as the viewer sees them", () => {
    expect(hotspotPositionToAngles(toHotspotPosition([1, 0, 0])).heading).toBe(90);
    expect(arrowInScene(toHotspotPosition([1, 0, 0]))).toEqual([HOTSPOT_RADIUS, 0, 0]);
    expect(arrowInScene(toHotspotPosition([0, 0, -1]))).toEqual([0, 0, -HOTSPOT_RADIUS]);
  });
});
