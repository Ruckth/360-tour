import { SelectField } from "@/components/ui/select-field";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import { applicableIntakeFields, type IntakeAnswers, type IntakeField } from "convex/shared/intakeRules";
import { UserRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { staffDateTime } from "@/shared/format/dates";
import { cn } from "@/lib/utils";

import GuestDocumentScan from "./GuestDocumentScan";

type Target = FunctionArgs<typeof api.bookings.occupantRegistration.roster>;
type Roster = NonNullable<FunctionReturnType<typeof api.bookings.occupantRegistration.roster>>;
type Guest = Roster["guests"][number];
type OpenRegistration = FunctionReturnType<typeof api.bookings.occupantRegistration.openForEdit>;
type OccupantTarget = Target & { occupantId: Guest["id"] };
type Reason = FunctionArgs<typeof api.bookings.occupantRegistration.removeGuest>["reason"];

function registrationError(failure: unknown, fallback: string) {
  if (typeof failure !== "object" || failure === null || !("data" in failure)) return fallback;
  const data = failure.data;
  if (typeof data === "string") return data;
  if (typeof data === "object" && data !== null && "message" in data && typeof data.message === "string") return data.message;
  return fallback;
}

/** Person marks drawn at most; the words beside them always say the number. */
const MOST_MARKS = 12;
const STATUS = { pending: "Pending", registered: "Registered", expired: "Details expired" };
const REASONS: { value: Reason; label: string }[] = [
  { value: "duplicate", label: "Duplicate guest" },
  { value: "did_not_stay", label: "Guest did not stay" },
  { value: "wrong_villa", label: "Wrong villa or stay" },
  { value: "headcount_changed", label: "Headcount correction" },
];

type RosterProps = {
  target: Target;
  villa: string;
  reference: string;
  /** For a page that draws the roster inside its own box. */
  className?: string;
  /** Typed but unconfirmed details, for a page that guards leaving. */
  onDirtyChange?: (dirty: boolean) => void;
};

export function StayingGuests(props: RosterProps) {
  const roster = useQuery(api.bookings.occupantRegistration.roster, props.target);
  return roster ? <GuestRoster key={[props.target.propertyId, props.target.bookingId, roster.canEdit].join(":")} {...props} roster={roster} /> : null;
}

const freeNumber = (guests: { number: number }[]) => {
  let number = 1;
  while (guests.some(guest => guest.number === number)) number += 1;
  return number;
};

/** The guests on the register, and an empty row for everybody else the booking is for, while guests can be added. */
export function registerRows({ guests, expected, canAdd }: Pick<Roster, "guests" | "expected" | "canAdd">) {
  const rows: { number: number; guest: Guest | null }[] = guests.map(guest => ({ number: guest.number, guest }));
  while (canAdd && rows.length < expected) rows.push({ number: freeNumber(rows), guest: null });
  return rows.sort((a, b) => a.number - b.number);
}

/** "2 of 4 registered", and the same as small person marks. */
function RegisterCount({ registered, expected, rows }: { registered: number; expected: number; rows: number }) {
  if (!expected) return null;
  return (
    <p className="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground tabular-nums" aria-live="polite">
      {registered > expected ? `${registered} registered, booked for ${expected}` : `${registered} of ${expected} registered`}
      <span aria-hidden className="flex gap-0.5" data-testid="register-marks">
        {Array.from({ length: Math.min(Math.max(expected, rows), MOST_MARKS) }, (_, index) => <UserRound key={index} data-on={index < registered || undefined} className={cn("size-4", index < registered ? "fill-current text-foreground" : "text-muted-foreground/60")} />)}
      </span>
    </p>
  );
}

function GuestRoster({ target, villa, reference, roster, className, onDirtyChange }: RosterProps & { roster: Roster }) {
  const addGuest = useMutation(api.bookings.occupantRegistration.addGuest);
  const openForEdit = useMutation(api.bookings.occupantRegistration.openForEdit);
  /** One request for each row, so a second tap after a lost answer finds the guest already added. */
  const addRequests = useRef(new Map<number, string>());
  const readAttempt = useRef(0);
  const returnFocus = useRef<HTMLElement | null>(null);
  const headingId = useId();
  const section = useRef<HTMLHeadingElement>(null);
  const dialogTitle = useRef<HTMLHeadingElement>(null);
  const [adding, setAdding] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);
  const [read, setRead] = useState<{ data: OpenRegistration } | { error: string } | null>(null);
  const [selection, setSelection] = useState<{ kind: "edit" | "remove"; guest: Guest } | null>(null);

  /** Adds the guest of one row. The server refuses a number another desk has just taken. */
  async function add(number: number) {
    setAdding(number);
    setError("");
    const requestId = addRequests.current.get(number) ?? crypto.randomUUID();
    addRequests.current.set(number, requestId);
    try {
      const id = await addGuest({ ...target, requestId, number });
      addRequests.current.delete(number);
      return id;
    } catch (failure) {
      setError(registrationError(failure, "Couldn’t add the guest. Try again."));
      return null;
    } finally {
      setAdding(null);
    }
  }

  /** An empty row: one tap adds the guest and opens their form. */
  async function start(number: number, trigger: HTMLElement) {
    const id = await add(number);
    if (id) select("edit", { id, number, revision: 0, status: "pending", maskedDocument: null }, trigger);
  }

  async function load(guest: Guest) {
    const attempt = ++readAttempt.current;
    setRead(null);
    try {
      const data = await openForEdit({ ...target, occupantId: guest.id });
      if (readAttempt.current === attempt) setRead({ data });
    } catch (failure) {
      if (readAttempt.current === attempt) {
        setRead({ error: registrationError(failure, "Couldn’t open this guest. Try again.") });
      }
    }
  }

  function select(kind: "edit" | "remove", guest: Guest, trigger: HTMLElement) {
    returnFocus.current = trigger;
    setSelection({ kind, guest });
    if (kind === "edit") void load(guest);
  }

  function close() {
    readAttempt.current += 1;
    setRead(null);
    setSelection(null);
  }

  const editAllowed = selection?.kind === "edit" && roster.canEdit &&
    roster.guests.some(guest => guest.id === selection.guest.id && guest.status !== "expired");

  const rows = registerRows(roster);
  const registered = roster.guests.filter(guest => guest.status !== "pending").length;

  return (
    <Card className={cn("grid gap-2 p-3 shadow-none sm:p-4", className)}>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <h3 id={headingId} ref={section} tabIndex={-1} className="text-sm font-semibold">Staying guests</h3>
        <RegisterCount registered={registered} expected={roster.expected} rows={rows.length} />
      </div>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      {rows.length === 0 ? <p className="text-sm text-muted-foreground">No staying guests added.</p> : <ul aria-labelledby={headingId} className="grid divide-y divide-border">
        {rows.map(({ number, guest }) => (
          <li key={number} className="flex items-center justify-between gap-2 py-1.5">
            <div className="min-w-0 text-sm">
              <p className={cn("font-medium", !guest && "text-muted-foreground")}>Guest {number}</p>
              {guest ? <p className="flex flex-wrap items-baseline gap-x-1.5 text-xs text-muted-foreground">
                <span>{STATUS[guest.status]}</span>
                {guest.maskedDocument ? <span>Document {guest.maskedDocument}</span> : null}
              </p> : null}
            </div>
            <div className="flex shrink-0 gap-1">
              {guest ? <Button size="sm" variant="ghost" className="order-last text-muted-foreground max-md:min-h-11 max-md:min-w-11 max-md:px-2.5" aria-label={"Remove Guest " + number} onClick={event => select("remove", guest, event.currentTarget)}>Remove</Button> : null}
              {!guest || roster.canEdit && guest.status !== "expired" ? <Button
                size="sm" variant="ghost" className="max-md:min-h-11 max-md:min-w-11 max-md:px-2.5" aria-label={(guest?.status === "registered" ? "Edit registration for Guest " : "Register Guest ") + number}
                disabled={!guest && adding !== null} aria-busy={adding === number || undefined}
                onClick={event => { if (guest) select("edit", guest, event.currentTarget); else void start(number, event.currentTarget); }}
              >{guest?.status === "registered" ? <span>Edit<span className="hidden md:inline"> registration</span></span> : "Register"}</Button> : null}
            </div>
          </li>
        ))}
      </ul>}
      {/* More guests than the booking is for. */}
      {roster.canAdd && rows.every(row => row.guest) ? <Button size="sm" variant="ghost" className="-ml-2.5 justify-self-start max-md:min-h-11" disabled={adding !== null} onClick={() => void add(freeNumber(roster.guests))}>{adding !== null ? "Adding guest…" : "Add staying guest"}</Button> : null}
      <Dialog open={selection !== null} onOpenChange={open => { if (!open && !working) close(); }}>
        {selection ? <DialogContent
          className="max-md:gap-3 max-md:px-4 max-md:pt-4 max-md:pb-[max(1rem,env(safe-area-inset-bottom))] max-md:[&>[data-slot=dialog-close]]:size-11"
          onOpenAutoFocus={event => {
            event.preventDefault();
            dialogTitle.current?.focus();
          }}
          onCloseAutoFocus={event => {
            event.preventDefault();
            (returnFocus.current?.isConnected ? returnFocus.current : section.current)?.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle asChild>
              <h2 ref={dialogTitle} tabIndex={-1} className="outline-none">
                {selection.kind === "edit" ? "Guest registration" : "Remove staying guest"}
              </h2>
            </DialogTitle>
            <DialogDescription>{villa} · {reference} · Guest {selection.guest.number}</DialogDescription>
          </DialogHeader>
          {selection.kind === "remove" ? (
            <RemoveGuestForm target={{ ...target, occupantId: selection.guest.id }} guest={selection.guest} onClose={close} onWorkingChange={setWorking} />
          ) : !editAllowed ? (
            <p role="status" className="text-sm text-muted-foreground">This registration is no longer available.</p>
          ) : read && "data" in read ? (
            <RegistrationForm
              target={{ ...target, occupantId: selection.guest.id }}
              guestContext={`${villa} · ${reference} · Guest ${selection.guest.number}`}
              initial={read.data} onClose={close} onWorkingChange={setWorking}
              scannerDocuments={roster.guests.some(guest => guest.id === selection.guest.id && guest.status === "pending")
                ? read.data.scannerDocuments.filter(document => roster.scannerDocuments.includes(document)) : []}
              onReload={() => void load(selection.guest)}
              onDirtyChange={onDirtyChange}
            />
          ) : (
            <>
              {read ? <p role="alert" className="text-sm text-destructive">{read.error}</p> :
                <p role="status" className="text-sm text-muted-foreground">Opening registration…</p>}
              <DialogFooter className="flex-row flex-wrap justify-end [&>button]:max-md:min-h-11">
                <Button variant="outline" onClick={close}>Cancel</Button>
                {read ? <Button onClick={() => void load(selection.guest)}>Try again</Button> : null}
              </DialogFooter>
            </>
          )}
        </DialogContent> : null}
      </Dialog>
    </Card>
  );
}

type EditorProps = {
  target: OccupantTarget;
  onClose: () => void;
  onWorkingChange: (working: boolean) => void;
};

function RemoveGuestForm({ target, guest, onClose, onWorkingChange }: EditorProps & { guest: Guest }) {
  const removeGuest = useMutation(api.bookings.occupantRegistration.removeGuest);
  const [reason, setReason] = useState<Reason | "">("");
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const requestId = useRef<string | null>(null);
  const id = useId();

  async function remove(event: FormEvent) {
    event.preventDefault();
    if (!reason || working) return;
    setWorking(true);
    onWorkingChange(true);
    setError("");
    requestId.current ??= crypto.randomUUID();
    try {
      await removeGuest({ ...target, expectedRevision: guest.revision, requestId: requestId.current, reason });
      onClose();
    } catch (failure) {
      setError(registrationError(failure, "Couldn’t remove this guest. Review the roster and try again."));
    } finally {
      setWorking(false);
      onWorkingChange(false);
    }
  }

  return (
    <form className="grid gap-4" onSubmit={remove}>
      <p className="text-sm text-muted-foreground">This removes the guest from the roster. Saved details expire on their existing retention schedule.</p>
      <div className="grid gap-2">
        <Label htmlFor={id}>Correction reason</Label>
        <SelectField id={id} required value={reason} disabled={working} className="min-h-11"
          onValueChange={chosen => {
            requestId.current = null;
            setReason(REASONS.find(item => item.value === chosen)?.value ?? "");
          }}
          options={[{ value: "", label: "Choose a reason" }, ...REASONS]}
        />
      </div>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <DialogFooter className="flex-row flex-wrap justify-end [&>button]:max-md:min-h-11">
        <Button type="button" variant="outline" disabled={working} onClick={onClose}>Cancel</Button>
        <Button variant="destructive" disabled={working || !reason}>{working ? "Removing…" : "Remove guest"}</Button>
      </DialogFooter>
    </form>
  );
}

function RegistrationForm({ target, initial, onClose, onReload, onWorkingChange, scannerDocuments, guestContext, onDirtyChange }: EditorProps & {
  onDirtyChange?: (dirty: boolean) => void;
  initial: OpenRegistration;
  scannerDocuments: string[];
  guestContext: string;
  onReload: () => void;
}) {
  const form = useRef<HTMLFormElement>(null);
  const confirmRegistration = useMutation(api.bookings.occupantRegistration.confirmRegistration);
  const recordScanMetric = useMutation(api.settings.guestDocumentScanStats.record);
  const [draft, setDraft] = useState<Partial<IntakeAnswers>>(initial.answers);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const requestId = useRef<string | null>(null);
  const values = Object.fromEntries(Object.entries(draft).flatMap(([key, value]) => value !== undefined && value !== "" ? [[key, value] as const] : []));
  const fields = applicableIntakeFields(initial.fields, "arrival", "registration", values);
  const guestKey = target.bookingId + ":" + target.occupantId;
  const canKeepNumber = initial.hasSavedDocumentNumber && values.documentType === initial.answers.documentType;
  const dirty = JSON.stringify(values) !== JSON.stringify(initial.answers);
  useEffect(() => { onDirtyChange?.(dirty); return () => onDirtyChange?.(false); }, [dirty, onDirtyChange]);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving || conflict) return;
    const answers = Object.fromEntries(fields.flatMap(({ key }) => Object.hasOwn(values, key) ? [[key, values[key]] as const] : []));
    requestId.current ??= crypto.randomUUID();
    setSaving(true);
    onWorkingChange(true);
    setError("");
    try {
      await confirmRegistration({
        ...target, expectedRevision: initial.revision, profileRevision: initial.profileRevision, requestId: requestId.current, answers,
      });
      onClose();
    } catch (failure) {
      const data = typeof failure === "object" && failure !== null && "data" in failure ? failure.data : null;
      setConflict(typeof data === "object" && data !== null && "code" in data && data.code === "REGISTRATION_CONFLICT");
      setError(registrationError(failure, "Couldn’t confirm registration. Try again."));
    } finally {
      setSaving(false);
      onWorkingChange(false);
    }
  }

  function update(values: Partial<IntakeAnswers>) {
    requestId.current = null;
    setDraft(previous => {
      const changedDocumentType = Object.hasOwn(values, "documentType") && values.documentType !== previous.documentType;
      const next = changedDocumentType ? { ...previous, documentNumber: undefined } : previous;
      return { ...next, ...values };
    });
  }

  return (
    <form ref={form} className="grid min-w-0 gap-3 md:gap-4" onSubmit={save}>
      <div className="grid gap-1 text-sm text-muted-foreground">
        <p>{initial.notice}</p>
        {initial.purgeAt ? <p>Saved details expire {staffDateTime(initial.purgeAt)}.</p> :
          <p>Retention period · {initial.retentionDays} {initial.retentionDays === 1 ? "day" : "days"}</p>}
      </div>
      {initial.purgeAt === null && !initial.hasSavedDocumentNumber && scannerDocuments.length > 0 && !saving && !conflict ? <GuestDocumentScan
        key={guestKey + scannerDocuments.join(',')} guestKey={guestKey} guestContext={guestContext} documents={scannerDocuments} fields={fields} values={values} onApply={update}
        focusManualField={() => {
          const controls = form.current?.querySelectorAll<HTMLInputElement | HTMLButtonElement>('fieldset input:not([aria-hidden="true"]), fieldset button[role="combobox"]');
          const field = Array.from(controls ?? []).find(control => !control.disabled && !control.value);
          field?.focus();
          return Boolean(field);
        }}
        onMetric={(document, device, event) => {
          // Metrics are best effort and carry no registration identifiers or field values.
          void recordScanMetric({ propertyId: target.propertyId, document, device, event }).catch(() => {});
        }}
      /> : null}
      <fieldset disabled={saving || conflict} className="grid min-w-0 gap-3">
        {fields.map(field => {
          const savedNumber = field.key === "documentNumber" && canKeepNumber;
          return (
            <RegistrationField key={field.key} field={savedNumber ? { ...field, required: false } : field}
              value={draft[field.key]} onChange={value => update({ [field.key]: value })}
              placeholder={savedNumber ? "Leave blank to keep the saved number" : undefined}
              after={savedNumber ? <SavedDocumentNumber target={target} revision={initial.revision} /> : null} />
          );
        })}
      </fieldset>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <DialogFooter className="flex-row flex-wrap justify-end [&>button]:max-md:min-h-11">
        <Button type="button" variant="outline" disabled={saving} onClick={onClose}>Cancel</Button>
        {conflict ? <Button type="button" onClick={onReload}>Review current registration</Button> :
          <Button disabled={saving}>{saving ? "Confirming…" : "Confirm registration"}</Button>}
      </DialogFooter>
    </form>
  );
}

