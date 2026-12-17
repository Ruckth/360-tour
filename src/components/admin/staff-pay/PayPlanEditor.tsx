import { CalendarCheck } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { DatePicker } from "@/components/ui/date-picker";
import { ReasonField } from "@/components/ui/reason-field";
import { PLAN_REASON_CHIPS, fullDate } from "./staff-pay-copy";

/**
 * Shared detail wrapper for editing a pay plan field (Level, Commission group, Salary, Guaranteed minimum):
 * field controls, start date, optional written-consent tick on salary cuts, reason field, inline error/stale banner, Save/Discard.
 */
export function PayPlanEditor({
  id,
  children,
  effectiveFrom,
  minDate,
  maxDate,
  isFirstPlan,
  onEffectiveFromChange,
  reason,
  onReasonChange,
  needsConsent = false,
  writtenConsent = false,
  onWrittenConsentChange,
  stale = false,
  onReload,
  error,
  saving = false,
  canSave,
  onSave,
  onCancel,
}: {
  id: string;
  children: ReactNode;
  effectiveFrom: string;
  minDate: string;
  maxDate: string;
  isFirstPlan: boolean;
  onEffectiveFromChange: (iso: string) => void;
  reason: string;
  onReasonChange: (value: string) => void;
  needsConsent?: boolean;
  writtenConsent?: boolean;
  onWrittenConsentChange?: (checked: boolean) => void;
  stale?: boolean;
  onReload?: () => void;
  error: string | null;
  saving?: boolean;
  canSave: boolean;
  onSave: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="grid gap-3 py-3">
      {children}

      <div className="grid gap-3 border-t border-dashed border-border pt-3">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <CalendarCheck aria-hidden className="size-4 text-muted-foreground" />
          <span>Starts</span>
          <DatePicker
            size="sm"
            aria-label="Start date"
            value={effectiveFrom}
            min={minDate}
            max={maxDate}
            onValueChange={(next) => {
              if (next) onEffectiveFromChange(next);
            }}
          />
          <span className="text-xs text-muted-foreground">
            {isFirstPlan
              ? `First plan can start from the 1st of this month (${fullDate(effectiveFrom)}).`
              : `Takes effect ${fullDate(effectiveFrom)}.`}
          </span>
        </div>

        {needsConsent ? (
          <div className="grid gap-1.5 rounded-lg bg-amber-50/70 p-3 text-sm dark:bg-amber-400/10">
            <label className="flex cursor-pointer items-start gap-2 font-medium">
              <input
                type="checkbox"
                checked={writtenConsent}
                onChange={(event) => onWrittenConsentChange?.(event.currentTarget.checked)}
                className="mt-0.5 size-4 rounded border-input accent-foreground"
              />
              <span>The employee agreed to this in writing</span>
            </label>
            <p className="text-xs text-muted-foreground">The app never lowers salary on its own.</p>
          </div>
        ) : null}

        <ReasonField
          compact
          id={`plan-reason-${id}`}
          label="Reason"
          value={reason}
          chips={PLAN_REASON_CHIPS}
          maxLength={300}
          onChange={onReasonChange}
        />

        {stale ? (
          <p role="status" className="text-sm text-amber-800 dark:text-amber-300">
            This pay plan changed ·{" "}
            <Button type="button" size="sm" variant="link" className="h-auto p-0" onClick={onReload}>
              Load current plan
            </Button>
          </p>
        ) : null}

        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}

        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            disabled={!canSave || stale || saving}
            onClick={onSave}
          >
            {saving ? "Saving…" : "Save"}
          </Button>
          <Button type="button" size="sm" variant="outline" disabled={saving} onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </div>
    </div>
  );
}
