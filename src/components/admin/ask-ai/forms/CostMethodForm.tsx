import { useEffect, useId, useMemo, useState } from "react";
import {
  COST_CHANGE_APPROVAL_REF_MAX, COST_CHANGE_REASON_MAX, costChangeStarts, costMethods, isCostMethod, type CostMethod,
} from "convex/shared/commerce/stockCost";
import { resortTodayIso } from "convex/shared/time";
import { Callout } from "@/components/admin/marketing/MarketingBits";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/ui/select-field";
import { Textarea } from "@/components/ui/textarea";
import { formatCardValue, useCardFormat } from "@/lib/ask-ai/card-format";
import type { TaskFormProps } from "./task-forms";

type Fields = { method: CostMethod | ""; startDate: string; approvalRef: string; reason: string };

/** An Edit's card arguments, or empty fields. */
function initialFields(initial: unknown): Fields {
  const value = (initial ?? {}) as Partial<Record<keyof Fields, unknown>>;
  const text = (key: keyof Fields) => (typeof value[key] === "string" ? value[key] : "");
  const method = text("method");
  return { method: isCostMethod(method) ? method : "", startDate: text("startDate"), approvalRef: text("approvalRef"), reason: text("reason") };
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
  // The server's own list (shared rule): only these starts are accepted there.
  const starts = useMemo(() => costChangeStarts(today), [today]);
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
          onValueChange={(method) => { if (isCostMethod(method)) set({ method }); }}
          placeholder={t("forms.costMethod.choose")}
          options={costMethods.map((method) => ({ value: method, label: t(`values.method.${method}`) }))}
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
          maxLength={COST_CHANGE_APPROVAL_REF_MAX}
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
          maxLength={COST_CHANGE_REASON_MAX}
          rows={2}
          placeholder={t("forms.costMethod.reasonPlaceholder")}
        />
      </div>
    </div>
  );
}
