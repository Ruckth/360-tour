import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { ADJUSTMENT_LABEL_MAX, PAY_REASON_MAX, adjustmentProblem } from "convex/shared/staffPay/month";
import { useId, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input, InputGroup } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ReasonField } from "@/components/ui/reason-field";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { errorText } from "@/shared/format/errors";
import { baht, parseBahtToSatang } from "./staff-pay-copy";

const ADJUSTMENT_CHIPS = ["Extra shift", "Training", "Advance", "Correction"] as const;

type Sign = "bonus" | "deduction";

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
  const id = useId();
  const add = useMutation(api.services.pay.months.addAdjustment);
  const [sign, setSign] = useState<Sign>("bonus");
  const [amount, setAmount] = useState("");
  const [label, setLabel] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const satang = parseBahtToSatang(amount);
    if (satang === null) {
      setError("Enter an amount in baht, like 500 or 500.50.");
      return;
    }
    const signed = sign === "deduction" ? -satang : satang;
    const problem = adjustmentProblem({ amount: signed, label, reason });
    if (problem) {
      setError(problem);
      return;
    }
    setSaving(true);
    setError("");
    try {
      await add({ staffId, month, amount: signed, label: label.trim(), reason: reason.trim() });
      setAmount("");
      setLabel("");
      setReason("");
      onSaved(`${sign === "bonus" ? "Bonus" : "Deduction"} of ${baht(satang)} added for ${name}.`);
    } catch (err) {
      setError(errorText(err, "Couldn’t add it. Try again."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form aria-label={`Add bonus or deduction for ${name}`} noValidate onSubmit={(event) => void submit(event)} className="grid gap-3 py-3">
      <ToggleGroup<Sign>
        variant="segmented"
        tone="subtle"
        sizing="fit"
        aria-label="Bonus or deduction"
        value={sign}
        onValueChange={setSign}
        disabled={saving}
      >
        <ToggleGroupItem value="bonus">Bonus</ToggleGroupItem>
        <ToggleGroupItem value="deduction">Deduction</ToggleGroupItem>
      </ToggleGroup>
      <div className="flex flex-wrap gap-3">
        <div className="grid w-40 gap-1.5">
          <Label htmlFor={`${id}-amount`}>Amount</Label>
          <InputGroup prefix={sign === "deduction" ? "−฿" : "฿"}>
            <input
              id={`${id}-amount`}
              inputMode="decimal"
              autoComplete="off"
              value={amount}
              disabled={saving}
              onChange={(event) => setAmount(event.target.value)}
              className="px-3 text-sm max-md:text-base"
            />
          </InputGroup>
        </div>
        <div className="grid min-w-48 flex-1 gap-1.5">
          <Label htmlFor={`${id}-label`}>Payroll label</Label>
          <Input
            id={`${id}-label`}
            value={label}
            maxLength={ADJUSTMENT_LABEL_MAX}
            placeholder="Sunday cover"
            autoComplete="off"
            disabled={saving}
            onChange={(event) => setLabel(event.target.value)}
          />
        </div>
      </div>
      <ReasonField value={reason} onChange={setReason} chips={ADJUSTMENT_CHIPS} maxLength={PAY_REASON_MAX} disabled={saving} compact />
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <div>
        <Button type="submit" size="sm" disabled={saving}>
          {saving ? <Spinner label="Saving" className="text-current" /> : null}
          {sign === "bonus" ? "Add bonus" : "Add deduction"}
        </Button>
      </div>
    </form>
  );
}
