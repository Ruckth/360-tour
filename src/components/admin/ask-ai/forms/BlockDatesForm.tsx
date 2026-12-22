import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { useEffect, useId, useMemo, useState } from "react";
import { Input } from "@/components/ui/input";
import { useCardFormat } from "@/lib/ask-ai/card-format";
import { Field, PickerSelect, initialArgs, requestText, stringArg } from "./marketing-fields";
import type { TaskFormProps } from "./task-forms";

/**
 * Block one villa's dates: the villa, the first and the last night, and why. The server refuses nights already taken and
 * says by what.
 */
export function BlockDatesForm({ initial, onChange }: TaskFormProps) {
  const { t } = useCardFormat();
  const start = useMemo(() => initialArgs(initial), [initial]);
  const [villaId, setVillaId] = useState(stringArg(start, "villa_id"));
  const [first, setFirst] = useState(stringArg(start, "first_night"));
  const [last, setLast] = useState(stringArg(start, "last_night"));
  const [reason, setReason] = useState(stringArg(start, "reason"));
  const ids = { villa: useId(), first: useId(), last: useId(), reason: useId() };
  const villas = useQuery(api.marketing.queries.catalog, {});

  const request = requestText(villaId && first && last && last >= first && reason.trim()
    ? { villa_id: villaId, first_night: first, last_night: last, reason: reason.trim() }
    : null);
  useEffect(() => {
    onChange(request === null ? null : (JSON.parse(request) as unknown));
  }, [request, onChange]);

  return (
    <div className="grid gap-4">
      <Field id={ids.villa} label={t("rows.blockVilla")}>
        <PickerSelect
          id={ids.villa}
          value={villaId}
          onChange={setVillaId}
          options={villas?.filter((villa) => villa.status !== "archived").map((villa) => ({ value: villa._id as string, label: villa.name }))}
          placeholder={t("forms.blockDates.chooseVilla")}
        />
      </Field>
      <Field id={ids.first} label={t("rows.firstNight")}>
        <Input id={ids.first} type="date" value={first} onChange={(event) => setFirst(event.target.value)} className="h-11" />
      </Field>
      <Field id={ids.last} label={t("rows.lastNight")} hint={t("forms.blockDates.lastHint")}>
        <Input id={ids.last} type="date" value={last} min={first || undefined} onChange={(event) => setLast(event.target.value)} aria-describedby={`${ids.last}-hint`} className="h-11" />
      </Field>
      <Field id={ids.reason} label={t("rows.reason")}>
        <Input id={ids.reason} value={reason} onChange={(event) => setReason(event.target.value)} maxLength={200} autoComplete="off" placeholder={t("forms.blockDates.reasonPlaceholder")} className="h-11" />
      </Field>
    </div>
  );
}
