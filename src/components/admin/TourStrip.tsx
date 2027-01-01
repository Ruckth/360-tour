import type { Doc, Id } from "convex/_generated/dataModel";
import { ArrowLeft, ArrowLeftRight, ArrowRight, Flag } from "lucide-react";
import { Thumb } from "./property-form";
import { cn } from "@/lib/utils";

type Room = Doc<"tourScenes">;

export type TourStripDoor = {
  targetSlug: string;
  targetName: string;
  targetIndex: number;
  label: string;
};

export type TourStripNode = {
  room: Room;
  index: number;
  isStart: boolean;
  reachable: boolean;
  toNext: boolean;
  fromNext: boolean;
  otherDoors: TourStripDoor[];
};

export type TourStripData = {
  nodes: TourStripNode[];
  unreachableSlugs: string[];
};

/** Computes tour order, hotspot doors, and BFS reachability starting from the first room. */
export function buildTourStrip(rooms: readonly Room[]): TourStripData {
  const bySlug = new Map<string, { room: Room; index: number }>();
  rooms.forEach((room, index) => bySlug.set(room.slug, { room, index }));

  const reachable = new Set<string>();
  if (rooms.length > 0) {
    const queue: string[] = [rooms[0].slug];
    reachable.add(rooms[0].slug);
    while (queue.length > 0) {
      const slug = queue.shift()!;
      const entry = bySlug.get(slug);
      if (!entry) continue;
      for (const hotspot of entry.room.hotspots) {
        if (bySlug.has(hotspot.targetRoomSlug) && !reachable.has(hotspot.targetRoomSlug)) {
          reachable.add(hotspot.targetRoomSlug);
          queue.push(hotspot.targetRoomSlug);
        }
      }
    }
  }

  const nodes: TourStripNode[] = rooms.map((room, index) => {
    const nextRoom = rooms[index + 1];
    const toNext = Boolean(nextRoom && room.hotspots.some((h) => h.targetRoomSlug === nextRoom.slug));
    const fromNext = Boolean(nextRoom && nextRoom.hotspots.some((h) => h.targetRoomSlug === room.slug));
    const seen = new Set<string>();
    const otherDoors: TourStripDoor[] = [];
    for (const hotspot of room.hotspots) {
      const target = bySlug.get(hotspot.targetRoomSlug);
      if (!target || target.room.slug === room.slug) continue;
      if (nextRoom && target.room.slug === nextRoom.slug) continue;
      if (rooms[index - 1] && target.room.slug === rooms[index - 1].slug) continue;
      if (seen.has(target.room.slug)) continue;
      seen.add(target.room.slug);
      otherDoors.push({
        targetSlug: target.room.slug,
        targetName: target.room.name,
        targetIndex: target.index,
        label: hotspot.label || target.room.name,
      });
    }
    return {
      room,
      index,
      isStart: index === 0,
      reachable: reachable.has(room.slug),
      toNext,
      fromNext,
      otherDoors,
    };
  });

  const unreachableSlugs = nodes.filter((node) => !node.reachable).map((node) => node.room.slug);
  return { nodes, unreachableSlugs };
}

/**
 * Horizontal strip showing the 360° tour order, Start flag, hotspot doors between rooms,
 * and an explicit outline + label on any room guests can't reach from Start.
 */
export function TourStrip({ rooms, onSelect }: { rooms: readonly Room[]; onSelect?: (roomId: Id<"tourScenes">) => void }) {
  if (rooms.length === 0) return null;
  const { nodes, unreachableSlugs } = buildTourStrip(rooms);
  const unreachableNames = nodes.filter((n) => !n.reachable).map((n) => n.room.name);
  const srSummary = `Tour strip: ${rooms.length} ${rooms.length === 1 ? "room" : "rooms"}, starting at ${rooms[0].name}.${unreachableNames.length ? ` Unreachable from Start: ${unreachableNames.join(", ")}.` : " Every room is reachable from Start."}`;

  return (
    <div className="grid min-w-0 gap-2 pb-2" data-testid="tour-strip">
      {unreachableSlugs.length > 0 ? (
        <p role="status" className="text-xs font-medium text-destructive">
          {unreachableSlugs.length === 1
            ? `1 room can’t be reached from Start: ${unreachableNames[0]}.`
            : `${unreachableSlugs.length} rooms can’t be reached from Start: ${unreachableNames.join(", ")}.`}
        </p>
      ) : null}
      <p className="sr-only">{srSummary}</p>
      <ol
        aria-label="Tour order and doors"
        className="flex min-w-0 items-start gap-1 overflow-x-auto pb-1"
      >
        {nodes.map((node, i) => (
          <li key={node.room._id} className="flex shrink-0 items-start gap-1">
            <div className="grid w-24 gap-1">
              <button
                type="button"
                onClick={() => onSelect?.(node.room._id)}
                className={cn(
                  "group relative grid w-full gap-1 rounded-md p-1 text-start transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  !node.reachable && "border-2 border-destructive",
                )}
              >
                <div className="relative">
                  <Thumb src={node.room.imagePath} className="aspect-[2/1] w-full rounded-[4px]" />
                  {node.isStart ? (
                    <span className="absolute start-1 top-1 inline-flex items-center gap-0.5 rounded-full bg-foreground px-1.5 py-0.5 text-[10px] font-semibold leading-none text-background">
                      <Flag aria-hidden className="size-2.5" />
                      Start
                    </span>
                  ) : null}
                </div>
                <span className="line-clamp-2 text-[11px] font-medium leading-tight text-foreground wrap-anywhere">
                  {node.index + 1}. {node.room.name}
                </span>
                {!node.reachable ? (
                  <span className="text-[10px] font-semibold leading-tight text-destructive">
                    Unreachable
                  </span>
                ) : null}
              </button>
              {node.otherDoors.length > 0 ? (
                <div className="grid gap-0.5 px-1 text-[10px] leading-tight text-muted-foreground">
                  {node.otherDoors.slice(0, 2).map((door) => (
                    <span key={door.targetSlug} className="truncate" title={`Door to ${door.targetName}`}>
                      {door.targetIndex > node.index ? "→" : "←"} {door.targetName}
                    </span>
                  ))}
                  {node.otherDoors.length > 2 ? (
                    <span>+{node.otherDoors.length - 2} more</span>
                  ) : null}
                </div>
              ) : null}
            </div>
            {i < nodes.length - 1 ? (
              <span
                aria-hidden
                className="flex h-12 w-5 shrink-0 items-center justify-center text-muted-foreground"
                title={
                  node.toNext && node.fromNext
                    ? `Doors both ways between ${node.room.name} and ${nodes[i + 1].room.name}`
                    : node.toNext
                      ? `Door from ${node.room.name} to ${nodes[i + 1].room.name}`
                      : node.fromNext
                        ? `Door from ${nodes[i + 1].room.name} to ${node.room.name}`
                        : "No direct door"
                }
              >
                {node.toNext && node.fromNext ? (
                  <ArrowLeftRight className="size-3.5 text-foreground" />
                ) : node.toNext ? (
                  <ArrowRight className="size-3.5 text-foreground" />
                ) : node.fromNext ? (
                  <ArrowLeft className="size-3.5 text-foreground" />
                ) : (
                  <span className="block h-px w-3 border-t border-dashed border-muted-foreground/50" />
                )}
              </span>
            ) : null}
          </li>
        ))}
      </ol>
    </div>
  );
}
