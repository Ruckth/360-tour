import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { FunctionArgs } from "convex/server";
import { useId, useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { DatePicker } from "@/components/ui/date-picker";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/ui/select-field";
import { Spinner } from "@/components/ui/spinner";
import { errorText } from "@/shared/format/errors";
import { editReasons } from "convex/shared/commerce/reasons";
import { lastUsableAt } from "convex/shared/commerce/validity";
import { addDays } from "convex/shared/dates";
import { resortTodayIso } from "convex/shared/time";
import { useCommerceCopy } from "./commerce-copy";
import { newAttemptKey } from "./pay-desk";

/** A change to one sold gift voucher or package: the frame its sheets share, with the reason, and the fields both use. */

type Adjust = FunctionArgs<typeof api.pos.commands.adjust.adjust>;
export type EditInput = Adjust["input"];
export type EditReason = (typeof editReasons)[number];
export type EditResult = "applied" | "sent";

/** `input` is null while something is missing. A change that needs a manager is sent to one. */
export function EditFrame({ target, revision: current, kind, route, input, title, help, reason, destructive, testId, onClose, onDone, children }: {
  target: Adjust["target"]; revision: number; kind: Adjust["kind"]; route: "direct" | "approval"; input: EditInput | null;
  title: string; help?: string; reason: EditReason; destructive?: boolean; testId: string;
  onClose: () => void; onDone: (result: EditResult) => void; children: (saving: boolean) => ReactNode;
}) {
  const { t } = useCommerceCopy();
  const id = useId();
  const adjust = useMutation(api.pos.commands.adjust.adjust);
  // The item as it was when the form opened: a change made elsewhere meanwhile is refused, never overwritten.
  const [revision] = useState(current);
  // One key for one form, so a retry after a lost answer changes the item once.
  const [clientKey] = useState(newAttemptKey);
  const [reasonCode, setReason] = useState<EditReason>(reason);
  const [reasonText, setReasonText] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const ready = input !== null && (reasonCode !== "other" || reasonText.trim());

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving || !ready || !input) return;
    setSaving(true);
    setError("");
    try {
      const result = await adjust({
        target, kind, input, expectedRevision: revision, clientKey,
        reasonCode, ...(reasonText.trim() ? { reasonText: reasonText.trim() } : {}),
      });
      onDone(result.status === "applied" ? "applied" : "sent");
    } catch (failure) {
      setError(errorText(failure, t("edits.failed")));
      setSaving(false);
    }
  }

  return (
    <form onSubmit={(event) => void save(event)} className="grid gap-3 rounded-xl border border-border p-4" aria-label={title} data-testid={testId}>
      <h3 className="font-semibold">{title}</h3>
      {help ? <p className="text-sm text-muted-foreground">{help}</p> : null}
      {children(saving)}
      <div className="grid gap-1.5">
        <Label htmlFor={`${id}-reason`}>{t("edits.reason")}</Label>
        <SelectField id={`${id}-reason`} className="h-11" disabled={saving} value={reasonCode} onValueChange={(value) => setReason(value as EditReason)}
          options={editReasons.map((option) => ({ value: option, label: t(`edits.reasons.${option}`) }))} />
      </div>
      {reasonCode === "other" ? (
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-other`}>{t("edits.reasonOtherText")}</Label>
          <Input id={`${id}-other`} className="h-11" autoComplete="off" maxLength={300} disabled={saving} value={reasonText} onChange={(event) => setReasonText(event.target.value)} />
        </div>
      ) : null}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" className="h-11" disabled={saving} onClick={onClose}>{t("edits.back")}</Button>
        <Button type="submit" variant={destructive ? "destructive" : "default"} className="h-11" disabled={saving || !ready}>
          {saving ? <Spinner label={t("edits.save")} className="text-current" /> : null}{t(route === "approval" ? "buttons.askManager" : "edits.save")}
        </Button>
      </div>
    </form>
  );
}

/** A later last day (extend), or an earlier one that isn't in the past (shorten), beside the day it has now. */
export function LastDayField({ kind, value, onChange, expiresAt, paused, maxDays, disabled }: {
  kind: "extend" | "shorten"; value: string; onChange: (day: string) => void; expiresAt: number | null; paused: boolean; maxDays: number; disabled: boolean;
}) {
  const { t, date } = useCommerceCopy();
  const id = useId();
  const today = resortTodayIso();
  const lastDay = expiresAt === null ? null : resortTodayIso(lastUsableAt(expiresAt));
  const later = lastDay && lastDay >= today ? addDays(lastDay, 1) : today;
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{t("edits.newLastDay")}</Label>
      <DatePicker id={id} className="h-11" yearSelect value={value} onValueChange={onChange} disabled={disabled}
        min={kind === "extend" ? later : today} max={kind === "extend" ? addDays(today, maxDays) : lastDay ? addDays(lastDay, -1) : undefined} />
      {expiresAt === null ? null : <p className="text-xs text-muted-foreground">{t("vouchers.validUntil", { date: date(lastUsableAt(expiresAt)) })}</p>}
      {paused ? <p className="text-xs text-muted-foreground">{t("edits.pausedDayMoves")}</p> : null}
    </div>
  );
}

/** How the guest agreed, written down with the change. */
export function ConsentField({ label, value, onChange, disabled }: { label?: string; value: string; onChange: (text: string) => void; disabled: boolean }) {
  const { t } = useCommerceCopy();
  const id = useId();
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label ?? t("edits.agreement")}</Label>
      <Input id={id} className="h-11" autoComplete="off" maxLength={300} disabled={disabled} value={value} onChange={(event) => onChange(event.target.value)} />
    </div>
  );
}
