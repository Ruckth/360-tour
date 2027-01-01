import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useRef, useState, type FormEvent } from "react";
import { HistoryDisclosure, RecordHistoryPanel } from "./RecordHistoryPanel";
import { VillaPicker } from "@/components/admin/VillaPicker";
import { BookingRangePicker } from "@/components/booking/BookingDatePicker";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { addDaysIso, isDateInIsoList, rangeIntersectsDates } from '@/lib/booking/dates';
import { resortTodayIso } from 'convex/shared/time';
import { errorText } from "@/shared/format/errors";
import { displayDate, isoNights, type AdminProperty, type DateBlock } from "./admin-bookings-shared";
import { sourceLabel } from "./labels";
import type { GuestAdded } from "./site-guests/use-guest-added";
import { ImportedStay } from "./site-guests/ImportedStay";

export type BlockTarget =
  | { kind: "new"; propertyId?: string; start?: string; end?: string }
  | { kind: "host"; block: DateBlock }
  | { kind: "ota"; propertyId: string; start: string; end: string; source: string; stay?: Id<"icalStays"> };

/** Add / edit / remove a host date block. Nights of another site open with what that site says, and a guest staff can add. */
export function DateBlockDialog({
  target,
  properties,
  onClose,
  onBlocked,
  onGuestAdded,
}: {
  target: BlockTarget;
  properties: AdminProperty[];
  onClose: () => void;
  /** Nights were closed: the page says so, with Undo. */
  onBlocked?: (blocks: NewBlock[]) => void;
  /** A guest was added to another site's stay: it is a booking now. */
  onGuestAdded?: (added: GuestAdded) => void;
}) {
  const villaName = (id: string) => properties.find((p) => p._id === id)?.name ?? "Villa";

  if (target.kind === "ota") {
    const source = sourceLabel(target.source);
    return (
      <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Imported from {source}</DialogTitle>
            <DialogDescription>
              {villaName(target.propertyId)} · {displayDate(target.start)} → {displayDate(target.end)}
            </DialogDescription>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            {target.source === "manual" || target.source === "direct"
              ? "This older block has no editable record."
              : `Closed on ${source}, so closed here too. Change the dates on ${source}.`}
          </p>
          {target.stay ? <ImportedStay stayId={target.stay} site={source} onAdded={(added) => { onClose(); onGuestAdded?.(added); }} /> : null}
          <DialogFooter>
            <Button variant="outline" onClick={onClose}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  if (target.kind === "host") {
    return <HostBlockForm key={target.block._id} block={target.block} properties={properties} onClose={onClose} />;
  }
  return <HostBlockForm block={null} prefill={target} properties={properties} onClose={onClose} onBlocked={onBlocked} />;
}

type BlockResult = { propertyId: string; blockId?: Id<"dateBlocks"> | null; error: string | null };
/** A block as it was saved. */
export type NewBlock = { blockId: Id<"dateBlocks">; expected: { propertyId: Id<"properties">; start: string; end: string; reason: string } };

function HostBlockForm({
  block,
  prefill,
  properties,
  onClose: close,
  onBlocked,
}: {
  block: DateBlock | null;
  prefill?: { propertyId?: string; start?: string; end?: string };
  properties: AdminProperty[];
  onClose: () => void;
  onBlocked?: (blocks: NewBlock[]) => void;
}) {
  const made = useRef<NewBlock[]>([]);
  /** Also when it is closed over the list of villas that couldn't be: the others are. */
  const onClose = () => {
    close();
    if (made.current.length) onBlocked?.(made.current);
  };
  const addDateBlocks = useMutation(api.bookings.calendar.addDateBlocks.addDateBlocks);
  const updateDateBlock = useMutation(api.bookings.calendar.updateDateBlock.updateDateBlock);
  const removeDateBlock = useMutation(api.bookings.calendar.removeDateBlock.removeDateBlock);
  const confirm = useConfirm();
  // A new block can cover several villas at once (one block per villa); an existing one stays on its villa.
  const [propertyIds, setPropertyIds] = useState<string[]>(() => [
    block?.propertyId ?? prefill?.propertyId ?? properties[0]?._id ?? "",
  ]);
  const [dates, setDates] = useState({
    checkIn: block?.start ?? prefill?.start ?? "",
    checkOut: block?.end ?? prefill?.end ?? "",
  });
  const [reason, setReason] = useState(block?.reason ?? "");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const expected = block ? { propertyId: block.propertyId, start: block.start, end: block.end, reason: block.reason } : undefined;
  const [error, setError] = useState("");
  const [results, setResults] = useState<BlockResult[] | null>(null);
  const propertyId = propertyIds.length === 1 ? propertyIds[0] : "";
  const villaName = (id: string) => properties.find((p) => p._id === id)?.name ?? "Villa";

  const today = resortTodayIso();
  // Date hints only make sense for a single villa; with several, conflicts are reported per villa on save.
  const blockedDates =
    useQuery(
      api.bookings.calendar.availability.getBlockedDates,
      propertyId ? { propertyId: propertyId as Id<"properties">, startDate: today, endDate: addDaysIso(today, 365) } : "skip",
    ) ?? [];
  const ownNights = new Set(block && block.propertyId === propertyId ? isoNights(block.start, block.end) : []);
  const otherBlocked = blockedDates.filter((date) => !ownNights.has(date));
  const otherBlockedSet = new Set(otherBlocked);
  const conflicts = rangeIntersectsDates(otherBlocked, dates.checkIn, dates.checkOut);
  // With several villas, preview each villa's conflict before any write; the mutation revalidates on save.
  const multiPreviewArgs = !block && propertyIds.length > 1 && dates.checkIn && dates.checkOut && dates.checkOut > dates.checkIn
    ? { propertyIds: propertyIds as Id<"properties">[], start: dates.checkIn, end: dates.checkOut }
    : null;
  const preview = useQuery(api.bookings.calendar.addDateBlocks.previewDateBlocks, multiPreviewArgs ?? "skip");
  const previewConflicts = preview?.filter((row) => row.error !== null) ?? [];
  const blockableCount = preview ? preview.length - previewConflicts.length : null;

  async function run(work: () => Promise<unknown>) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      await work();
      onClose();
    } catch (err) {
      setError(errorText(err, "Could not save the block."));
      setBusy(false);
    } finally {
      pending.current = false;
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending.current) return;
    const range = { start: dates.checkIn, end: dates.checkOut, reason };
    if (block) {
      void run(() => updateDateBlock({ blockId: block._id, propertyId: propertyId as Id<"properties">, ...range, expected }));
      return;
    }
    if (propertyIds.length > 1 && (!multiPreviewArgs || !preview)) return;
    const reviewedIds = propertyIds.length > 1
      ? preview?.filter((row) => row.error === null).map((row) => row.propertyId) ?? []
      : propertyIds as Id<"properties">[];
    if (!reviewedIds.length || conflicts || !range.reason.trim()) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      const added = await addDateBlocks({ propertyIds: reviewedIds, ...range });
      made.current = [...made.current, ...added.flatMap(({ blockId, propertyId: villa }) => blockId ? [{ blockId, expected: { propertyId: villa, ...range, reason: reason.trim() } }] : [])];
      const saved = [...added, ...previewConflicts];
      if (saved.every((result) => result.error === null)) {
        onClose();
        return;
      }
      setResults(saved);
    } catch (err) {
      setError(errorText(err, "Could not save the block."));
    } finally {
      pending.current = false;
    }
    setBusy(false);
  }

  async function remove() {
    if (!block || pending.current) return;
    const ok = await confirm({
      title: "Remove this block?",
      description: "The nights become bookable again.",
      confirmLabel: "Remove block",
      destructive: true,
    });
    if (ok) await run(() => removeDateBlock({ blockId: block._id, expected }));
  }

  function toggleVilla(id: string, checked: boolean) {
    setPropertyIds((current) => (checked ? [...current, id] : current.filter((other) => other !== id)));
  }

  if (results) {
    const blocked = results.filter((result) => result.error === null);
    return (
      <Dialog open onOpenChange={(open) => (!open && !pending.current ? onClose() : undefined)}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              <span tabIndex={-1} ref={(node) => { node?.focus(); }}>Blocked {blocked.length} of {results.length} villas</span>
            </DialogTitle>
            <DialogDescription>
              {displayDate(dates.checkIn)} → {displayDate(dates.checkOut)}. Villas with a conflict were left open.
            </DialogDescription>
          </DialogHeader>
          <ul className="grid max-h-[45dvh] gap-2 overflow-y-auto text-sm">
            {results.map((result) => (
              <li key={result.propertyId} className="rounded-lg border border-border px-3 py-2">
                <span className="font-medium">{villaName(result.propertyId)}</span>
                <span className={result.error ? "block text-destructive" : "block text-muted-foreground"}>
                  {result.error ?? "Blocked"}
                </span>
              </li>
            ))}
          </ul>
          <DialogFooter className="gap-2">
            {results.some((result) => result.error !== null) ? (
              <Button
                variant="outline"
                onClick={() => {
                  // Return to the form with only the skipped villas; range and reason stay as entered.
                  setPropertyIds(results.filter((result) => result.error !== null).map((result) => result.propertyId));
                  setResults(null);
                }}
              >
                Retry skipped villas
              </Button>
            ) : null}
            <Button onClick={onClose}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  const allSelected = propertyIds.length === properties.length;

  return (
    <Dialog open onOpenChange={(open) => !open && !pending.current && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{block ? "Edit date block" : "Block dates"}</DialogTitle>
          <DialogDescription>
            Close a villa for an owner stay, maintenance or similar. Blocked nights cannot be booked and are closed on the other sites too.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit}>
          <fieldset disabled={busy} className="grid min-w-0 gap-4">
          {block ? (
            <div className="grid gap-2">
              <Label id="block-villa-label" htmlFor="block-villa">Villa</Label>
              <VillaPicker id="block-villa" labelId="block-villa-label" properties={properties} value={propertyId} onChange={(id) => setPropertyIds([id])} disabled={busy} />
            </div>
          ) : (
            <div role="group" aria-labelledby="block-villas" className="grid gap-2">
              <div className="flex items-center justify-between gap-2">
                <span id="block-villas" className="text-sm font-medium">
                  Villas
                </span>
                {properties.length > 1 ? (
                  <button
                    type="button"
                    className="rounded-sm text-xs font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => setPropertyIds(allSelected ? [] : properties.map((p) => p._id))}
                  >
                    {allSelected ? "Clear" : "Select all"}
                  </button>
                ) : null}
              </div>
              <div className="grid max-h-40 gap-1 overflow-y-auto rounded-lg border border-border p-2">
                {properties.map((p) => (
                  <label key={p._id} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      className="size-4 accent-foreground"
                      checked={propertyIds.includes(p._id)}
                      onChange={(event) => toggleVilla(p._id, event.target.checked)}
                    />
                    {p.name}
                  </label>
                ))}
              </div>
              {propertyIds.length === 0 ? <p className="text-xs text-muted-foreground">Pick at least one villa.</p> : null}
            </div>
          )}
          <BookingRangePicker
            checkIn={dates.checkIn}
            checkOut={dates.checkOut}
            onChange={setDates}
            isDateDisabled={(date) => isDateInIsoList(date, otherBlockedSet)}
            unavailableDates={otherBlocked}
            helperText={
              propertyIds.length > 1
                ? "Pick the first blocked night, then the day the villas are free again. Conflicts are checked per villa."
                : "Pick the first blocked night, then the day the villa is free again."
            }
          />
          {conflicts ? (
            <p role="alert" className="text-sm text-destructive">These dates overlap a booking or another block.</p>
          ) : null}
          {multiPreviewArgs ? (
            <div className="grid gap-1 text-sm" aria-live="polite">
              <p className="font-medium">
                {preview === undefined ? "Checking each villa…" : `${blockableCount} of ${preview.length} villas can be blocked`}
              </p>
              {previewConflicts.length ? (
                <ul className="grid gap-1">
                  {previewConflicts.map((row) => (
                    <li key={row.propertyId} className="rounded-md border border-border px-2 py-1">
                      <span className="font-medium">{villaName(row.propertyId)}</span>
                      <span className="block text-xs text-destructive">{row.error}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
          <div className="grid gap-2">
            <Label htmlFor="block-reason">Reason</Label>
            <Input
              id="block-reason"
              value={reason}
              maxLength={200}
              placeholder="Owner stay, maintenance…"
              onChange={(event) => setReason(event.target.value)}
              required
            />
          </div>
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          <HistoryDisclosure hint={block ? undefined : "including removed blocks"}>
            <RecordHistoryPanel entityType="dateBlock" entityId={block?._id} title="Date block history" />
          </HistoryDisclosure>
          <DialogFooter className="gap-2">
            {block ? (
              <Button type="button" variant="ghost" className="text-destructive sm:me-auto" onClick={remove} disabled={busy}>
                Remove block
              </Button>
            ) : null}
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
              Close
            </Button>
            <Button
              type="submit"
              disabled={busy || propertyIds.length === 0 || !dates.checkIn || !dates.checkOut || !reason.trim() || conflicts || (propertyIds.length > 1 && !blockableCount)}
            >
              {busy ? <Spinner className="text-current" /> : null}
              {block
                ? "Save block"
                : propertyIds.length > 1
                  ? blockableCount === null
                    ? "Checking villas…"
                    : `Save ${blockableCount} ${blockableCount === 1 ? "block" : "blocks"}${previewConflicts.length ? ` · skip ${previewConflicts.length}` : ""}`
                  : "Block dates"}
            </Button>
          </DialogFooter>
          </fieldset>
        </form>
      </DialogContent>
    </Dialog>
  );
}
