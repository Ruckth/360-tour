import { parseMoneyInput } from "@/lib/money-input";


import { ChevronDown, Plus, Search, X } from "lucide-react";
import Link from "@/platform/link";
import { useStaffAccess } from "@/components/admin/staff-access";
import { Suspense, lazy, useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { formatMoney } from "@/shared/format";
import { Button } from "@/components/ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { durationList, formatOptionPrice, hasDurations, priceFrom, serviceOptions, type ServiceOption } from "@/lib/service-options";
import { cn } from "@/lib/utils";
import { useCountBump } from "@/hooks/use-count-bump";
import { MAX_PRICE } from "convex/shared/orderMath";
import { STAY_ADD_ON_CHARGE_UNIT_LABELS, stayAddOnMaxForProperty } from "convex/shared/stayAddOns";
import type { Catalog, CatalogItem, OrderId, OrderLine, StayAddOnCatalogItem, TripStay } from "./types";
import { amountInput } from "./checkout-ui";
import { CheckoutDialogContent } from "./CheckoutLayers";
import { CheckoutPhoto, KIND_ICONS } from "./CheckoutPhoto";
import { tileKeys } from "./waiting-items";
import { useAddress } from "@/platform/address-state";
import { useSearchShortcut } from "@/components/admin/use-search-shortcut";

const StayAddOnSheet = lazy(() => import("./StayAddOnSheet").then((m) => ({ default: m.StayAddOnSheet })));

type CatalogTab = "frequent" | "services" | "rooms" | "extras";
type Tab = CatalogTab | "products" | "gifts";
/** A tab with its own list and search, shown only to staff who may sell from it. */
type OwnTab = { label: string; content: ReactNode };
type Tile = {
  key: string;
  kind: CatalogItem["kind"];
  name: string;
  group: string;
  meta: string;
  price: number;
  /** A villa night sold at the direct price: what it costs without it, struck through. */
  fullPrice?: number;
  rangedPrice?: ServiceOption["rangedPrice"];
  currency: string;
  imageUrl?: string;
  item: CatalogItem;
  /** Several lengths: the tile opens a picker instead of adding. */
  options?: ServiceOption[];
  /** Stay add-on: the tile opens the quantity sheet instead of adding directly. */
  stayAddOn?: StayAddOnCatalogItem;
};

const TABS: { value: CatalogTab; label: string }[] = [
  { value: "frequent", label: "Frequent" },
  { value: "services", label: "Spa" },
  { value: "rooms", label: "Rooms" },
  { value: "extras", label: "Extras" },
];

/** What a section header counts, e.g. "5 services"; a mixed section (Frequent) counts items. */
const NOUNS: Record<Tile["kind"], [string, string]> = { service: ["service", "services"], room: ["room", "rooms"], extra: ["item", "items"], stay_addon: ["item", "items"] };

export function sectionCount(tiles: readonly Pick<Tile, "kind">[]) {
  const kinds = new Set(tiles.map((t) => t.kind));
  const [one, many] = kinds.size === 1 ? NOUNS[tiles[0].kind] : NOUNS.extra;
  return `${tiles.length} ${tiles.length === 1 ? one : many}`;
}

function stayAddOnMeta(addOn: StayAddOnCatalogItem, tripStay: TripStay | null) {
  const parts: string[] = [STAY_ADD_ON_CHARGE_UNIT_LABELS[addOn.chargeUnit]];
  const max = stayAddOnMaxForProperty(addOn, tripStay?.propertyId);
  if (max === 0 && tripStay) {
    parts.push(`not in ${tripStay.propertyName}`);
  } else if (max !== null) {
    parts.push(tripStay && addOn.limit.kind === "per_property" ? `max ${max} in ${tripStay.propertyName}` : `max ${max}`);
  }
  if (addOn.requiresConfirmation) parts.push("staff confirm");
  if (addOn.vatProfile === "exempt") parts.push("VAT exempt");
  return parts.join(" · ");
}

function catalogTiles(catalog: Catalog, tripStay: TripStay | null) {
  const services: Tile[] = catalog.services.map((s) => {
    const opts = serviceOptions(s);
    const singleRange = opts.length === 1 ? opts[0].rangedPrice : undefined;
    return {
      key: `service:${s._id}`, kind: "service", name: s.name, group: s.category || "Services",
      meta: singleRange ? `${durationList(s)} · Book appointment for deposit` : durationList(s),
      price: s.price, rangedPrice: singleRange, currency: s.currency, imageUrl: s.imageUrl,
      item: { kind: "service", serviceId: s._id, expectedPrice: s.price },
      ...(hasDurations(s) ? { options: opts, price: Math.min(...opts.map((o) => o.price)) } : {}),
    };
  });
  // Frequent ranks each length on its own ("service:id:90"), and such a tile adds that length in one tap.
  const lengths: Tile[] = catalog.services.flatMap((s) => serviceOptions(s).map((o): Tile => ({
    key: `service:${s._id}:${o.durationMin}`, kind: "service", name: s.name, group: s.category || "Services",
    meta: o.rangedPrice ? `${o.durationMin} min · Book appointment for deposit` : `${o.durationMin} min`,
    price: o.price, rangedPrice: o.rangedPrice, currency: s.currency, imageUrl: s.imageUrl,
    item: { kind: "service", serviceId: s._id, durationMin: o.durationMin, expectedPrice: o.price },
  })));
  const rooms: Tile[] = catalog.rooms.map((r) => ({
    key: `room:${r._id}`, kind: "room", name: r.name, group: "Villas", meta: r.rangedPrice ? "Book a stay to collect the nightly deposit" : `per night · up to ${r.maxGuests} guests`,
    price: r.price, fullPrice: r.fullPrice, rangedPrice: r.rangedPrice, currency: r.currency, imageUrl: r.imageUrl, item: { kind: "room", propertyId: r._id },
  }));
  const stayAddOnTiles: Tile[] = (catalog.stayAddOns ?? []).map((addOn) => ({
    key: `stay_addon:${addOn._id}`,
    kind: "stay_addon",
    name: addOn.name,
    group: "Stay add-ons",
    meta: stayAddOnMeta(addOn, tripStay),
    price: addOn.price,
    currency: addOn.currency,
    imageUrl: addOn.imageUrl,
    item: { kind: "stay_addon", stayAddOnId: addOn._id, qty: 1 },
    stayAddOn: addOn,
  }));
  const customExtras: Tile[] = catalog.extras.map((x) => ({
    key: `extra:${x.name}`, kind: "extra", name: x.name, group: x.category, meta: "each",
    price: x.price, currency: "THB", item: { kind: "extra", name: x.name, price: x.price },
  }));
  const extras: Tile[] = [...stayAddOnTiles, ...customExtras];
  const all = new Map([...services, ...lengths, ...rooms, ...extras].map((tile) => [tile.key, tile]));
  const ranked = catalog.frequent.flatMap((key) => all.get(key) ?? []);
  // Until something has been sold, Frequent shows the first services.
  const frequent = (ranked.length ? ranked : services.slice(0, 8)).map((tile) => ({ ...tile, group: "Frequent" }));
  return { frequent, services, rooms, extras } satisfies Record<CatalogTab, Tile[]>;
}

/** Tiles whose name matches the search, from every tab; Frequent repeats the others, so it is left out. */
function searchTiles<T extends { name: string }>(tabs: { services: T[]; rooms: T[]; extras: T[] }, query: string) {
  const text = query.trim().toLowerCase();
  if (!text) return [];
  return [...tabs.services, ...tabs.rooms, ...tabs.extras].filter((tile) => tile.name.toLowerCase().includes(text));
}

/**
 * Left side of checkout: tabs by type and one search over every tab, then photo tiles that add on
 * tap. Spa, Rooms and Extras fold by group; Frequent and search results are one flat list. Columns
 * follow the pane's own width (1, 2, then 3), not the window's, since the order panel beside it
 * takes a share.
 */
const tabNamed = (value: string | null): Tab => (["services", "rooms", "extras", "products", "gifts"] as const).find((tab) => tab === value) ?? "frequent";

export function CatalogPane({
  catalog,
  lines,
  waiting,
  linesLoading = false,
  onAdd,
  orderId = null,
  tripStay = null,
  ownStay = null,
  tripStayAddOnUsed,
  disabled = false,
  saleId = 0,
  customNeedsManager = false,
  products,
  gifts,
  scan,
  className,
}: {
  catalog: Catalog | undefined;
  lines: readonly OrderLine[];
  /** Items tapped but not saved yet, by tile (waiting-items.ts): the badge counts them at once. */
  waiting?: ReadonlyMap<string, number>;
  /** The order's lines haven't loaded yet: their counts aren't known, so no badge bumps from them. */
  linesLoading?: boolean;
  onAdd: (item: CatalogItem) => void | Promise<string | null | void>;
  orderId?: OrderId | null;
  tripStay?: TripStay | null;
  ownStay?: TripStay | null;
  tripStayAddOnUsed?: readonly { stayAddOnId: string; qty: number }[];
  /** Tiles, extras and products can't be used right now (the payer is loading; the strip says so). */
  disabled?: boolean;
  /** The sale on screen: the custom-item editor belongs to it and closes when a new sale starts. */
  saleId?: number;
  /** A cashier whose custom items need a manager: the custom item form asks instead of adding. */
  customNeedsManager?: boolean;
  products?: OwnTab;
  gifts?: OwnTab;
  /** Beside the search: the till's scanner and its camera button. */
  scan?: ReactNode;
  className?: string;
}) {
  const canBook = useStaffAccess().capabilities.bookings;
  // The tab and the search are kept in the address (467): catalogue names only, never a customer.
  const address = useAddress();
  const [selectedTab, setTab] = useState<Tab>(() => tabNamed(address.params.get("items")));
  const own = { products, gifts };
  const tab = (selectedTab === "products" || selectedTab === "gifts") && !own[selectedTab] ? "frequent" : selectedTab;
  const inOwnTab = tab === "products" || tab === "gifts";
  const tabs = [...TABS, ...(["products", "gifts"] as const).flatMap((value) => own[value] ? [{ value, label: own[value].label }] : [])];
  const [search, setSearch] = useState(() => address.params.get("q") ?? "");
  const { write } = address;
  // Opening or starting an order rewrites the address without them: they are written again.
  useEffect(() => {
    write({ items: selectedTab === "frequent" ? null : selectedTab, q: search.slice(0, 80) || null });
  }, [write, address.params, selectedTab, search]);
  const searchField = useRef<HTMLInputElement>(null);
  useSearchShortcut(searchField, true, { scanner: true });
  // Groups folded by hand, per tab ("services:Massage").
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  // The tile whose duration picker is open; one at a time.
  const [picking, setPicking] = useState<string | null>(null);
  // The stay add-on whose quantity sheet is open; resets when the sale changes.
  const [sheetAddOn, setSheetAddOn] = useState<{ saleId: number; addOn: StayAddOnCatalogItem } | null>(null);
  const activeStayAddOn = sheetAddOn?.saleId === saleId ? sheetAddOn.addOn : null;
  const ids = useId();

  const all = useMemo(() => (catalog ? catalogTiles(catalog, tripStay) : null), [catalog, tripStay]);
  const query = search.trim();
  const searching = query.length > 0;
  const tiles = all && !inOwnTab ? (searching ? searchTiles(tab === "frequent" ? all : { services: tab === "services" ? all.services : [], rooms: tab === "rooms" ? all.rooms : [], extras: tab === "extras" ? all.extras : [] }, query) : all[tab]) : [];
  const [searchStatus, setSearchStatus] = useState("");
  const count = tiles.length;
  useEffect(() => {
    const timer = window.setTimeout(() => setSearchStatus(
      searching && catalog && !inOwnTab ? `${count} matching ${count === 1 ? "item" : "items"} for “${query}” in ${tab === "frequent" ? "all categories" : tab}` : "",
    ), 250);
    return () => window.clearTimeout(timer);
  }, [searching, query, count, catalog, tab, inOwnTab]);
  const singleMatch = searching && tiles.length === 1 && (!tiles[0].rangedPrice || tiles[0].options) ? tiles[0] : undefined;
  const flat = searching || tab === "frequent";
  const sections = flat
    ? []
    : [...new Set(tiles.map((t) => t.group))].map((group) => ({ group, tiles: tiles.filter((t) => t.group === group) }));

  // How many of each tile are on the order, shown as a badge.
  const onOrder = useMemo(() => {
    const counts = new Map(waiting);
    for (const line of lines) for (const key of tileKeys(line)) counts.set(key, (counts.get(key) ?? 0) + line.qty);
    return counts;
  }, [lines, waiting]);

  // A new tab or search shows a fresh set of tiles. A picker left open would mount already open and
  // pull focus out of the search box while staff type; close it.
  const changeTab = (next: Tab) => {
    setTab(next);
    setPicking(null);
  };
  const changeSearch = (next: string) => {
    setSearch(next);
    setPicking(null);
  };

  function clearSearch() {
    changeSearch("");
    searchField.current?.focus({ preventScroll: true });
  }

  const toggleGroup = (key: string) => setFolded((prev) => {
    const next = new Set(prev);
    if (!next.delete(key)) next.add(key);
    return next;
  });

  const renderTile = (tile: Tile) => (
    <CatalogTile
      key={tile.key}
      tile={tile}
      count={onOrder.get(tile.key) ?? 0}
      bumpScope={linesLoading ? null : saleId}
      onAdd={onAdd}
      onOpenStayAddOn={(addOn) => setSheetAddOn({ saleId, addOn })}
      picking={picking === tile.key}
      onPick={(open) => setPicking(open ? tile.key : null)}
    />
  );

  const grid = "grid-cols-1 gap-2.5 max-sm:@min-[19rem]:grid-cols-2 max-sm:gap-2 @min-[34rem]:grid-cols-2 @min-[52rem]:grid-cols-3 @min-[84rem]:grid-cols-4";

  return (
    <section aria-label="Catalog" className={cn("@container flex min-h-0 flex-col", className)}>
      <div className="flex flex-col gap-3 px-4 pt-2 pb-3 sm:px-6 @3xl:flex-row @3xl:items-end @3xl:gap-6">
        <SegmentedTabs
          tabs={searching ? tabs.map((item) => item.value === "frequent" ? { ...item, label: "All results" } : item) : tabs}
          value={tab}
          onValueChange={changeTab}
          label="Item type"
          controls="checkout-catalog"
          className="shrink-0 gap-7 border-border/70 [&_[aria-selected=true]]:border-gold-text [&_[role=tab]]:pt-2"
        />
        <div className="flex min-w-0 flex-1 items-center gap-2 empty:hidden">
        {!inOwnTab ? <div className="relative min-w-0 flex-1">
          <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            ref={searchField}
            type="search"
            value={search}
            onChange={(e) => changeSearch(e.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return;
              if (event.key === "Escape" && search) {
                event.preventDefault();
                event.stopPropagation();
                clearSearch();
              }
              // While items are disabled (the payer is loading), Enter adds nothing and opens no form.
              if (event.key === "Enter" && singleMatch && !disabled) {
                event.preventDefault();
                if (event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
                if (singleMatch.options) setPicking(singleMatch.key);
                else if (singleMatch.stayAddOn) setSheetAddOn({ saleId, addOn: singleMatch.stayAddOn });
                else void onAdd(singleMatch.item);
              }
            }}
            placeholder="Search all items"
            aria-label="Search all items"
            aria-describedby={singleMatch && !disabled ? `${ids}-search-hint` : undefined}
            className="h-11 rounded-xl bg-card/60 pr-12 pl-10 [&::-webkit-search-cancel-button]:hidden"
          />
          {search ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Clear search"
              onClick={clearSearch}
              className="absolute inset-y-0 right-0 size-11 rounded-xl text-muted-foreground"
            >
              <X aria-hidden className="size-4" />
            </Button>
          ) : null}
        </div> : null}
        {scan}
        </div>
      </div>

      <fieldset disabled={disabled} className="m-0 flex min-h-0 min-w-0 flex-1 flex-col border-0 p-0">
      {inOwnTab ? <div id="checkout-catalog" className="min-h-[min(16rem,40dvh)] flex-1 overflow-y-auto px-4 pb-28 sm:px-6 till-side:pb-6">{own[tab]?.content}</div> : (
      <div id="checkout-catalog" className="min-h-[min(16rem,40dvh)] flex-1 scroll-pb-28 overflow-y-auto px-4 pt-1 pb-28 sm:px-6 till-side:scroll-pb-6 till-side:pb-6">
        <p role="status" className="sr-only">{searchStatus}</p>
        {singleMatch && !disabled ? <p id={`${ids}-search-hint`} className="mb-2 text-xs text-muted-foreground">Press Enter {singleMatch.options ? "to choose a duration" : singleMatch.stayAddOn ? "to choose quantity" : "to add this item"}.</p> : null}
        {(searching ? tiles.some((tile) => tile.kind === "room") : tab === "rooms") ? (
          <p className="mb-4 rounded-xl border border-border/70 bg-card/50 p-3 text-sm text-muted-foreground">
            Room items record charges only. To reserve dates, create a booking and add it to the order.
            {canBook ? <Link href="/admin/hotel" className="ml-2 font-medium text-foreground underline underline-offset-2">Open Bookings</Link> : null}
          </p>
        ) : null}
        {!catalog ? (
          <div role="status" aria-label="Loading items" className={cn("grid", grid)}>
            {Array.from({ length: 6 }, (_, i) => <div key={i} className="h-[76px] animate-pulse @min-[34rem]:h-[88px] rounded-xl bg-card/70 motion-reduce:animate-none" />)}
          </div>
        ) : (
          <>
            {flat && tiles.length ? (
              <div className={cn("grid", grid)} aria-label={searching ? `Results for ${query}` : undefined} role={searching ? "group" : undefined}>
                {tiles.map(renderTile)}
              </div>
            ) : null}
            {flat ? null : sections.map(({ group, tiles: groupTiles }, index) => {
              const key = `${tab}:${group}`;
              const open = !folded.has(key);
              const panelId = `${ids}-group-${index}`;
              const Icon = KIND_ICONS[groupTiles[0].kind];
              return (
                <div key={group} className="mb-3">
                  <h3>
                    <button
                      type="button"
                      aria-expanded={open}
                      aria-controls={panelId}
                      onClick={() => toggleGroup(key)}
                      className="group/head flex min-h-11 w-full items-center gap-3 rounded-lg py-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <Icon aria-hidden strokeWidth={1.5} className="size-5 shrink-0 text-gold-text" />
                      <span className="min-w-0 flex-1 truncate text-xs font-semibold tracking-[0.2em] text-foreground uppercase">{group}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">{sectionCount(groupTiles)}</span>
                      <ChevronDown aria-hidden className={cn("size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none group-hover/head:text-foreground", !open && "-rotate-90")} />
                    </button>
                  </h3>
                  <div id={panelId} hidden={!open} className={cn("mt-1", grid, open ? "grid" : "hidden")}>
                    {groupTiles.map(renderTile)}
                  </div>
                </div>
              );
            })}
            {searching ? (
              <div className="grid justify-items-center gap-3 py-10 text-center text-sm text-muted-foreground">
                {!tiles.length ? <p>No item matches “{query}”.</p> : null}
                <CustomItemDialog key={`${saleId}:${query}`} onAdd={onAdd} needsManager={customNeedsManager} initialName={query} label="Add as custom item" />
              </div>
            ) : null}
            {!searching && !tiles.length && tab !== "extras" ? (
              <p className="py-10 text-center text-sm text-muted-foreground">Nothing to sell here yet.</p>
            ) : null}
            {tab === "extras" && !searching ? <CustomItemDialog key={saleId} onAdd={onAdd} needsManager={customNeedsManager} /> : null}
          </>
        )}
      </div>
      )}
      </fieldset>
      {activeStayAddOn ? (
        <Suspense fallback={null}>
          <StayAddOnSheet
            key={`${saleId}:${activeStayAddOn._id}`}
            addOn={activeStayAddOn}
            orderId={orderId}
            lines={lines}
            tripStay={tripStay}
            ownStay={ownStay}
            tripStayAddOnUsed={tripStayAddOnUsed}
            onAdd={onAdd}
            onClose={() => setSheetAddOn(null)}
          />
        </Suspense>
      ) : null}
    </section>
  );
}

function CatalogTile({ tile, count, bumpScope, onAdd, onOpenStayAddOn, picking, onPick }: {
  tile: Tile; count: number; bumpScope: number | null; onAdd: (item: CatalogItem) => void | Promise<string | null | void>; onOpenStayAddOn: (addOn: StayAddOnCatalogItem) => void; picking: boolean; onPick: (open: boolean) => void;
}) {
  // Its own id, so ids stay unique per tile (tile keys can hold spaces, so they can't be ids).
  const pickerId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const firstOption = useRef<HTMLButtonElement>(null);
  // The badge bumps once when this tile's count goes up in the same sale (Web Animations, not Motion).
  const badge = useCountBump<HTMLSpanElement>(bumpScope, count);
  // The picker opens at once, with no animation: Motion would push Checkout over its route bundle
  // budget. Focus moves in without a jump, then the whole picker scrolls into view, so a tile near
  // the bottom doesn't leave its lengths off-screen.
  useEffect(() => {
    if (!picking) return;
    firstOption.current?.focus({ preventScroll: true });
    panel.current?.scrollIntoView({ block: "nearest" });
  }, [picking]);
  const options = tile.options;
  const format = (amount: number) => formatMoney(amount, tile.currency);
  const price = options
    ? priceFrom({ durationMin: options[0].durationMin, price: tile.price, options }, format)
    : formatOptionPrice({ price: tile.price, rangedPrice: tile.rangedPrice }, format);
  const directRangedBlocked = !options && Boolean(tile.rangedPrice);
  const close = () => {
    onPick(false);
    trigger.current?.focus();
  };
  return (
    <>
      <button
        ref={trigger}
        type="button"
        disabled={directRangedBlocked}
        onClick={() => {
          if (options) onPick(!picking);
          else if (tile.stayAddOn) onOpenStayAddOn(tile.stayAddOn);
          else if (!directRangedBlocked) void onAdd(tile.item);
        }}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || !picking) return;
          event.stopPropagation();
          close();
        }}
        aria-expanded={options ? picking : undefined}
        title={tile.name}
        aria-controls={options && picking ? pickerId : undefined}
        className="group grid h-full min-h-[76px] w-full grid-cols-[3.5rem_minmax(0,1fr)_auto] items-center gap-3 max-sm:@min-[19rem]:grid-cols-[2.5rem_minmax(0,1fr)] max-sm:@min-[19rem]:gap-2 max-sm:@min-[19rem]:p-1.5 rounded-xl border border-border/70 bg-card/70 p-2 text-left @min-[34rem]:min-h-[88px] @min-[34rem]:grid-cols-[4.5rem_minmax(0,1fr)_auto] @min-[53rem]:grid-cols-[5rem_minmax(0,1fr)_auto] transition hover:border-gold/60 hover:bg-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.99] motion-reduce:transition-none motion-reduce:active:scale-100 aria-expanded:border-gold/70 disabled:pointer-events-none disabled:opacity-60"
      >
        {/* Photo, then name, length and price, then the add control: about 76px tall on a phone. */}
        <span className="relative self-stretch">
          <CheckoutPhoto src={tile.imageUrl} kind={tile.kind} className="h-full min-h-[3.75rem] w-full @min-[34rem]:min-h-[72px]" />
          {count ? (
            <span ref={badge} className="absolute top-1 left-1 min-w-5 rounded-full bg-primary px-1 text-center text-xs leading-5 font-semibold text-primary-foreground shadow">
              {count}<span className="sr-only"> on the order</span>
            </span>
          ) : null}
        </span>
        <span className="flex min-w-0 flex-col">
          {/* In full on a phone: touch has no way to read a name that is cut. */}
          <span className="text-[15px] leading-snug font-medium [overflow-wrap:anywhere] sm:line-clamp-2 max-sm:@min-[19rem]:text-[13px] max-sm:@min-[19rem]:leading-[1.15]">{tile.name}</span>
          <span className="line-clamp-2 whitespace-normal break-words text-xs leading-snug text-muted-foreground max-sm:@min-[19rem]:line-clamp-1 max-sm:@min-[19rem]:text-[11px]">{tile.meta}</span>
          <span className="mt-0.5 text-[15px] leading-snug font-semibold font-sans tabular-nums max-sm:@min-[19rem]:mt-0 max-sm:@min-[19rem]:text-sm max-sm:@min-[19rem]:leading-tight max-sm:@min-[19rem]:[overflow-wrap:anywhere]">{price}{tile.fullPrice ? <s className="ms-1.5 text-xs font-normal text-muted-foreground"><span className="sr-only">instead of </span>{format(tile.fullPrice)}</s> : null}</span>
        </span>
        {/* Gold fill on hover takes accent-foreground: primary-foreground is cream in light mode. */}
        <span className="grid size-9 shrink-0 place-items-center rounded-full border border-gold/70 text-gold-text transition group-hover:border-accent group-hover:bg-accent group-hover:text-accent-foreground motion-reduce:transition-none max-sm:@min-[19rem]:sr-only">
          {options ? <ChevronDown aria-hidden className={cn("size-4 transition-transform motion-reduce:transition-none", picking && "rotate-180")} /> : <Plus aria-hidden className="size-4" />}
          <span className="sr-only">{options ? "Choose a duration" : "Add to order"}</span>
        </span>
      </button>
      {options && picking ? (
        <div
          ref={panel}
          id={pickerId}
          role="group"
          aria-label={`${tile.name} duration`}
          onKeyDown={(event) => {
            if (event.key === "Enter" && event.repeat) event.preventDefault();
            if (event.key !== "Escape") return;
            event.stopPropagation();
            close();
          }}
          className="col-span-full grid gap-2 rounded-xl border border-gold/50 bg-card p-3"
        >
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm font-semibold">{tile.name}: how long?</p>
            <Button type="button" size="sm" variant="ghost" onClick={close}>Cancel</Button>
          </div>
          <div className="flex flex-wrap gap-2">
            {options.map((option, index) => (
              <Button
                key={option.durationMin}
                type="button"
                variant="outline"
                disabled={Boolean(option.rangedPrice)}
                ref={index === 0 ? firstOption : undefined}
                className="h-auto min-h-11 flex-col gap-0 px-4 py-1.5 tabular-nums"
                onClick={() => {
                  if (option.rangedPrice) return;
                  if (tile.item.kind === "service") void onAdd({ ...tile.item, durationMin: option.durationMin, expectedPrice: option.price });
                  close();
                }}
              >
                <span className="font-semibold">{option.durationMin} min</span>
                <span className="text-xs font-normal text-muted-foreground">
                  {formatOptionPrice(option, format)}{option.rangedPrice ? " · Book appointment" : ""}
                </span>
              </Button>
            ))}
          </div>
        </div>
      ) : null}
    </>
  );
}

