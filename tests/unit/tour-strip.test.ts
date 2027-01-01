// @vitest-environment happy-dom
import type { Id } from "convex/_generated/dataModel";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildTourStrip, listOnlyText, TourStrip } from "@/components/admin/TourStrip";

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
  it("marks the start, and follows doors from it to find the rooms only the list leads to", () => {
    const rooms = [
      mkRoom(1, "entry", "Entry", ["deck"]),
      mkRoom(2, "deck", "Deck", ["entry", "bedroom"]),
      mkRoom(3, "bedroom", "Bedroom", []),
      mkRoom(4, "attic", "Attic", ["bedroom"]),
    ];
    const strip = buildTourStrip(rooms);
    expect(strip[0]).toMatchObject({ isStart: true, reachable: true, toNext: true, fromNext: true, leadsTo: ["Deck"] });
    expect(strip[1]).toMatchObject({ toNext: true, leadsTo: ["Entry", "Bedroom"] });
    expect(strip.map((node) => node.reachable)).toEqual([true, true, true, false]);
  });

  it("ignores hotspots pointing to deleted/missing room slugs", () => {
    const rooms = [
      mkRoom(1, "entry", "Entry", ["missing-room"]),
      mkRoom(2, "pool", "Pool", []),
    ];
    const strip = buildTourStrip(rooms);
    expect(strip[0]).toMatchObject({ toNext: false, otherDoors: [], leadsTo: [] });
    expect(strip[1].reachable).toBe(false);
  });

  it("says guests still find such rooms in the list, which the tour always shows", () => {
    expect(listOnlyText([])).toBeNull();
    expect(listOnlyText(["Roof"])).toBe("No doors lead from the start to Roof. Guests find it only in the list of rooms.");
    expect(listOnlyText(["Roof", "Attic"])).toBe("No doors lead from the start to 2 rooms: Roof, Attic. Guests find them only in the list of rooms.");
  });
});

describe("TourStrip", () => {
  it("names each room with where its doors lead, marks the one only the list leads to, and opens a room", async () => {
    const rooms = [
      mkRoom(1, "entry", "Entry", ["pool"]),
      mkRoom(2, "pool", "Pool", []),
      mkRoom(3, "roof", "Roof", []),
    ];
    const onSelect = vi.fn();
    await act(async () => root.render(createElement(TourStrip, { rooms, onSelect })));

    expect(host.textContent).toContain("Start");
    expect(host.textContent).toContain("No doors lead from the start to Roof.");
    expect(host.textContent).not.toMatch(/reach/i);
    const spoken = [...host.querySelectorAll("button .wrap-anywhere")].map((el) => el.textContent);
    expect(spoken).toEqual([
      "1. Entry. The tour starts here. Doors to Pool.",
      "2. Pool. No doors.",
      "3. Roof. No doors. Only in the list of rooms.",
    ]);
    const roofBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Roof"))!;
    expect(roofBtn.textContent).toContain("Only in the list");
    await act(async () => roofBtn.click());
    expect(onSelect).toHaveBeenCalledWith("room-3");
  });
});
