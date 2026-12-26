import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { metricsOf, readNumber, USE_A_DOT, veryDifferent } from "convex/shared/healthResults";
import { resortTodayIso } from "convex/shared/time";
import { useMutation } from "convex/react";
import { Suspense, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { useUploadCustomerFile } from "../files/upload";
import { onVisit, useBookingMoved } from "../page/booking-moved";
import { useOperationKey } from "../use-operation-key";
import { day, errorText, Kept, number, type HealthData, type HealthResult } from "./ui/common";
import type { EntryVisit } from "./HealthEntry";
import { lazyPart } from "../load/lazy-part";
import { lockedWhile } from "../locked";

const ScanPhoto = lazyPart(() => import("./ScanPhoto"));

type Props = {
  kind: "vitals" | "scan";
  customerId: Id<"customers">;
  visit: EntryVisit;
  /** The customer, for staff to check a printout is theirs. */
  firstName: string;
  /** Older results, only for someone who may see them; without them there is no "last" beside a box. */
  data?: HealthData;
  /** The result being put right; saving keeps it and adds the corrected one. */
  replaces?: HealthResult;
  onDone: () => void;
  onCancel: () => void;
};

const read = (text: string) => {
  const number = readNumber(text);
  return typeof number === "number" ? number : null;
};

/** Vital signs or a body scan: one box per number, the last one beside it, and one question when a number looks mistyped. */
export default function MeasureForm({ kind, customerId, visit, firstName, data, replaces, onDone, onCancel }: Props) {
  const bookingMoved = useBookingMoved();
  const save = useMutation(api.visits.health.saveResult);
  const metrics = metricsOf(kind);
  const older = data?.results.filter((result) => result.kind === kind && result.id !== replaces?.id) ?? [];
  const last = (key: string) => {
    for (const result of older) {
      const value = result.values.find((row) => row.key === key)?.value;
      if (typeof value === "number") return { value, date: result.date };
    }
    return null;
  };
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries((replaces?.values ?? []).map((row) => [row.key, String(row.value)])));
  const [date, setDate] = useState(replaces?.date ?? resortTodayIso());
  const [printout, setPrintout] = useState<{ file: Blob | null; unread: string[]; read: string[] } | null>(null);
  const [checked, setChecked] = useState(false);
  /** A correction keeps the picture of the result it corrects, unless a new one is read or it is let go. */
  const [keepFile, setKeepFile] = useState(true);
  const upload = useUploadCustomerFile();
  const [asked, setAsked] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const key = useOperationKey();
  useUnsavedGuard(dirty);

  const odd = metrics.filter((metric) => {
    const value = read(values[metric.key] ?? ""), before = last(metric.key);
    return value !== null && before !== null && veryDifferent(metric.key, value, before.value);
  });
  const set = (name: string, value: string) => {
    setValues((current) => ({ ...current, [name]: value }));
    setDirty(true);
    setError("");
    setChecked(false);
  };

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    if (metrics.some((metric) => readNumber(values[metric.key] ?? "") === "comma")) {
      setError(USE_A_DOT);
      return;
    }
    const bad = metrics.find((metric) => {
      const text = values[metric.key]?.trim();
      const value = text ? read(text) : null;
      return text && (value === null || value < metric.min || value > metric.max);
    });
    if (bad) {
      setError(`${bad.label}: enter a number from ${bad.min} to ${bad.max}.`);
      form.querySelector<HTMLInputElement>(`[name="${bad.key}"]`)?.focus();
      return;
    }
    const rows = metrics.flatMap((metric) => {
      const value = read(values[metric.key] ?? "");
      return value === null ? [] : [{ key: metric.key, label: metric.label, value, unit: metric.unit }];
    });
    if (!rows.length) {
      setError("Fill in at least one number.");
      form.querySelector("input")?.focus();
      return;
    }
    if (!date) {
      setError("Enter the date on the printout.");
      return;
    }
    if (printout && !checked) {
      setError("Check each number against the printout, then tick the box.");
      return;
    }
    // A number far from last time is asked about once.
    const question = odd.map((metric) => `${metric.key}:${values[metric.key]}`).join();
    if (odd.length && asked !== question) {
      setAsked(question);
      return;
    }
    setBusy(true);
    setError("");
    try {
      const fileId = printout?.file ? await upload({ customerId, source: printout.file, purpose: { kind: "scan", area: "health", ...onVisit(visit) } })
        : keepFile ? replaces?.fileId : null;
      const sent = {
        customerId, ...onVisit(visit), kind, date, values: rows, source: printout ? "printout" as const : "typed" as const,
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
    <form noValidate {...lockedWhile(busy)} onSubmit={(event) => void submit(event)} className="grid min-w-0 gap-3" aria-label={kind === "vitals" ? "Vital signs" : "Body scan"}>
      {kind === "scan" ? (
        <Suspense fallback={<p role="status" className="text-sm text-muted-foreground">Loading…</p>}>
          <ScanPhoto onRead={(result, file) => {
            setPrintout({ file, unread: result.unread, read: Object.keys(result.found) });
            setValues((current) => ({ ...current, ...Object.fromEntries(result.unread.map((name) => [name, ""])), ...Object.fromEntries(Object.entries(result.found).map(([name, found]) => [name, String(found.value)])) }));
            // The paper has its own date: today's is not assumed.
            setDate("");
            setDirty(true);
            setChecked(false);
          }} />
        </Suspense>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {metrics.map((metric) => {
          const before = last(metric.key);
          return (
            <label key={metric.key} className="grid gap-1 text-sm">
              <span className="font-medium">{metric.label}{metric.unit ? ` (${metric.unit})` : ""}</span>
              <Input name={metric.key} inputMode="decimal" autoComplete="off" value={values[metric.key] ?? ""} onChange={(event) => set(metric.key, event.target.value)} />
              <span className="text-xs text-muted-foreground">
                {[
                  before ? `Last ${number(before.value)}, ${day(before.date)}` : null,
                  printout?.unread.includes(metric.key) ? "Not read from the photo: type it from the paper" : printout?.read.includes(metric.key) ? "Read from the photo" : null,
                ].filter(Boolean).join(" · ")}
              </span>
            </label>
          );
        })}
      </div>
      <label className="grid max-w-48 gap-1 text-sm">
        <span className="font-medium">Date measured</span>
        <Input type="date" value={date} max={resortTodayIso()} onChange={(event) => { setDate(event.target.value); setDirty(true); setChecked(false); setError(""); }} />
      </label>
      {printout ? (
        <label className="flex min-h-11 items-center gap-3 text-sm">
          <input type="checkbox" className="size-5" checked={checked} onChange={(event) => { setChecked(event.target.checked); setError(""); }} />
          These are {firstName}’s numbers from {date ? day(date) : "(enter the date)"}, and I checked each against the printout
        </label>
      ) : null}
      {printout?.file ? <p className="text-xs text-muted-foreground">The photo was read on this device and is kept with these numbers.</p> : null}
      {replaces?.fileId && !printout?.file ? (
        <label className="flex min-h-11 items-center gap-3 text-sm">
          <input type="checkbox" className="size-5" checked={keepFile} onChange={(event) => { setKeepFile(event.target.checked); setDirty(true); }} />
          Keep the printout with this result
        </label>
      ) : null}
      <Kept rows={metrics.flatMap((metric) => {
        const value = read(values[metric.key] ?? "");
        return value === null ? [] : [`${metric.label}: ${value}${metric.unit ? ` ${metric.unit}` : ""}`];
      })} />
      {asked && odd.length ? (
        <p role="alert" className="text-sm font-medium">
          Very different from last time: {odd.map((metric) => `${metric.label} ${values[metric.key]} (last ${number(last(metric.key)!.value)})`).join("; ")}. Check the typing, then save again.
        </p>
      ) : null}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy}>{replaces ? "Save correction" : kind === "vitals" ? "Save vital signs" : "Save body scan"}</Button>
        <Button type="button" variant="ghost" disabled={busy} onClick={() => { setDirty(false); onCancel(); }}>Cancel</Button>
      </div>
    </form>
  );
}
