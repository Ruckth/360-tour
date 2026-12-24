import { useCallback, useRef, useState } from "react";
import { serviceOptions } from "@/lib/service-options";
import { MAX_QTY, MERGES_QTY, catalogKey, type CatalogKeyLine } from "convex/shared/orderMath";
import type { Catalog, CatalogItem, OrderLine } from "./types";

/*
 * Checkout shows a tapped item or quantity at once, before the server has saved it. Only names and
 * quantities are shown early: every amount (row, total, tender) comes from the server's bill, because a
 * coupon, member price or changed catalog price can make a figure worked out here wrong.
 */

/** Stay add-ons are chosen in their own sheet, which waits for the answer and shows a refusal itself. */
type TappedItem = Exclude<CatalogItem, { kind: "stay_addon" }>;
/** One tap still being saved: a catalog item, or a step of a row's quantity. */
type Tap = { add: TappedItem } | { step: OrderLine["_id"]; by: 1 | -1 };
type WaitingTap = Tap & { id: number; saleId: number; saved?: boolean };
export type TrackTap = (tap: Tap, saving: Promise<boolean>) => void;

export type AddingRow = { id: number; kind: TappedItem["kind"]; name: string; detail?: string; imageUrl?: string; qty: number };
/** What the taps still being saved change on the bill as the server last sent it. */
export type WaitingBill = {
  /** Items with no row on the bill yet, in the order they were tapped. */
  rows: readonly AddingRow[];
  /** Quantity changes to rows already on the bill, by row. */
  steps: ReadonlyMap<string, number>;
  /** The same changes by catalog tile, for the tiles' badges. */
  tiles: ReadonlyMap<string, number>;
  /** How many items they add in all. */
  count: number;
};
export const NOTHING_WAITING: WaitingBill = { rows: [], steps: new Map(), tiles: new Map(), count: 0 };

/** The catalog tiles a row counts on: a service's own tile and the tile for its length. */
export function tileKeys(line: CatalogKeyLine) {
  return [...new Set([catalogKey(line, { includeDuration: false }), catalogKey(line)])].filter((key) => key !== null);
}

function tapped(item: TappedItem, catalog: Catalog | undefined): Omit<AddingRow, "id" | "qty"> & { line: CatalogKeyLine } {
  if (item.kind === "service") {
    const service = catalog?.services.find((each) => each._id === item.serviceId);
    const durationMin = item.durationMin ?? (service ? serviceOptions(service)[0].durationMin : undefined);
    return { kind: item.kind, name: service?.name ?? "Service", detail: durationMin ? `${durationMin} min` : undefined, imageUrl: service?.imageUrl,
      line: { kind: item.kind, serviceId: item.serviceId, durationMin } };
  }
  if (item.kind === "room") {
    const room = catalog?.rooms.find((each) => each._id === item.propertyId);
    return { kind: item.kind, name: room?.name ?? "Room", detail: "per night", imageUrl: room?.imageUrl, line: { kind: item.kind, propertyId: item.propertyId } };
  }
  return { kind: item.kind, name: item.name, line: { kind: item.kind, name: item.name } };
}

/**
 * The row the server will add this item to, by its own rule (convex/pos/private/lineCommands.ts,
 * stackableOrderLine). A wrong guess only shows the item in another place until the answer comes.
 */
function stacksOn(line: OrderLine, item: TappedItem) {
  return MERGES_QTY[item.kind] && !line.retailRange && !line.fee && !line.membershipPlanId && !line.priceOverride && !line.discount &&
    (item.kind === "room" ? line.kind === "room" && line.propertyId === item.propertyId
      : item.kind === "extra" && line.kind === "extra" && line.name === item.name && line.unitPrice === item.price);
}

export function waitingBill(lines: readonly OrderLine[], taps: readonly (Tap & { id: number })[], catalog: Catalog | undefined): WaitingBill {
  if (!taps.length) return NOTHING_WAITING;
  const rows: (AddingRow & { key: string | null })[] = [];
  const steps = new Map<string, number>();
  const tiles = new Map<string, number>();
  let count = 0;
  const change = (line: CatalogKeyLine, by: number) => {
    count += by;
    for (const key of tileKeys(line)) tiles.set(key, (tiles.get(key) ?? 0) + by);
  };
  const step = (line: OrderLine, by: number) => {
    steps.set(line._id, (steps.get(line._id) ?? 0) + by);
    change(line, by);
  };
  for (const tap of taps) {
    if ("step" in tap) {
      const line = lines.find((each) => each._id === tap.step);
      if (line) step(line, tap.by);
      continue;
    }
    const stack = lines.find((line) => stacksOn(line, tap.add) && line.qty + (steps.get(line._id) ?? 0) < MAX_QTY);
    if (stack) {
      step(stack, 1);
      continue;
    }
    const { line, ...row } = tapped(tap.add, catalog);
    const key = catalogKey(line);
    const same = MERGES_QTY[row.kind] ? rows.find((each) => each.key === key) : undefined;
    if (same) same.qty += 1;
    else rows.push({ ...row, id: tap.id, key, qty: 1 });
    change(line, 1);
  }
  return { rows, steps, tiles, count };
}

/**
 * The taps still being saved on the sale on screen. A refused tap goes as soon as it is refused. A saved
 * one goes once the bill that holds it is on screen (`billLoaded`): at once on an open order, because
 * Convex settles a save only after its queries have changed, but after the first item the new order's
 * bill still has to load.
 */
export function useWaitingTaps(saleId: number, billLoaded: boolean) {
  const [taps, setTaps] = useState<readonly WaitingTap[]>([]);
  const nextId = useRef(0);
  const done = (tap: WaitingTap) => tap.saleId !== saleId || Boolean(tap.saved && billLoaded);
  if (taps.some(done)) setTaps(taps.filter((tap) => !done(tap)));
  const track = useCallback<TrackTap>((tap, saving) => {
    const id = nextId.current++;
    setTaps((now) => [...now, { ...tap, id, saleId }]);
    void saving.then((saved) => setTaps((now) => saved
      ? now.map((each) => (each.id === id ? { ...each, saved } : each))
      : now.filter((each) => each.id !== id)));
  }, [saleId]);
  return { taps, track };
}
