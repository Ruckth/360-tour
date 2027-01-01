import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { addDays } from "convex/shared/dates";
import { resortTodayIso } from "convex/shared/time";
import type { FunctionReturnType } from "convex/server";
import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { onVisit, useBookingMoved } from "../page/booking-moved";
import { useOperationKey } from "../use-operation-key";
import { change, day, errorText, FocusFirst, number, RULE_WORDS, series, shownValue, type HealthData } from "./ui/common";
import type { EntryVisit } from "./HealthEntry";
import { lockedWhile } from "../locked";

type Rule = "any" | "gentle" | "hold";
export const RULE_LABEL: Record<Rule, string> = { any: "Any pressure", gentle: "Gentle only", hold: "Not yet" };
const NEXT = [["0", "None"], ["1", "1 month"], ["3", "3 months"], ["6", "6 months"], ["12", "1 year"]] as const;

/** The latest numbers, so the doctor writes with them in view. */
function Facts({ data }: { data: HealthData }) {
  const latest = (["vitals", "scan", "lab"] as const).flatMap((kind) => data.results.find((result) => result.kind === kind) ?? []);
  if (!latest.length) return <p className="text-sm text-muted-foreground">No results yet.</p>;
  // Against the result of the same kind before the one shown.
  const before = (result: HealthData["results"][number], key: string) => series(data.results.filter((item) => item.kind === result.kind && item.id !== result.id), key).at(-1);
  return (
    <div className="grid content-start gap-3 rounded-lg bg-muted p-3 text-sm">
      {latest.map((result) => (
        <div key={result.id}>
          <p className="font-semibold">{result.kind === "vitals" ? "Vital signs" : result.kind === "scan" ? "Body scan" : "Blood test"}, {day(result.date)}</p>
          <dl className="mt-1 grid gap-1">
            {result.values.map((row) => (
              <div key={row.key} className="flex justify-between gap-3">
                <dt className="min-w-0 [overflow-wrap:anywhere]">{row.label}</dt>
                <dd className="text-right tabular-nums">
                  {shownValue(row.value)} {row.unit}
                  {typeof row.value === "number" ? <span className="block text-xs text-muted-foreground">{change(row.value, before(result, row.key)?.value, before(result, row.key)?.date)}</span> : null}
                  {row.low !== undefined || row.high !== undefined ? <span className="block text-xs text-muted-foreground">Lab range {row.low !== undefined ? number(row.low) : ""}–{row.high !== undefined ? number(row.high) : ""}</span> : null}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
    </div>
  );
}

type Standing = FunctionReturnType<typeof api.visits.health.standing>;
const STRENGTH = { any: 0, gentle: 1, hold: 2 } as const;
const stamp = (standing: Standing) => `${standing.reviewId}|${standing.rules.map((rule) => `${rule.id}:${rule.revision}`).sort().join()}`;
const described = (rule: Standing["rules"][number]) => `“${RULE_WORDS[rule.rule]}” set by ${rule.by} on ${day(rule.from)}${rule.until ? `, until ${day(rule.until)}` : ""}`;

type Props = {
  customerId: Id<"customers">; visit: EntryVisit; data?: HealthData;
  /** Put the latest review right instead of writing a new one. */
  correct?: boolean;
  onDone: () => void; onCancel: () => void;
};

export default function ReviewForm(props: Props) {
  const standing = useQuery(api.visits.health.standing, { customerId: props.customerId });
  if (!standing) return <p role="status" className="text-sm text-muted-foreground">Loading…</p>;
  return <FocusFirst><Review {...props} standing={standing} /></FocusFirst>;
}

function Review({ customerId, visit, data, correct, standing, onDone, onCancel }: Props & { standing: Standing }) {
  const bookingMoved = useBookingMoved();
  const save = useMutation(api.visits.health.saveReview);
  // What the form showed when it opened: the server refuses the save if any of it changed since.
  const [seen, setSeen] = useState(() => ({ standing, old: correct ? data?.review ?? null : null }));
  const old = seen.old;
  const moved = stamp(standing) !== stamp(seen.standing);
  const [summary, setSummary] = useState(old?.summary ?? "");
  const [months, setMonths] = useState(String(old?.nextCheckMonths ?? 0));
  const [rule, setRule] = useState<Rule | "">(old?.massageRule ?? "");
  const [until, setUntil] = useState(old?.until ?? "");
  const [reopen, setReopen] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const key = useOperationKey();
  useUnsavedGuard(dirty);

  // A correction that leaves the rule and its end alone touches no warning.
  const kept = old !== null && !reopen && rule === old.massageRule && (rule === "any" || until === (old.until ?? ""));
  const lifted = kept || !rule ? [] : seen.standing.rules.filter((item) => item.source === "review"
    && (STRENGTH[rule] < STRENGTH[item.rule] || STRENGTH[rule] === STRENGTH[item.rule] && until !== "" && (item.until === null || until < item.until)));
  const stays = rule === "any" ? seen.standing.rules.filter((item) => item.source !== "review") : [];

  function lookAgain() {
    const latest = correct ? data?.review ?? null : null;
    // Correcting a different review now: its rule is chosen again, the typed words stay.
    if (latest?.id !== old?.id) { setRule(latest?.massageRule ?? ""); setUntil(latest?.until ?? ""); setReopen(false); }
    setSeen({ standing, old: latest });
    setError("");
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!summary.trim()) {
      setError("Write a summary for the customer.");
      event.currentTarget.querySelector("textarea")?.focus();
      return;
    }
    if (!rule) return setError("Choose the massage rule.");
    setBusy(true);
    setError("");
    try {
      const sent = {
        customerId, ...onVisit(visit), summary, nextCheckMonths: months === "0" ? null : Number(months), massageRule: rule,
        ...(rule !== "any" && until ? { until } : {}), ...(old ? { replaces: old.id } : {}), ...(reopen ? { reopen } : {}),
      };
      await save({
        ...sent, operationKey: key(sent),
        seen: { reviewId: seen.standing.reviewId, rules: seen.standing.rules.map(({ id, revision }) => ({ id, revision })) },
      });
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
    <div className="grid min-w-0 gap-4 lg:grid-cols-2">
      {data ? <Facts data={data} /> : null}
      <form noValidate {...lockedWhile(busy)} onSubmit={(event) => void submit(event)} className="grid min-w-0 content-start gap-3" aria-label="Doctor review">
        <label className="grid gap-1 text-sm font-medium">Summary for the customer
          <Textarea value={summary} maxLength={2000} rows={5} onChange={(event) => { setSummary(event.target.value); setDirty(true); setError(""); }} />
          <span className="text-xs font-normal text-muted-foreground">The customer reads this exactly as written.</span>
        </label>
        <div className="grid gap-1 text-sm font-medium">Next check
          <ToggleGroup sizing="fit" variant="segmented" aria-label="Next check" value={months} onValueChange={(value) => { setMonths(value); setDirty(true); }}>
            {NEXT.map(([value, label]) => <ToggleGroupItem key={value} value={value}>{label}</ToggleGroupItem>)}
          </ToggleGroup>
        </div>
        <div className="grid gap-1 text-sm font-medium">Massage
          <ToggleGroup sizing="fit" variant="segmented" aria-label="Massage" value={rule} onValueChange={(value) => { setRule(value as Rule); setDirty(true); setError(""); }}>
            {(Object.keys(RULE_LABEL) as Rule[]).map((value) => <ToggleGroupItem key={value} value={value}>{RULE_LABEL[value]}</ToggleGroupItem>)}
          </ToggleGroup>
          <span className="text-xs font-normal text-muted-foreground">
            {rule === "hold" ? "Stops treatments from starting until this is lifted." : rule === "gentle" ? "Staff see “Gentle pressure only”." : rule === "any" ? "Lifts the rule of an earlier review." : ""}
          </span>
        </div>
        {rule === "gentle" || rule === "hold" ? (
          <label className="grid max-w-48 gap-1 text-sm font-medium">Until (optional)
            <Input type="date" value={until} min={resortTodayIso()} max={addDays(resortTodayIso(), 730)} onChange={(event) => { setUntil(event.target.value); setDirty(true); }} />
          </label>
        ) : null}
        {old?.removed && rule !== "any" ? (
          <label className="flex min-h-11 items-center gap-3 text-sm">
            <input type="checkbox" className="size-5" checked={reopen} onChange={(event) => { setReopen(event.target.checked); setDirty(true); }} />
            {old.removed.by} removed this review’s rule. Set it again.
          </label>
        ) : null}
        {seen.standing.rules.length ? (
          <ul aria-label="Rules when this form opened" className="grid gap-1 text-sm">
            {seen.standing.rules.map((item) => <li key={item.id}>Open now: {described(item)}.</li>)}
          </ul>
        ) : null}
        {lifted.map((item) => <p key={item.id} role="alert" className="text-sm font-semibold">Saving removes or shortens {described(item)}.</p>)}
        {stays.map((item) => <p key={item.id} className="text-sm">Stays, set by hand: {described(item)}.</p>)}
        {moved ? (
          <div role="alert" className="grid gap-2 rounded-lg border border-border p-3 text-sm">
            <p className="font-semibold">Someone changed the doctor’s rule or review since you opened this.</p>
            <p>Now: {standing.rules.length ? standing.rules.map(described).join("; ") : "no rule"}.</p>
            <Button type="button" variant="ghost" size="sm" className="-ml-3 justify-self-start" onClick={lookAgain}>Use what is there now, keep my words</Button>
          </div>
        ) : null}
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={busy}>{old ? "Save correction" : "Save review"}</Button>
          <Button type="button" variant="ghost" disabled={busy} onClick={() => { setDirty(false); onCancel(); }}>Cancel</Button>
        </div>
      </form>
    </div>
  );
}
