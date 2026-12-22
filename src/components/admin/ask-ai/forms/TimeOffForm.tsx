import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { useEffect, useId, useMemo, useState } from "react";
import { Input } from "@/components/ui/input";
import { useCardFormat } from "@/lib/ask-ai/card-format";
import { Field, PickerSelect, initialArgs, requestText, stringArg, useOptional } from "./marketing-fields";
import type { TaskFormProps } from "./task-forms";

/**
 * Record a staff member's time off: the person, the first and last day, optional times (empty for whole days) and why.
 * The server refuses while booked appointments are in the way.
 */
export function TimeOffForm({ initial, onChange }: TaskFormProps) {
  const { t } = useCardFormat();
  const optional = useOptional();
  const start = useMemo(() => initialArgs(initial), [initial]);
  const [staffId, setStaffId] = useState(stringArg(start, "staff_id"));
  const [first, setFirst] = useState(stringArg(start, "first_day"));
  const [last, setLast] = useState(stringArg(start, "last_day"));
  const [startTime, setStartTime] = useState(stringArg(start, "start_time"));
  const [endTime, setEndTime] = useState(stringArg(start, "end_time"));
  const [reason, setReason] = useState(stringArg(start, "reason"));
  const ids = { staff: useId(), first: useId(), last: useId(), start: useId(), end: useId(), reason: useId() };
  const staff = useQuery(api.services.admin.listStaff, {});

  const request = requestText(staffId && first && (!last || last >= first) && reason.trim()
    ? {
      staff_id: staffId, first_day: first, reason: reason.trim(),
      ...(last ? { last_day: last } : {}), ...(startTime ? { start_time: startTime } : {}), ...(endTime ? { end_time: endTime } : {}),
    }
    : null);
  useEffect(() => {
    onChange(request === null ? null : (JSON.parse(request) as unknown));
  }, [request, onChange]);

  return (
    <div className="grid gap-4">
      <Field id={ids.staff} label={t("rows.staffMember")}>
        <PickerSelect
          id={ids.staff}
          value={staffId}
          onChange={setStaffId}
          options={staff?.map((person) => ({ value: person._id as string, label: person.name }))}
          placeholder={t("forms.timeOff.chooseStaff")}
        />
      </Field>
      <Field id={ids.first} label={t("rows.firstDay")}>
        <Input id={ids.first} type="date" value={first} onChange={(event) => setFirst(event.target.value)} className="h-11" />
      </Field>
      <Field id={ids.last} label={optional(t("rows.lastDay"))}>
        <Input id={ids.last} type="date" value={last} min={first || undefined} onChange={(event) => setLast(event.target.value)} className="h-11" />
      </Field>
      <Field id={ids.start} label={optional(t("forms.timeOff.startTime"))} hint={t("forms.timeOff.timesHint")}>
        <Input id={ids.start} type="time" value={startTime} onChange={(event) => setStartTime(event.target.value)} aria-describedby={`${ids.start}-hint`} className="h-11" />
      </Field>
      <Field id={ids.end} label={optional(t("forms.timeOff.endTime"))}>
        <Input id={ids.end} type="time" value={endTime} onChange={(event) => setEndTime(event.target.value)} className="h-11" />
      </Field>
      <Field id={ids.reason} label={t("rows.reason")}>
        <Input id={ids.reason} value={reason} onChange={(event) => setReason(event.target.value)} maxLength={200} autoComplete="off" placeholder={t("forms.timeOff.reasonPlaceholder")} className="h-11" />
      </Field>
    </div>
  );
}
