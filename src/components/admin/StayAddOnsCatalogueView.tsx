import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { ChevronRight, Gift, Info, Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { errorText } from "@/shared/format/errors";
import { NewStayAddOnPanel } from "./stay-addons/NewStayAddOnPanel";
import { StayAddOnEditorPanel } from "./stay-addons/StayAddOnEditorPanel";
import { StayAddOnListPanel } from "./stay-addons/StayAddOnListPanel";
import {
  buildPropertyNameMap,
  D1_PERK_NOTE,
  type StayAddOnView,
} from "./stay-addons/stayAddOnForm";

export function StayAddOnsCatalogueView() {
  const data = useQuery(api.bookings.stayAddOns.listStayAddOns, { includeArchived: true });
  const restoreStayAddOn = useMutation(api.bookings.stayAddOns.restoreStayAddOn);

  const [filter, setFilter] = useState<"active" | "archived">("active");
  const [selectedId, setSelectedId] = useState<Id<"stayAddOns"> | null>(null);
  const [creating, setCreating] = useState(false);
  const [focusRequest, setFocusRequest] = useState<{
    seq: number;
    target: "new" | Id<"stayAddOns">;
  } | null>(null);
  const [restoringId, setRestoringId] = useState<Id<"stayAddOns"> | null>(null);
  const [listError, setListError] = useState("");

  const items = useMemo(() => data?.items ?? [], [data?.items]);
  const properties = useMemo(() => data?.properties ?? [], [data?.properties]);
  const propertyNames = useMemo(() => buildPropertyNameMap(properties), [properties]);

  const activeItems = useMemo(() => items.filter((item) => item.status === "active"), [items]);
  const archivedItems = useMemo(() => items.filter((item) => item.status === "archived"), [items]);
  const visibleItems = filter === "active" ? activeItems : archivedItems;

  const selectedItem = useMemo(() => {
    if (creating) return null;
    if (selectedId) {
      const exact = visibleItems.find((item) => item._id === selectedId);
      if (exact) return exact;
    }
    return visibleItems[0] ?? null;
  }, [creating, selectedId, visibleItems]);

  function openNewPanel() {
    setCreating(true);
    setSelectedId(null);
    setFocusRequest((prev) => ({ seq: (prev?.seq ?? 0) + 1, target: "new" }));
  }

  function selectItem(id: Id<"stayAddOns">) {
    setSelectedId(id);
    setCreating(false);
    setFocusRequest((prev) => ({ seq: (prev?.seq ?? 0) + 1, target: id }));
  }

  async function handleQuickRestore(item: StayAddOnView) {
    setRestoringId(item._id);
    setListError("");
    try {
      await restoreStayAddOn({
        stayAddOnId: item._id,
        expectedRevision: item.revision,
      });
      setFilter("active");
      setSelectedId(item._id);
      setCreating(false);
      setFocusRequest(null);
    } catch (err) {
      setListError(errorText(err, "Could not restore this stay add-on."));
    } finally {
      setRestoringId(null);
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-1 flex-col gap-4 px-4 py-4 sm:px-6 sm:py-5">
      <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <span>Hotel</span>
        <ChevronRight aria-hidden className="size-3.5 shrink-0" />
        <span className="font-medium text-foreground">Stay add-ons</span>
      </nav>

      <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h2 className="text-xl font-semibold tracking-tight text-foreground">Stay add-ons</h2>
          <p className="text-sm text-muted-foreground">
            Guests buy these in My trip and right after booking. The desk sells them in Checkout.
          </p>
        </div>
        <Button type="button" size="sm" onClick={openNewPanel}>
          <Plus aria-hidden className="size-4" />
          New add-on
        </Button>
      </div>

      {data === undefined ? (
        <Card className="flex items-center justify-center gap-2 p-8 text-sm text-muted-foreground">
          <Spinner label="Loading stay add-ons" />
          <span>Loading stay add-ons…</span>
        </Card>
      ) : items.length === 0 && !creating ? (
        <div className="grid gap-4">
          <Card className="mx-auto flex w-full max-w-lg flex-col items-center gap-3 p-8 text-center">
            <span className="inline-flex size-12 items-center justify-center rounded-xl border border-border bg-muted text-muted-foreground">
              <Gift aria-hidden className="size-5" />
            </span>
            <h3 className="text-base font-semibold text-foreground">No stay add-ons yet</h3>
            <p className="text-sm text-muted-foreground">
              Add breakfast, an extra bed or anything else guests can buy for their stay. Until you add one, guests don&apos;t see a Stay add-ons section.
            </p>
            <Button type="button" size="sm" onClick={openNewPanel}>
              <Plus aria-hidden className="size-4" />
              New add-on
            </Button>
          </Card>

          <div className="mx-auto flex w-full max-w-lg items-start gap-2.5 rounded-lg border border-border bg-muted/40 p-3.5 text-xs text-muted-foreground">
            <Info aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <p className="min-w-0">{D1_PERK_NOTE}</p>
          </div>
        </div>
      ) : (
        <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,24rem)_minmax(0,1fr)]">
          <StayAddOnListPanel
            filter={filter}
            activeCount={activeItems.length}
            archivedCount={archivedItems.length}
            visibleItems={visibleItems}
            selectedId={selectedItem?._id ?? null}
            creating={creating}
            restoringId={restoringId}
            listError={listError}
            propertyNames={propertyNames}
            onFilterChange={(nextFilter) => {
              setFilter(nextFilter);
              setCreating(false);
              setFocusRequest(null);
            }}
            onSelect={selectItem}
            onQuickRestore={(item) => void handleQuickRestore(item)}
          />

          <div className="min-w-0">
            {creating ? (
              <NewStayAddOnPanel
                properties={properties}
                focusSignal={focusRequest?.target === "new" ? focusRequest.seq : 0}
                onCreated={(id) => {
                  setCreating(false);
                  setFilter("active");
                  setSelectedId(id);
                  setFocusRequest(null);
                }}
                onCancel={() => {
                  setCreating(false);
                  setFocusRequest(null);
                }}
              />
            ) : selectedItem ? (
              <StayAddOnEditorPanel
                key={selectedItem._id}
                item={selectedItem}
                properties={properties}
                propertyNames={propertyNames}
                focusSignal={focusRequest?.target === selectedItem._id ? focusRequest.seq : 0}
              />
            ) : (
              <Card className="p-6 text-sm text-muted-foreground">
                Select a stay add-on to edit its details, or click New add-on to create one.
              </Card>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