/**
 * A one-off item and its form. On the Extras tab the trigger is the Custom item tile; when a search
 * finds nothing it reads "Add as custom item" and starts with the search as the name. The trigger
 * is the dialog's, so closing it puts focus back on it.
 */
function CustomItemDialog({ onAdd, needsManager, initialName = "", label = "Custom item" }: { onAdd: (item: CatalogItem) => void | Promise<string | null | void>; needsManager: boolean; initialName?: string; label?: string }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(initialName);
  const [price, setPrice] = useState("");
  const valid = name.trim() && price !== "" && parseMoneyInput(price) >= 0;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!valid) return;
    void onAdd({ kind: "extra", name: name.trim(), price: parseMoneyInput(price) });
    setName(initialName);
    setPrice("");
    setOpen(false);
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <button
          type="button"
          className="mt-1 flex w-full items-center gap-3 rounded-xl border border-dashed border-border p-2 text-left text-sm font-semibold text-muted-foreground transition hover:border-gold/70 hover:text-foreground sm:w-auto sm:pr-6"
        >
          <span className="flex size-12 items-center justify-center rounded-lg bg-muted text-gold-text"><Plus aria-hidden className="size-5" /></span>
          {label}
        </button>
      </DialogTrigger>
      {/* Held inside the screen and scrolled within, so enlarged text never pushes Close or the actions off it.
          On a narrow phone with enlarged text the padding stops growing past 7.5% of the width, and in a
          narrow form the heading starts below the corner Close button instead of running under it. */}
      <CheckoutDialogContent className="max-h-[calc(100dvh-2rem)] max-w-sm overflow-y-auto overscroll-contain p-[min(1.5rem,7.5vw)]">
        <form onSubmit={submit} className="@container grid min-w-0 gap-4">
          <DialogHeader className="@max-[14rem]:pt-8">
            <DialogTitle>Custom item</DialogTitle>
            <DialogDescription>A one-off item that isn&apos;t in the catalog. Same name and price stack into a quantity.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Label htmlFor="custom-item-name">Name</Label>
            <Input id="custom-item-name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} autoFocus={!initialName} />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="custom-item-price">Price (฿, VAT included)</Label>
            <Input id="custom-item-price" inputMode="decimal" value={price} onChange={(e) => setPrice(amountInput(e.target.value, MAX_PRICE / 100))} autoFocus={Boolean(initialName)} />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" className="h-auto min-h-10 whitespace-normal" onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" className="h-auto min-h-10 whitespace-normal" disabled={!valid}>{needsManager ? "Ask manager" : "Add to order"}</Button>
          </DialogFooter>
        </form>
      </CheckoutDialogContent>
    </Dialog>
  );
}
