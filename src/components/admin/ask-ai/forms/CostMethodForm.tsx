import { useEffect, useId, useMemo, useState } from "react";
import { resortTodayIso } from "convex/shared/time";
import { Callout } from "@/components/admin/marketing/MarketingBits";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/ui/select-field";
import { Textarea } from "@/components/ui/textarea";
import { formatCardValue, useCardFormat } from "@/lib/ask-ai/card-format";
import type { TaskFormProps } from "./task-forms";

/** The server's limits (commerce/private/costMethodChange.ts): longer text is refused there. */
const APPROVAL_REF_MAX = 100;
const REASON_MAX = 500;
/** How many month starts to offer, from next month on. */
const MONTHS_AHEAD = 12;
const METHODS = ["fifo", "average"] as const;
type Method = (typeof METHODS)[number];

type Fields = { method: Method | ""; startDate: string; approvalRef: string; reason: string };

/** The 1st of each of the next months after today's resort month, as YYYY-MM-01. */
function monthStarts(today: string, count: number): string[] {
  const [year, month] = today.split("-").map(Number);
  return Array.from({ length: count }, (_, index) => {
    const zeroBased = month - 1 + index + 1;
    return `${year + Math.floor(zeroBased / 12)}-${String((zeroBased % 12) + 1).padStart(2, "0")}-01`;
  });
}

/** An Edit's card arguments, or empty fields. */
function initialFields(initial: unknown): Fields {
  const value = (initial ?? {}) as Partial<Record<keyof Fields, unknown>>;
  const text = (key: keyof Fields) => (typeof value[key] === "string" ? value[key] : "");
  const method = text("method");
  return { method: METHODS.includes(method as Method) ? (method as Method) : "", startDate: text("startDate"), approvalRef: text("approvalRef"), reason: text("reason") };
}

/**
 * Change the stock cost method: the new method, the month it starts (only months that have not started, each shown as
 * its 1st in resort time, in the viewer's calendar), the Revenue Department's approval reference and a reason. The card
 * it prepares shows the method before → after; the owner types the reference again to confirm it.
 */
export function CostMethodForm({ initial, onChange }: TaskFormProps) {
  const format = useCardFormat();
  const { t } = format;
  const id = useId();
  const [fields, setFields] = useState<Fields>(() => initialFields(initial));
  // Today's resort day is read on every render (the form mounts each time the menu opens), so a form left open across
  // the start of a month stops offering that month as soon as the owner touches it.
  const today = resortTodayIso();
  const starts = useMemo(() => monthStarts(today, MONTHS_AHEAD), [today]);
  const set = (patch: Partial<Fields>) => setFields((current) => ({ ...current, ...patch }));

  useEffect(() => {
    const approvalRef = fields.approvalRef.trim();
    const reason = fields.reason.trim();
    const ready = fields.method !== "" && starts.includes(fields.startDate) && approvalRef !== "" && reason !== "";
    onChange(ready ? { method: fields.method, startDate: fields.startDate, approvalRef, reason } : null);
  }, [fields, starts, onChange]);

  return (
    <div className="grid gap-4">
      <Callout tone="warning">{t("forms.costMethod.intro")}</Callout>
      <div className="grid gap-1.5">
        <Label htmlFor={`${id}-method`}>{t("forms.costMethod.method")}</Label>
        <SelectField
          id={`${id}-method`}
          value={fields.method}
          onValueChange={(method) => set({ method: method as Method })}
          placeholder={t("forms.costMethod.choose")}
          options={METHODS.map((method) => ({ value: method, label: t(`values.method.${method}`) }))}
        />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={`${id}-start`}>{t("forms.costMethod.start")}</Label>
        <SelectField
          id={`${id}-start`}
          value={fields.startDate}
          onValueChange={(startDate) => set({ startDate })}
          placeholder={t("forms.costMethod.choose")}
          aria-describedby={`${id}-start-hint`}
          options={starts.map((day) => ({ value: day, label: formatCardValue({ type: "date", date: day }, format) }))}
        />
        <p id={`${id}-start-hint`} className="text-xs text-muted-foreground">{t("forms.costMethod.startHint")}</p>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={`${id}-ref`}>{t("forms.costMethod.approvalRef")}</Label>
        <Input
          id={`${id}-ref`}
          value={fields.approvalRef}
          onChange={(event) => set({ approvalRef: event.target.value })}
          maxLength={APPROVAL_REF_MAX}
          autoComplete="off"
          spellCheck={false}
          aria-describedby={`${id}-ref-hint`}
        />
        <p id={`${id}-ref-hint`} className="text-xs text-muted-foreground">{t("forms.costMethod.approvalRefHint")}</p>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={`${id}-reason`}>{t("forms.costMethod.reason")}</Label>
        <Textarea
          id={`${id}-reason`}
          value={fields.reason}
          onChange={(event) => set({ reason: event.target.value })}
          maxLength={REASON_MAX}
          rows={2}
          placeholder={t("forms.costMethod.reasonPlaceholder")}
        />
      </div>
    </div>
  );
}
