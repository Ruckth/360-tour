// @vitest-environment happy-dom
import type { Id } from "convex/_generated/dataModel";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildTourStrip, TourStrip } from "@/components/admin/TourStrip";

const mkRoom = (n: number, slug: string, name: string, targets: string[] = []) => ({
  _id: `room-${n}` as Id<"tourScenes">,
  _creationTime: n,
  propertyId: "prop-1" as Id<"properties">,
  slug,
  name,
  imagePath: "/test.webp",
  hotspots: targets.map((targetRoomSlug, i) => ({
    id: `h-${n}-${i}`,
    label: `To ${targetRoomSlug}`,
    targetRoomSlug,
    position: [0, 0, -10],
  })),
});

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("buildTourStrip", () => {
  it("marks Start, computes reachability via BFS from room 0, and detects unreachable rooms", () => {
    const rooms = [
      mkRoom(1, "entry", "Entry", ["deck"]),
      mkRoom(2, "deck", "Deck", ["entry", "bedroom"]),
      mkRoom(3, "bedroom", "Bedroom", []),
      mkRoom(4, "attic", "Attic", ["bedroom"]),
    ];
    const strip = buildTourStrip(rooms);
    expect(strip.nodes[0].isStart).toBe(true);
    expect(strip.nodes[0].reachable).toBe(true);
    expect(strip.nodes[0].toNext).toBe(true);
    expect(strip.nodes[0].fromNext).toBe(true);
    expect(strip.nodes[1].toNext).toBe(true);
    expect(strip.nodes[2].reachable).toBe(true);
    expect(strip.nodes[3].reachable).toBe(false);
    expect(strip.unreachableSlugs).toEqual(["attic"]);
  });

  it("ignores hotspots pointing to deleted/missing room slugs", () => {
    const rooms = [
      mkRoom(1, "entry", "Entry", ["missing-room"]),
      mkRoom(2, "pool", "Pool", []),
    ];
    const strip = buildTourStrip(rooms);
    expect(strip.nodes[0].toNext).toBe(false);
    expect(strip.nodes[0].otherDoors).toEqual([]);
    expect(strip.unreachableSlugs).toEqual(["pool"]);
  });
});

describe("TourStrip", () => {
  it("renders Start flag, arrows for connected rooms, destructive outline and words for unreachable rooms, and fires onSelect", async () => {
    const rooms = [
      mkRoom(1, "entry", "Entry", ["pool"]),
      mkRoom(2, "pool", "Pool", []),
      mkRoom(3, "roof", "Roof", []),
    ];
    const onSelect = vi.fn();
    await act(async () => root.render(createElement(TourStrip, { rooms, onSelect })));

    expect(host.textContent).toContain("Start");
    expect(host.textContent).toContain("Unreachable");
    expect(host.textContent).toContain("Roof");
    const roofBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Roof"))!;
    expect(roofBtn.className).toContain("border-destructive");
    await act(async () => roofBtn.click());
    expect(onSelect).toHaveBeenCalledWith("room-3");
  });
});
