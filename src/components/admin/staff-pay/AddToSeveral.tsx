import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { Circle, CircleCheck } from "lucide-react";
import { useState, type FormEvent } from "react";
import { newAttemptKey } from "@/components/checkout/pay-desk";
import { Button } from "@/components/ui/button";
import { Row } from "@/components/ui/layout/row";
import { Spinner } from "@/components/ui/spinner";
import { StickyActionBar } from "@/components/ui/sticky-action-bar";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { errorText } from "@/shared/format/errors";
import { AdjustmentFields, useAdjustment } from "./AdjustmentFields";
import { firstNames, type MonthReport } from "./month-view";
import { LIST, baht, peopleCount } from "./staff-pay-copy";

/**
 * The same bonus or deduction for the people ticked: each shows the line they will get and what their month comes to
 * with it, before anything is saved. Saved for all of them or for none.
 */
export function AddToSeveral({ report, onSaved, onCancel }: { report: MonthReport; onSaved: (message: string) => void; onCancel: () => void }) {
  const add = useMutation(api.services.pay.months.addAdjustments);
  const line = useAdjustment();
  const [picked, setPicked] = useState<ReadonlySet<Id<"staff">>>(new Set());
  // One key per time this is opened: a press sent twice, or tried again after a lost answer, adds nothing more.
  const [requestKey] = useState(newAttemptKey);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const people = report.people.filter((person) => picked.has(person.staffId));
  useUnsavedGuard(line.typed || picked.size > 0);
  const { amount } = line;
  const all = people.length === report.people.length;

  function toggle(staffId: Id<"staff">) {
    const next = new Set(picked);
    if (!next.delete(staffId)) next.add(staffId);
    setPicked(next);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const problem = line.problem ?? (people.length ? null : "Tick who gets it.");
    if (amount === null || problem) {
      setError(problem ?? "");
      return;
    }
    setSaving(true);
    setError("");
    try {
      await add({ staffIds: people.map((person) => person.staffId), month: report.month, amount, label: line.label.trim(), reason: line.reason.trim(), requestKey });
      onSaved(`${line.sign === "bonus" ? "Bonus" : "Deduction"} of ${baht(Math.abs(amount))} added for ${firstNames(people.map((person) => person.name))}.`);
    } catch (err) {
      setError(errorText(err, "Nothing was added. Try again."));
      setSaving(false);
    }
  }

  return (
    <form aria-label="Add a bonus or deduction for several people" noValidate onSubmit={(event) => void submit(event)} className="grid gap-3">
      <AdjustmentFields value={line} disabled={saving} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">Tick who gets it</p>
        <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={() => setPicked(all ? new Set() : new Set(report.people.map((person) => person.staffId)))}>
          {all ? "Clear" : "Everyone"}
        </Button>
      </div>
      <ul aria-label="Who gets it" className={LIST}>
        {report.people.map((person) => {
          const on = picked.has(person.staffId);
          return (
            <Row
              key={person.staffId}
              pressed={on}
              disabled={saving}
              onClick={() => toggle(person.staffId)}
              leading={on ? <CircleCheck aria-hidden className="size-5 text-primary" /> : <Circle aria-hidden className="size-5 text-muted-foreground" />}
              title={person.name}
              subtitle={on && amount ? `${line.label.trim() || (amount < 0 ? "Deduction" : "Bonus")} ${amount > 0 ? "+" : ""}${baht(amount)}` : null}
              meta={<span className="text-sm font-semibold tabular-nums">{on && amount ? <><span className="font-normal text-muted-foreground">{baht(person.total)} → </span>{baht(person.total + amount)}</> : baht(person.total)}</span>}
            />
          );
        })}
      </ul>
      <StickyActionBar>
        {error ? <p role="alert" className="w-full text-sm text-destructive">{error}</p> : null}
        <p aria-live="polite" className="min-w-0 flex-1 text-sm text-muted-foreground">
          {people.length ? `${peopleCount(people.length)}${amount ? ` · ${baht(amount * people.length)} in all` : ""}` : "Nobody ticked"}
        </p>
        <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={onCancel}>Cancel</Button>
        <Button type="submit" size="sm" disabled={saving}>
          {saving ? <Spinner label="Saving" className="text-current" /> : null}
          Add to selected
        </Button>
      </StickyActionBar>
    </form>
  );
}
