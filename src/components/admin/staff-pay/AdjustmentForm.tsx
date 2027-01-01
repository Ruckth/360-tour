import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { errorText } from "@/shared/format/errors";
import { AdjustmentFields, useAdjustment } from "./AdjustmentFields";
import { baht } from "./staff-pay-copy";

/**
 * "Add bonus or deduction" for one person's open month: a sign, an amount in baht, a label for the
 * payroll line and a reason for the history. Saves through services.pay.months.addAdjustment.
 */
export function AdjustmentForm({ staffId, month, name, onSaved }: {
  staffId: Id<"staff">;
  month: string;
  name: string;
  /** After a save, with the sentence for the page's toast. */
  onSaved: (message: string) => void;
}) {
  const add = useMutation(api.services.pay.months.addAdjustment);
  const line = useAdjustment();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  useUnsavedGuard(line.typed);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (line.amount === null || line.problem) {
      setError(line.problem ?? "");
      return;
    }
    setSaving(true);
    setError("");
    try {
      await add({ staffId, month, amount: line.amount, label: line.label.trim(), reason: line.reason.trim() });
      onSaved(`${line.sign === "bonus" ? "Bonus" : "Deduction"} of ${baht(Math.abs(line.amount))} added for ${name}.`);
    } catch (err) {
      setError(errorText(err, "Couldn’t add it. Try again."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form aria-label={`Add bonus or deduction for ${name}`} noValidate onSubmit={(event) => void submit(event)} className="grid gap-3 py-3">
      <AdjustmentFields value={line} disabled={saving} />
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <div>
        <Button type="submit" size="sm" disabled={saving}>
          {saving ? <Spinner label="Saving" className="text-current" /> : null}
          {line.sign === "bonus" ? "Add bonus" : "Add deduction"}
        </Button>
      </div>
    </form>
  );
}
