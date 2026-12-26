import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { metricByKey } from "convex/shared/healthResults";
import { useMutation } from "convex/react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useDialogContainer } from "@/components/ui/use-dialog-container";
import { localeLabels, localizeHref, locales, type Locale } from "@/i18n/routing";
import { formatDate } from "@/shared/format/dates";
import { day, errorText, type HealthData } from "./ui/common";
import { lockedWhile } from "../locked";

const KINDS = [["vitals", "Vital signs"], ["scan", "Body scan"], ["lab", "Blood test"]] as const;

/** Makes, copies and stops the customer's own results page. The address is shown once. */
export default function SharePanel({ customerId, data, onClose }: { customerId: Id<"customers">; data: HealthData; onClose: () => void }) {
  const share = useMutation(api.visits.health.share);
  const stop = useMutation(api.visits.health.stopShare);
  // Every result is listed by itself (two of each kind, so the page can show the change): what is
  // ticked here is exactly what the link shows, today and later.
  const results = KINDS.flatMap(([kind, label]) => data.results.filter((result) => result.kind === kind).slice(0, 2).map((row) => ({ id: row.id as string, label: `${label}, ${day(row.date)}`, row })));
  // A goal shows beside the newest of each kind, so only those numbers' goals are offered.
  const shownMetrics = new Set(["vitals", "scan"].flatMap((kind) => results.find((item) => item.row.kind === kind)?.row.values.map((value) => value.key) ?? []));
  const goals = data.goals.filter((goal) => shownMetrics.has(goal.metric)).map((goal) => ({ id: goal.id as string, label: `Goal: ${metricByKey(goal.metric)?.label} ${goal.target} ${goal.unit}` }));
  const items = [...results, ...goals, ...(data.review ? [{ id: data.review.id as string, label: `Doctor’s summary, ${day(data.review.date)}` }] : [])];
  const [chosen, setChosen] = useState<string[]>(() => items.map((item) => item.id));
  const [language, setLanguage] = useState<Locale | "">("");
  const [days, setDays] = useState("14");
  const [link, setLink] = useState("");
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { ref, container } = useDialogContainer<HTMLDivElement>();

  async function make() {
    if (!language) return;
    setBusy(true);
    setError("");
    try {
      const made = await share({
        customerId, language, days: Number(days), operationKey: crypto.randomUUID(),
        // Ids of what is ticked now, among what is listed now.
        what: {
          resultIds: results.filter((item) => chosen.includes(item.id)).map((item) => item.row.id),
          goalIds: data.goals.filter((goal) => goals.some((item) => item.id === goal.id) && chosen.includes(goal.id)).map((goal) => goal.id),
          ...(data.review && chosen.includes(data.review.id) ? { reviewId: data.review.id } : {}),
        },
      });
      setLink(`${window.location.origin}${localizeHref(`/results/${made.secret}`, language)}`);
      setCopied(false);
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <SheetContent {...lockedWhile(busy)} side="right" className="w-full max-w-lg" header={<SheetHeader><SheetTitle>Results link for the customer</SheetTitle></SheetHeader>}>
        <fieldset className="grid gap-1">
          <legend className="text-sm font-medium">The customer sees</legend>
          {items.map((item) => (
            <label key={item.id} className="flex min-h-11 items-center gap-3 text-sm">
              <input type="checkbox" className="size-5" checked={chosen.includes(item.id)} onChange={(event) => { setChosen((current) => event.target.checked ? [...current, item.id] : current.filter((id) => id !== item.id)); setLink(""); }} />
              {item.label}
            </label>
          ))}
        </fieldset>
        <div ref={ref}>
        <label className="grid gap-1 text-sm font-medium">Language
          <SelectField container={container ?? undefined} value={language} placeholder="Choose the language" onValueChange={(value) => { setLanguage(value as Locale); setLink(""); }} options={locales.map((value) => ({ value, label: localeLabels[value] }))} />
        </label>
        </div>
        <div className="grid gap-1 text-sm font-medium">Works for
          <ToggleGroup sizing="fit" variant="segmented" aria-label="Works for" value={days} onValueChange={(value) => { setDays(value); setLink(""); }}>
            {[["1", "1 day"], ["14", "14 days"], ["90", "90 days"]].map(([value, label]) => <ToggleGroupItem key={value} value={value}>{label}</ToggleGroupItem>)}
          </ToggleGroup>
        </div>
        <Button disabled={busy || !language || !items.some((item) => chosen.includes(item.id))} onClick={() => void make()}>Make link</Button>
        {link ? (
          <div className="grid gap-2 rounded-lg border border-border p-3">
            <p className="text-sm">Anyone with this link can read these results. Give it only to the customer. It is shown once.</p>
            <Input readOnly aria-label="Results link" value={link} onFocus={(event) => event.target.select()} />
            <Button variant="outline" onClick={() => void navigator.clipboard.writeText(link).then(() => setCopied(true), () => setError("Couldn’t copy. Select the address and copy it."))}>{copied ? "Copied" : "Copy link"}</Button>
          </div>
        ) : null}
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
        {data.links.length ? (
          <div className="grid gap-1">
            <p className="text-sm font-medium">Links that work now</p>
            <ul className="divide-y divide-border">
              {data.links.map((item) => (
                <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                  <span>Made by {item.by}, until {formatDate(item.expiresAt, { style: "short" })}. {item.openedAt ? "Opened." : "Not opened yet."}</span>
                  <Button size="sm" variant="outline" onClick={() => void stop({ linkId: item.id }).then(() => setLink(""), (failure) => setError(errorText(failure)))}>Stop link</Button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}
