import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { labKey, readNumber, USE_A_DOT, veryDifferent } from "convex/shared/healthResults";
import { resortTodayIso } from "convex/shared/time";
import { useMutation } from "convex/react";
import { Trash2 } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { useUploadCustomerFile } from "../files/upload";
import { onVisit, useBookingMoved } from "../page/booking-moved";
import { useOperationKey } from "../use-operation-key";
import { day, errorText, Kept, shownValue, type HealthData, type HealthResult } from "./ui/common";
import type { EntryVisit } from "./HealthEntry";
import { lockedWhile } from "../locked";

type Row = { label: string; value: string; unit: string; low: string; high: string };
const empty = (): Row => ({ label: "", value: "", unit: "", low: "", high: "" });
const asNumber = (text: string) => {
  const number = readNumber(text);
  return typeof number === "number" ? number : null;
};
/** A comma that isn't a thousands separator, alone or beside a sign or words. */
const badComma = (text: string) => readNumber(text) === "comma" || readNumber(text) === null && /\d,(?!\d{3}(?!\d))\d/.test(text);
const FIELDS = [["label", "Test"], ["value", "Result"], ["unit", "Unit"], ["low", "Lab range from"], ["high", "Lab range to"]] as const;

/** A blood test as the lab printed it: each test with its result and the range on the paper. */
export default function LabForm({ customerId, visit, data, replaces, onDone, onCancel }: {
  customerId: Id<"customers">; visit: EntryVisit; data?: HealthData; replaces?: HealthResult; onDone: () => void; onCancel: () => void;
}) {
  const bookingMoved = useBookingMoved();
  const save = useMutation(api.visits.health.saveResult);
  const older = data?.results.filter((result) => result.kind === "lab" && result.id !== replaces?.id) ?? [];
  const last = (label: string, unit: string) => {
    for (const result of older) {
      const row = result.values.find((item) => item.key === labKey(label, unit));
      if (row) return { value: row.value, date: result.date };
    }
    return null;
  };
  const [rows, setRows] = useState<Row[]>(() => {
    if (replaces) return replaces.values.map((row) => ({ label: row.label, value: String(row.value), unit: row.unit, low: row.low === undefined ? "" : String(row.low), high: row.high === undefined ? "" : String(row.high) }));
    // The same tests as last time; the lab's ranges are typed from this paper.
    const before = older[0]?.values.map((row) => ({ ...empty(), label: row.label, unit: row.unit }));
    return before?.length ? before : [empty()];
  });
  const [date, setDate] = useState(replaces?.date ?? resortTodayIso());
  const [paper, setPaper] = useState<File | null>(null);
  /** A correction keeps the paper of the result it corrects, unless a new one is chosen or it is let go. */
  const [keepPaper, setKeepPaper] = useState(true);
  const upload = useUploadCustomerFile();
  const [asked, setAsked] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const key = useOperationKey();
  useUnsavedGuard(dirty);

  const change = (index: number, field: keyof Row, value: string) => {
    setRows((current) => current.map((row, at) => at === index ? { ...row, [field]: value } : row));
    setDirty(true);
    setError("");
  };
  const odd = rows.filter((row) => {
    const value = asNumber(row.value), before = row.label && last(row.label, row.unit);
    return value !== null && before && typeof before.value === "number" && veryDifferent(labKey(row.label, row.unit), value, before.value);
  });

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const filled = rows.filter((row) => row.value.trim());
    if (!filled.length) return setError("Fill in at least one result.");
    if (filled.some((row) => !row.label.trim())) return setError("Each result needs the name of the test.");
    if (filled.some((row) => [row.value, row.low, row.high].some(badComma))) return setError(USE_A_DOT);
    if (filled.some((row) => [row.low, row.high].some((text) => text.trim() && asNumber(text) === null))) return setError("The lab’s range takes numbers only.");
    const question = odd.map((row) => `${row.label}:${row.value}`).join();
    if (odd.length && asked !== question) return setAsked(question);
    setBusy(true);
    setError("");
    try {
      const fileId = paper ? await upload({ customerId, source: paper, purpose: { kind: "lab", area: "health", ...onVisit(visit) } })
        : keepPaper ? replaces?.fileId : null;
      const sent = {
        customerId, ...onVisit(visit), kind: "lab" as const, date, source: "lab_report" as const,
        values: filled.map((row) => ({
          key: "", label: row.label, unit: row.unit, value: asNumber(row.value) ?? row.value,
          ...(row.low.trim() ? { low: asNumber(row.low)! } : {}), ...(row.high.trim() ? { high: asNumber(row.high)! } : {}),
        })),
        ...(fileId ? { fileId } : {}), ...(replaces ? { replaces: replaces.id } : {}),
      };
      await save({ ...sent, operationKey: key(sent) });
      setDirty(false);
      onDone();
    } catch (failure) {
      bookingMoved(failure);
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form noValidate {...lockedWhile(busy)} onSubmit={(event) => void submit(event)} className="grid min-w-0 gap-3" aria-label="Blood test">
      {rows.map((row, index) => {
        const before = row.label ? last(row.label, row.unit) : null;
        return (
          <fieldset key={index} className="grid min-w-0 grid-cols-2 gap-2 border-b border-border pb-3 sm:grid-cols-[repeat(5,minmax(0,1fr))_auto]">
            <legend className="sr-only">Test {index + 1}</legend>
            {FIELDS.map(([field, label]) => (
              <label key={field} className={field === "label" ? "col-span-2 grid gap-1 text-xs font-medium sm:col-span-1" : "grid gap-1 text-xs font-medium"}>
                {label}
                <Input autoComplete="off" inputMode={field === "low" || field === "high" ? "decimal" : undefined} value={row[field]} onChange={(event) => change(index, field, event.target.value)} />
                {field === "value" && before ? <span className="font-normal text-muted-foreground">Last {shownValue(before.value)}, {day(before.date)}</span> : null}
              </label>
            ))}
            <Button type="button" variant="ghost" size="icon" className="self-end" aria-label={`Remove test ${index + 1}`} onClick={() => { setRows((current) => current.length > 1 ? current.filter((_, at) => at !== index) : [empty()]); setDirty(true); }}>
              <Trash2 aria-hidden className="size-4" />
            </Button>
          </fieldset>
        );
      })}
      <Button type="button" variant="ghost" size="sm" className="-ml-3 justify-self-start" onClick={() => setRows((current) => [...current, empty()])}>Add a test</Button>
      <div className="flex flex-wrap gap-3">
        <label className="grid max-w-48 gap-1 text-sm font-medium">Date on the report
          <Input type="date" value={date} max={resortTodayIso()} onChange={(event) => { setDate(event.target.value); setDirty(true); }} />
        </label>
        <label className="grid min-w-0 gap-1 text-sm font-medium">Lab paper (optional)
          <Input type="file" accept="image/jpeg,image/png,image/webp,application/pdf" onChange={(event) => { setPaper(event.target.files?.[0] ?? null); setDirty(true); }} />
        </label>
      </div>
      {replaces?.fileId && !paper ? (
        <label className="flex min-h-11 items-center gap-3 text-sm">
          <input type="checkbox" className="size-5" checked={keepPaper} onChange={(event) => { setKeepPaper(event.target.checked); setDirty(true); }} />
          Keep the paper with this result
        </label>
      ) : null}
      <Kept rows={rows.filter((row) => row.value.trim() && ![row.value, row.low, row.high].some(badComma)).map((row) => {
        const low = asNumber(row.low), high = asNumber(row.high);
        const range = low !== null && high !== null ? `, lab range ${low}–${high}` : low !== null ? `, lab range from ${low}` : high !== null ? `, lab range up to ${high}` : ", no range";
        return `${row.label.trim() || "(no name)"}: ${asNumber(row.value) ?? row.value.trim()}${row.unit.trim() ? ` ${row.unit.trim()}` : ""}${range}`;
      })} />
      {asked && odd.length ? <p role="alert" className="text-sm font-medium">Very different from last time: {odd.map((row) => `${row.label} ${row.value}`).join("; ")}. Check the typing, then save again.</p> : null}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy}>{replaces ? "Save correction" : "Save blood test"}</Button>
        <Button type="button" variant="ghost" disabled={busy} onClick={() => { setDirty(false); onCancel(); }}>Cancel</Button>
      </div>
    </form>
  );
}
