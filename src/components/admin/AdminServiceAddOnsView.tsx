import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Doc, Id } from "convex/_generated/dataModel";
import { hasRangedPrice } from "convex/shared/serviceAddOns";
import { ArchiveRestore, PlusIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ServiceAddOnEditor } from "@/components/admin/ServiceAddOnEditor";
import { ServiceAddOnsLoading } from "@/components/admin/ServiceAddOnsNotes";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { addOnTerms } from "@/lib/service-add-ons";
import { cn } from "@/lib/utils";
import { errorText } from "@/shared/format/errors";

type AddOn = Doc<"serviceAddOns">;
type Service = Doc<"services">;

/** "Massage category · Foot reflexology", naming what an add-on goes with. */
function goesWith(addOn: AddOn, services: ReadonlyMap<string, Service>) {
  const parts = [
    ...addOn.categories.map((category) => `${category} category`),
    // A range-priced service takes no add-ons, whatever an older link says.
    ...addOn.serviceIds.flatMap((id) => {
      const service = services.get(id);
      if (!service) return ["Removed service"];
      if (hasRangedPrice(service)) return [];
      return [service.status === "archived" ? `${service.name} (archived)` : service.name];
    }),
  ];
  return parts.length ? parts.join(" · ") : "Not offered with any service yet";
}