function SavedDocumentNumber({ target, revision }: { target: OccupantTarget; revision: number }) {
  const reveal = useMutation(api.bookings.occupantRegistration.revealDocumentNumber);
  const [number, setNumber] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  async function verifyOriginal() {
    setLoading(true);
    setError("");
    try {
      setNumber(await reveal({ ...target, expectedRevision: revision, purpose: "verify_original" }));
    } catch (failure) {
      setError(registrationError(failure, "Couldn’t reveal the saved number. Reopen this registration to review."));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <span aria-live="polite">Saved number {number ?? "••••"}</span>
      {number ? <Button type="button" size="sm" variant="ghost" className="max-md:min-h-11" onClick={() => setNumber(undefined)}>Hide number</Button> :
        <Button type="button" size="sm" variant="outline" className="max-md:min-h-11" disabled={loading} onClick={() => void verifyOriginal()}>
          {loading ? "Revealing…" : "Reveal to verify original"}
        </Button>}
      {error ? <p role="alert" className="basis-full text-destructive">{error}</p> : null}
    </div>
  );
}

const CHOICE_LABELS = new Map([["thaiId", "Thai ID"], ["passport", "Passport"]]);

function RegistrationField({ field, value, onChange, placeholder, after }: {
  field: IntakeField;
  value: IntakeAnswers[string] | undefined;
  onChange: (value: IntakeAnswers[string] | undefined) => void;
  placeholder?: string;
  after?: ReactNode;
}) {
  const id = useId();
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{field.label}{field.required ? " *" : ""}</Label>
      {field.type === "choice" || field.type === "boolean" ? (
        <SelectField id={id} autoComplete="off" required={field.required} value={value === undefined ? "" : String(value)}
          onValueChange={chosen => onChange(chosen === "" ? undefined : field.type === "boolean" ? chosen === "true" : chosen)}
          className="min-h-11"
          options={[
            { value: "", label: "Choose…" },
            ...(field.type === "boolean" ? [{ value: "true", label: "Yes" }, { value: "false", label: "No" }] :
              (field.choices ?? []).map(choice => ({ value: choice, label: CHOICE_LABELS.get(choice) ?? choice }))),
          ]}
        />
      ) : (
        <Input id={id} className="max-md:min-h-11" placeholder={placeholder} autoComplete="off" spellCheck={false} required={field.required} maxLength={300}
          type={field.type === "count" ? "number" : field.type} min={field.type === "count" ? 1 : undefined}
          value={typeof value === "string" || typeof value === "number" ? value : ""}
          onChange={event => onChange(event.target.value === "" ? undefined : field.type === "count" ? event.target.valueAsNumber : event.target.value)} />
      )}
      {after}
    </div>
  );
}
