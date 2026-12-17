import type { Rate } from "convex/shared/staffPay/programme";
import { useEffect, useRef } from "react";
import { QuantityStepper } from "@/components/ui/quantity-stepper";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { baht, percentText } from "./staff-pay-copy";

const DEFAULT_PERCENT_BPS = 1_000; // 10%
const DEFAULT_FIXED_SATANG = 10_000; // ฿100
const MIN_PERCENT_BPS = 100; // 1%
const MAX_PERCENT_BPS = 5_000; // 50%
const STEP_PERCENT_BPS = 100; // 1%
const MIN_FIXED_SATANG = 1_000; // ฿10
const MAX_FIXED_SATANG = 500_000; // ฿5,000
const STEP_FIXED_SATANG = 1_000; // ฿10

/**
 * Edits one commission rate: % (1–50% whole percent in bps), fixed ฿ (฿10–฿5,000 in satang), or None.
 * Keeps sensible values when switching kinds.
 */
export function RateEditor({
  rate,
  onChange,
  label,
  disabled,
}: {
  rate: Rate;
  onChange: (next: Rate) => void;
  label: string;
  disabled?: boolean;
}) {
  const lastBps = useRef(rate.kind === "percent" ? rate.bps : DEFAULT_PERCENT_BPS);
  const lastAmount = useRef(rate.kind === "fixed" ? rate.amount : DEFAULT_FIXED_SATANG);

  useEffect(() => {
    if (rate.kind === "percent" && rate.bps >= MIN_PERCENT_BPS) {
      lastBps.current = rate.bps;
    } else if (rate.kind === "fixed" && rate.amount >= MIN_FIXED_SATANG) {
      lastAmount.current = rate.amount;
    }
  }, [rate]);

  function switchKind(kind: Rate["kind"]) {
    if (kind === rate.kind) return;
    if (rate.kind === "percent" && rate.bps >= MIN_PERCENT_BPS) {
      lastBps.current = rate.bps;
    } else if (rate.kind === "fixed" && rate.amount >= MIN_FIXED_SATANG) {
      lastAmount.current = rate.amount;
    }
    if (kind === "percent") {
      onChange({ kind: "percent", bps: lastBps.current });
    } else if (kind === "fixed") {
      onChange({ kind: "fixed", amount: lastAmount.current });
    } else {
      onChange({ kind: "none" });
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <ToggleGroup<Rate["kind"]>
        variant="segmented"
        tone="subtle"
        sizing="fit"
        value={rate.kind}
        onValueChange={switchKind}
        disabled={disabled}
        aria-label={`${label} as`}
      >
        <ToggleGroupItem value="percent">%</ToggleGroupItem>
        <ToggleGroupItem value="fixed">฿</ToggleGroupItem>
        <ToggleGroupItem value="none">None</ToggleGroupItem>
      </ToggleGroup>
      {rate.kind === "percent" ? (
        <QuantityStepper
          value={rate.bps}
          min={MIN_PERCENT_BPS}
          max={MAX_PERCENT_BPS}
          step={STEP_PERCENT_BPS}
          formatValue={percentText}
          onChange={(bps) => {
            lastBps.current = bps;
            onChange({ kind: "percent", bps });
          }}
          decreaseLabel={`Lower ${label}`}
          increaseLabel={`Raise ${label}`}
          limitMessage="50% at most"
        />
      ) : rate.kind === "fixed" ? (
        <QuantityStepper
          value={rate.amount}
          min={MIN_FIXED_SATANG}
          max={MAX_FIXED_SATANG}
          step={STEP_FIXED_SATANG}
          formatValue={baht}
          onChange={(amount) => {
            lastAmount.current = amount;
            onChange({ kind: "fixed", amount });
          }}
          decreaseLabel={`Lower ${label}`}
          increaseLabel={`Raise ${label}`}
          limitMessage="฿5,000 at most"
        />
      ) : null}
    </div>
  );
}