/** Below Tailwind's md: the editor sits under the list, so choosing a row moves to it. */
const stacked = () => typeof window !== "undefined" && window.matchMedia("(width < 48rem)").matches;
const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Staff bookings › Add-ons: the list on the left, an editor that saves as you go on the right. */
export function AdminServiceAddOnsView() {
  const addOns = useQuery(api.services.addOns.listAddOns, { includeArchived: true });
  const services = useQuery(api.services.admin.listServices, { includeArchived: true });
  const createAddOn = useMutation(api.services.addOns.createAddOn);
  const restoreAddOn = useMutation(api.services.addOns.restoreAddOn);
  const [selectedId, setSelectedId] = useState<Id<"serviceAddOns"> | null>(null);
  const [fresh, setFresh] = useState<Id<"serviceAddOns"> | null>(null);
  const [search, setSearch] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);
  const editor = useRef<HTMLDivElement>(null);
  const [jump, setJump] = useState(0);

  // On a phone the editor is below the list: bring its heading into view and give it focus.
  useEffect(() => {
    if (!jump) return;
    const heading = editor.current?.querySelector<HTMLElement>("h2");
    heading?.scrollIntoView({ block: "start", behavior: reducedMotion() ? "auto" : "smooth" });
    heading?.focus({ preventScroll: true });
  }, [jump]);

  if (!addOns || !services) return <ServiceAddOnsLoading />;

  const servicesById = new Map(services.map((service) => [service._id as string, service]));
  const archivedCount = addOns.filter((addOn) => addOn.status === "archived").length;
  const needle = search.trim().toLowerCase();
  const visible = addOns.filter((addOn) =>
    (showArchived || addOn.status === "active") &&
    `${addOn.name} ${goesWith(addOn, servicesById)}`.toLowerCase().includes(needle));
  const selected = addOns.find((addOn) => addOn._id === selectedId) ?? visible[0] ?? null;

  function choose(id: Id<"serviceAddOns">) {
    setSelectedId(id);
    if (stacked()) setJump((n) => n + 1);
  }

  async function add() {
    setError("");
    setCreating(true);
    try {
      const id = await createAddOn({ name: "New add-on", price: 0, durationMin: 0, categories: [], serviceIds: [] });
      setSearch("");
      setSelectedId(id);
      setFresh(id);
    } catch (err) {
      setError(errorText(err, "Could not add an add-on."));
    } finally {
      setCreating(false);
    }
  }

  // Restore from the list opens the add-on too, where Archive puts it back.
  async function restore(addOn: AddOn) {
    setError("");
    choose(addOn._id);
    try {
      await restoreAddOn({ addOnId: addOn._id });
    } catch (err) {
      setError(errorText(err, `Could not restore ${addOn.name}.`));
    }
  }

  const addButton = (
    <Button size="sm" onClick={() => void add()} disabled={creating}>
      <PlusIcon aria-hidden className="size-4" />
      Add add-on
    </Button>
  );

  if (!addOns.length) {
    return (
      <section className="grid justify-items-center gap-3 border border-border bg-card px-4 py-12 text-center">
        <h2 className="text-base font-semibold text-foreground">No add-ons yet</h2>
        <p className="max-w-md text-sm text-muted-foreground">
          Add things a guest can add to a service, like hot stones or an oil upgrade. Each has a price and any extra minutes.
        </p>
        {addButton}
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      </section>
    );
  }

  return (
    <section className="border border-border bg-card">
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3">
        <p className="min-w-0 basis-full text-sm text-muted-foreground lg:basis-auto lg:flex-1">
          Things a guest can add to a service. Their minutes keep the therapist booked, before the turnaround.
        </p>
        <Input
          type="search"
          aria-label="Search add-ons"
          placeholder="Search add-ons…"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          className="min-h-11 w-full min-w-0 sm:w-56 lg:min-h-9"
        />
        {archivedCount ? (
          <Button size="sm" variant={showArchived ? "secondary" : "outline"} aria-pressed={showArchived} onClick={() => setShowArchived((v) => !v)}>
            Show archived ({archivedCount})
          </Button>
        ) : null}
        {addButton}
      </div>
      {error ? (
        <Alert variant="destructive" layout="strip">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      <div className="grid md:grid-cols-[minmax(0,18rem)_minmax(0,1fr)] lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
        <ul aria-label="Add-ons" className="divide-y divide-border border-b border-border md:border-r md:border-b-0">
          {visible.map((addOn) => {
            const archived = addOn.status === "archived";
            const current = addOn._id === selected?._id;
            return (
              <li key={addOn._id} className={cn("flex items-start gap-2 px-2 py-2", current && "bg-muted/60")}>
                <button
                  type="button"
                  aria-current={current || undefined}
                  onClick={() => choose(addOn._id)}
                  className="grid min-h-11 min-w-0 flex-1 gap-0.5 rounded-md px-2 py-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-semibold text-foreground">
                    <span className="min-w-0 [overflow-wrap:anywhere]">{addOn.name}</span>
                    {archived ? <StatusBadge tone="muted" label="Archived" /> : null}
                  </span>
                  <span className="text-xs tabular-nums text-muted-foreground">
                    {addOnTerms(addOn)}{archived ? " · not offered" : ""}
                  </span>
                  <span className="text-xs break-words text-muted-foreground">{goesWith(addOn, servicesById)}</span>
                </button>
                {archived ? (
                  <Button size="sm" variant="outline" className="mt-1" onClick={() => void restore(addOn)}>
                    <ArchiveRestore aria-hidden className="size-4" />
                    Restore
                  </Button>
                ) : null}
              </li>
            );
          })}
          {visible.length === 0 ? (
            <li className="grid justify-items-center gap-3 px-4 py-10 text-center text-sm text-muted-foreground">
              {needle ? (
                <>
                  <span>No add-ons match “{search.trim()}”.</span>
                  <Button size="sm" variant="outline" onClick={() => setSearch("")}>Clear search</Button>
                </>
              ) : "Every add-on is archived."}
            </li>
          ) : null}
        </ul>
        <div ref={editor} className="min-w-0">
          {selected ? (
            <ServiceAddOnEditor
              key={selected._id}
              addOn={selected}
              addOns={addOns}
              services={services}
              autoFocus={selected._id === fresh}
              onFocused={() => setFresh(null)}
              // Pinned once edited, so archiving it or renaming it out of first place keeps it open.
              onEdit={() => setSelectedId(selected._id)}
              onLostSave={setError}
            />
          ) : (
            <p className="px-4 py-10 text-center text-sm text-muted-foreground">Choose an add-on to edit it.</p>
          )}
        </div>
      </div>
    </section>
  );
}
