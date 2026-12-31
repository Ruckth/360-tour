import { useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { api } from "convex/_generated/api";
import type { Doc, Id } from "convex/_generated/dataModel";
import { usesBed } from "convex/shared/beds";
import { addOnLink, hasRangedPrice } from "convex/shared/serviceAddOns";
import { useRef, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import { ServiceIntakeEditor } from "@/components/admin/IntakeProfileEditor";
import { useStaffAccess } from "@/components/admin/staff-access";
import { PhotoPickerButton } from "@/components/admin/PhotoPickerButton";
import { HistoryDisclosure, RecordHistoryPanel } from "@/components/admin/RecordHistoryPanel";
import { ServiceSuppliesEditor, useServiceSupplies } from "@/components/admin/ServiceSuppliesEditor";
import { ServiceOptionsEditor, useServiceOptions } from "@/components/admin/ServiceOptionsEditor";
import { CategoryRenameWarning, ServiceAddOnsExcerpt } from "@/components/admin/ServiceAddOnsNotes";
import { ServiceThumb } from "@/components/admin/ServicePhoto";
import { StaffAvatar } from "@/components/admin/StaffAvatar";
import { usePhotoDraft } from "@/components/admin/usePhotoDraft";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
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
import { Switch } from "@/components/ui/switch";
import { Spinner } from "@/components/ui/spinner";
import { errorText } from "@/shared/format/errors";

type Service = Doc<"services">;
type Staff = Doc<"staff">;

const refusalCode = (err: unknown) =>
  err instanceof ConvexError && err.data && typeof err.data === "object" && "code" in err.data ? err.data.code : null;

function slugify(value: string) {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  // Names with no Latin letters or digits (e.g. Thai-only) would give an empty slug.
  return slug || `service-${Math.random().toString(36).slice(2, 8).padEnd(6, "0")}`;
}

export function ServiceDialog({ service, latest, staff, onClose }: { service?: Service; latest?: Service; staff: Staff[]; onClose: () => void }) {
  const createService = useMutation(api.services.commands.createService.createService);
  const updateService = useMutation(api.services.commands.updateService.updateService);
  const upcoming = useQuery(api.services.admin.countUpcomingAppointments, service ? { serviceId: service._id } : "skip");
  const activeAddOns = useQuery(api.services.addOns.listAddOns, {});
  const usage = useQuery(api.services.admin.upcomingOptionUsage, service ? { serviceId: service._id } : "skip");
  const confirm = useConfirm();
  const access = useStaffAccess();
  const [intakeDirty, setIntakeDirty] = useState(false);
  // Only active staff can be assigned; archived ones already left the service.
  const activeStaffIds = new Set(staff.map((person) => person._id));
  const activeAssignments = (ids: Iterable<Id<"staff">>) => [...ids].filter((id) => activeStaffIds.has(id));
  const [staffIds, setStaffIds] = useState(() => new Set(activeAssignments(service?.staffIds ?? [])));
  const selectedStaffIds = activeAssignments(staffIds);
  const options = useServiceOptions(service);
  const supplies = useServiceSupplies(service?._id);
  const [name, setName] = useState(service?.name ?? "");
  const [category, setCategory] = useState(service?.category ?? "");
  const [description, setDescription] = useState(service?.description ?? "");
  const [bufferMin, setBufferMin] = useState(String(service?.bufferMin ?? 15));
  const [bed, setBed] = useState(!service || usesBed(service));
  // The version these edits are based on. Save sends only what differs from it; "Reload" moves
  // it to the latest, which fills in every field the admin hasn't changed.
  const [base, setBase] = useState(service);
  const [conflict, setConflict] = useState<false | "stale" | "unavailable">(false);
  const [notice, setNotice] = useState("");
  const saveButton = useRef<HTMLButtonElement>(null);
  const reloadButton = useRef<HTMLButtonElement>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const photo = usePhotoDraft(service?.imageUrl);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoError, setPhotoError] = useState("");
  const busy = saving || photoBusy;
  const currency = service?.currency ?? "THB";

  // Add-ons that would go with the service as edited: by its category or directly, never with a price range.
  // Blank or non-numeric fields are NaN, like the options editor, so they never count as 0.
  const draftOptions = options.rows.map((row) => ({
    durationMin: row.duration.trim() ? Number(row.duration) : NaN, price: 0, ...(row.rangedPrice ? { rangedPrice: row.rangedPrice } : {}),
  }));
  const draftBufferMin = bufferMin.trim() ? Number(bufferMin) : NaN;
  const draft = { _id: service?._id, name, category: category.trim(), bufferMin: draftBufferMin, durationMin: 0, price: 0, options: draftOptions };
  const draftRanged = hasRangedPrice(draft);
  const linkedAddOns = (activeAddOns ?? []).flatMap((addOn) => {
    const via = addOnLink(addOn, draft);
    return via ? [{ addOn, via }] : [];
  });
  const addOnMin = linkedAddOns.reduce((sum, { addOn }) => sum + addOn.durationMin, 0);
  const longestMin = Math.max(...draftOptions.map((option) => option.durationMin).filter(Number.isFinite));
  // Renaming the category drops the add-ons that reach this service only through the old one,
  // the one in the version these edits are based on (Reload moves it).
  const lostAddOns = base && draft.category && draft.category !== base.category
    ? (activeAddOns ?? []).filter((addOn) => addOnLink(addOn, { ...draft, category: base.category }) === "category" && !addOn.categories.includes(draft.category))
    : [];

  const baseStaffIds = new Set(activeAssignments(base?.staffIds ?? []));
  const staffChanged = selectedStaffIds.length !== baseStaffIds.size || selectedStaffIds.some((id) => !baseStaffIds.has(id));
  const needsStaff = selectedStaffIds.length === 0 && (!base || staffChanged);

  /** Which fields differ from the base; lengths, prices and the default count as one. */
  function changedFrom(version: Service) {
    return {
      name: name.trim() !== version.name,
      category: category.trim() !== version.category,
      description: description.trim() !== (version.description ?? ""),
      terms: !options.matches(version),
      bufferMin: Number(bufferMin) !== version.bufferMin,
      usesBed: bed !== usesBed(version),
      staffIds: staffChanged,
    };
  }

  const firstRow = options.rows[0];
  const edited = intakeDirty || photo.changed || supplies.payload !== undefined || (base
    ? Object.values(changedFrom(base)).some(Boolean)
    : Boolean(name.trim() || category.trim() || description.trim() || bufferMin !== "15" || !bed || staffIds.size
      || options.rows.length !== 1 || firstRow?.duration !== "60" || firstRow.price || firstRow.rangedPrice));
  const { confirmDiscard } = useUnsavedGuard(edited);
  const close = async () => { if (!busy && await confirmDiscard()) onClose(); };

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (needsStaff || intakeDirty) return;
    const terms = options.payload(Number(bufferMin), addOnMin);
    if (!terms || supplies.invalid) {
      event.currentTarget.querySelector<HTMLInputElement>("[aria-invalid=true]")?.focus();
      return;
    }
    const values = {
      name: name.trim(),
      category: category.trim(),
      description: description.trim(),
      bufferMin: Number(bufferMin),
      usesBed: bed,
      staffIds: selectedStaffIds,
    };
    // An edit sends only what this admin changed, so a save never undoes someone else's change.
    const changed = base && changedFrom(base);
    const fields: Partial<typeof values> = changed
      ? Object.fromEntries(Object.entries(values).filter(([key]) => changed[key as keyof typeof values]))
      : values;
    // A new default turnaround is for new bookings; booked appointments keep their own.
    if (
      base &&
      fields.bufferMin !== undefined &&
      !(await confirm({
        title: `Change the default turnaround from ${base.bufferMin} to ${fields.bufferMin} min?`,
        description: `Applies to new bookings only. ${
          upcoming === undefined
            ? "Upcoming appointments"
            : upcoming === 1
              ? "The 1 upcoming appointment"
              : `The ${upcoming} upcoming appointments`
        } keep their current turnaround; change one from its details on the calendar.`,
        confirmLabel: "Change default",
        cancelLabel: "Keep current default",
      }))
    ) {
      return;
    }
    setSaving(true);
    setError("");
    setNotice("");
    try {
      // Like the other field groups, supplies go only when edited, so a save never overwrites a newer list.
      const suppliesChange = supplies.payload ? { supplies: supplies.payload } : {};
      const save = (imageStorageId?: Id<"_storage"> | null) =>
        base
          ? updateService({ serviceId: base._id, ...suppliesChange, ...fields, ...(changed?.terms ? terms : {}), imageStorageId, expectedRevision: base.revision ?? 0 })
          : createService({ ...values, ...suppliesChange, ...terms, slug: slugify(values.name), currency, imageStorageId: imageStorageId ?? undefined });
      await photo.save(save);
      onClose();
    } catch (err) {
      if (refusalCode(err) === "STALE_ADJUSTMENT_REVISION") {
        flushSync(() => setConflict("stale"));
        reloadButton.current?.focus();
      }
      else setError(errorText(err, "Could not save."));
    } finally {
      setSaving(false);
    }
  }

  // Fields this admin changed keep their values; every other field takes the latest one.
  function reload() {
    if (!base || !latest || (latest.revision ?? 0) === (base.revision ?? 0)) {
      setConflict("unavailable");
      return;
    }
    const changed = changedFrom(base);
    if (!changed.name) setName(latest.name);
    if (!changed.category) setCategory(latest.category);
    if (!changed.description) setDescription(latest.description ?? "");
    if (!changed.terms) options.load(latest);
    if (!changed.bufferMin) setBufferMin(String(latest.bufferMin));
    if (!changed.usesBed) setBed(usesBed(latest));
    // Apply this admin's assignment changes to the live set, which may have lost archived staff.
    const refreshedStaffIds = new Set(activeAssignments(latest.staffIds));
    for (const id of baseStaffIds) {
      if (!staffIds.has(id)) refreshedStaffIds.delete(id);
    }
    for (const id of selectedStaffIds) {
      if (!baseStaffIds.has(id)) refreshedStaffIds.add(id);
    }
    setStaffIds(refreshedStaffIds);
    setBase(latest);
    setConflict(false);
    setNotice("Loaded the latest version. Your changes are kept.");
    saveButton.current?.focus();
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) void close(); }}>
      {/* Header and actions stay put; the fields scroll between them, so Save is always in reach. */}
      <DialogContent className="flex max-h-[90dvh] flex-col overflow-hidden sm:max-w-lg lg:max-w-[min(64rem,calc(100%-2rem))]">
        <DialogHeader>
          <DialogTitle>{service ? `Edit ${service.name}` : "Add service"}</DialogTitle>
          <DialogDescription>Turnaround is cleanup or travel time after the service. The staff member stays blocked for it.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="flex min-h-0 min-w-0 flex-col gap-3">
          {/* From a computer's width: what it is and what it costs on the left, how it is delivered on the right. */}
          <div className="-mx-1 grid min-h-0 gap-4 overflow-y-auto px-1 pb-1 lg:grid-cols-2 lg:gap-x-8">
            <div className="grid min-w-0 content-start gap-4">
              <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_160px]">
                <div className="grid gap-2">
                  <Label htmlFor="sv-name">Name</Label>
                  <Input id="sv-name" name="name" value={name} onChange={(event) => setName(event.target.value)} required />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="sv-category">Category</Label>
                  <Input id="sv-category" name="category" value={category} onChange={(event) => setCategory(event.target.value)} placeholder="Wellness" required />
                </div>
              </div>
              {base && lostAddOns.length ? (
                <CategoryRenameWarning serviceName={name.trim()} from={base.category} to={draft.category} lost={lostAddOns} onKeep={() => setCategory(base.category)} />
              ) : null}
              <div className="grid gap-2">
                <Label htmlFor="sv-description">Description</Label>
                <Input id="sv-description" name="description" value={description} onChange={(event) => setDescription(event.target.value)} />
              </div>
              <div className="grid justify-items-start gap-2">
                <p className="text-sm font-medium">Photo (optional)</p>
                <PhotoPickerButton
                  label
                  shape="rounded-lg"
                  photoUrl={photo.url}
                  name={service?.name ?? ""}
                  unnamed="new service"
                  thumb={<ServiceThumb service={{ name: service?.name ?? "", category: service?.category ?? "", imageUrl: photo.url }} className="size-14" />}
                  title={service ? `${service.name} photo` : "Service photo"}
                  description="Shown in the service picker when booking. Tap it there to see it large."
                  disabled={saving}
                  onPhoto={photo.choose}
                  onRemove={photo.remove}
                  onError={setPhotoError}
                  onBusyChange={setPhotoBusy}
                />
                {photoError ? (
                  <p role="alert" className="text-sm text-destructive">{photoError}</p>
                ) : photo.changed ? (
                  <p className="text-xs text-muted-foreground">
                    {photo.removing ? "The photo is removed when you save." : "The new photo is saved when you save."}
                  </p>
                ) : null}
              </div>
              <ServiceOptionsEditor state={options} bufferMin={Number(bufferMin)} addOnMin={addOnMin} currency={currency} serviceName={name} usage={usage} />
            </div>
            <div className="grid min-w-0 content-start gap-4 lg:border-s lg:border-border lg:ps-8">
              <div className="grid gap-2 max-w-40">
                <Label htmlFor="sv-buffer">Turnaround (min)</Label>
                <Input id="sv-buffer" name="bufferMin" type="number" min={0} step={5} value={bufferMin} onChange={(event) => setBufferMin(event.target.value)} required />
              </div>
              <label className="flex min-h-11 items-center justify-between gap-4">
                <span className="grid gap-1">
                  <span id="sv-bed" className="text-sm font-medium">Uses a bed</span>
                  <span id="sv-bed-hint" className="text-xs text-muted-foreground">Off for a foot massage, or one in the villa.</span>
                </span>
                <Switch checked={bed} onCheckedChange={setBed} aria-labelledby="sv-bed" aria-describedby="sv-bed-hint" />
              </label>
              {/* A new service shows it once it would take add-ons, so their minutes in the one-day check make sense. */}
              {(service || linkedAddOns.length > 0) && !draftRanged ? (
                <ServiceAddOnsExcerpt linked={linkedAddOns} loading={activeAddOns === undefined} category={draft.category} longestMin={longestMin} bufferMin={draftBufferMin} />
              ) : null}
              <fieldset>
                <legend className="mb-2 text-sm font-medium">Who can perform it</legend>
                <div className="grid gap-1 sm:grid-cols-2">
                  {staff.map((person) => (
                    <label key={person._id} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-muted">
                      <input
                        type="checkbox"
                        className="size-4 accent-foreground"
                        checked={staffIds.has(person._id)}
                        onChange={(event) =>
                          setStaffIds((current) => {
                            const next = new Set(current);
                            if (event.target.checked) next.add(person._id);
                            else next.delete(person._id);
                            return next;
                          })
                        }
                      />
                      <StaffAvatar staff={person} className="size-6" />
                      <span className="truncate">{person.name}</span>
                      <span className="truncate text-xs text-muted-foreground">{person.role}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
              <ServiceSuppliesEditor supplies={supplies} disabled={busy} />
              {service?.status === "active" && access.capabilities.manageTeam ? (
                <ServiceIntakeEditor serviceId={service._id} onDirtyChange={setIntakeDirty} />
              ) : null}
              {service ? <HistoryDisclosure>
                <RecordHistoryPanel entityType="service" entityId={service._id} title={`${service.name} history`} />
              </HistoryDisclosure> : null}
              {selectedStaffIds.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  {needsStaff ? "Pick at least one person to save." : "Assign a staff member to make this service bookable."}
                </p>
              ) : null}
            </div>
          </div>
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          {conflict ? (
            <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-destructive/50 bg-destructive/10 px-3 py-2 text-sm text-foreground">
              {conflict === "stale"
                ? "Someone else changed this service."
                : "Someone else changed this service, and the latest version hasn't loaded yet. Try again in a moment, or close without saving."}
              <Button ref={reloadButton} type="button" size="sm" variant="outline" onClick={reload}>
                Reload &amp; keep my edits
              </Button>
            </div>
          ) : notice ? (
            <p role="status" className="text-sm text-muted-foreground">{notice}</p>
          ) : null}
          {intakeDirty ? <p className="text-xs text-muted-foreground">Save or cancel guest details before saving the service.</p> : null}
          <DialogFooter className="shrink-0 flex-row justify-end border-t border-border pt-3">
            <Button type="button" variant="outline" onClick={() => void close()} disabled={busy}>
              Cancel
            </Button>
            <Button ref={saveButton} type="submit" disabled={busy || needsStaff || intakeDirty}>
              {saving ? <Spinner className="text-current" /> : null}
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
