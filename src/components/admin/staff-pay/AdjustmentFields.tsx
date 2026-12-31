import { ADJUSTMENT_LABEL_MAX, PAY_REASON_MAX, adjustmentProblem } from "convex/shared/staffPay/month";
import { useId, useState } from "react";
import { Input, InputGroup } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ReasonField } from "@/components/ui/reason-field";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { parseBahtToSatang } from "./staff-pay-copy";

const ADJUSTMENT_CHIPS = ["Extra shift", "Training", "Advance", "Correction"] as const;

type Sign = "bonus" | "deduction";

/** A bonus or deduction being filled in: `amount` in signed satang (null until it is one), and the first `problem` with it. `typed`: leaving loses something. */
export function useAdjustment() {
  const [sign, setSign] = useState<Sign>("bonus");
  const [baht, setBaht] = useState("");
  const [label, setLabel] = useState("");
  const [reason, setReason] = useState("");
  const satang = parseBahtToSatang(baht);
  const amount = satang === null ? null : sign === "deduction" ? -satang : satang;
  return {
    sign, setSign, baht, setBaht, label, setLabel, reason, setReason,
    typed: Boolean(baht || label || reason),
    amount, problem: amount === null ? "Enter an amount in baht, like 500 or 500.50." : adjustmentProblem({ amount, label, reason }),
  };
}

/** Bonus or deduction, the amount, its name on the payroll and the reason kept in the history: for one person or several. */
export function AdjustmentFields({ value, disabled }: { value: ReturnType<typeof useAdjustment>; disabled: boolean }) {
  const id = useId();
  return (
    <>
      <ToggleGroup<Sign>
        variant="segmented"
        tone="subtle"
        sizing="fit"
        aria-label="Bonus or deduction"
        value={value.sign}
        onValueChange={value.setSign}
        disabled={disabled}
      >
        <ToggleGroupItem value="bonus">Bonus</ToggleGroupItem>
        <ToggleGroupItem value="deduction">Deduction</ToggleGroupItem>
      </ToggleGroup>
      <div className="flex flex-wrap gap-3">
        <div className="grid w-40 gap-1.5">
          <Label htmlFor={`${id}-amount`}>Amount</Label>
          <InputGroup prefix={value.sign === "deduction" ? "−฿" : "฿"}>
            <input
              id={`${id}-amount`}
              inputMode="decimal"
              autoComplete="off"
              value={value.baht}
              disabled={disabled}
              onChange={(event) => value.setBaht(event.target.value)}
              className="px-3 text-sm max-md:text-base"
            />
          </InputGroup>
        </div>
        <div className="grid min-w-[min(12rem,100%)] flex-1 gap-1.5">
          <Label htmlFor={`${id}-label`}>Payroll label</Label>
          <Input
            id={`${id}-label`}
            value={value.label}
            maxLength={ADJUSTMENT_LABEL_MAX}
            placeholder="Sunday cover"
            autoComplete="off"
            disabled={disabled}
            onChange={(event) => value.setLabel(event.target.value)}
          />
        </div>
      </div>
      <ReasonField value={value.reason} onChange={value.setReason} chips={ADJUSTMENT_CHIPS} maxLength={PAY_REASON_MAX} disabled={disabled} compact />
    </>
  );
}
