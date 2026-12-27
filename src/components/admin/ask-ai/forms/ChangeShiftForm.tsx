import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { useId, useMemo, useState } from "react";
import { Input } from "@/components/ui/input";
import { useCardFormat } from "@/lib/ask-ai/card-format";
import { Field, PickerSelect, initialArgs, stringArg, useOptional, useReportRequest } from "./marketing-fields";
import type { TaskFormProps } from "./task-forms";

/** "09:00-17:00" from the card's request, as the two time inputs. */
const split = (value: unknown) => {
  const [start = "", end = ""] = typeof value === "string" ? value.split("-") : [];
  return { start, end };
};

/**
 * Change one person's hours on one day: up to two shifts, or a day off. The day's breaks stay (an edited card keeps the
 * breaks it named). The server refuses what the Roster would.
 */
export function ChangeShiftForm({ initial, onChange }: TaskFormProps) {
  const { t } = useCardFormat();
  const optional = useOptional();
  const start = useMemo(() => initialArgs(initial), [initial]);
  const asked = useMemo(() => (Array.isArray(start.shifts) ? start.shifts : undefined), [start]);
  const [staffId, setStaffId] = useState(stringArg(start, "staff_id"));
  const [day, setDay] = useState(stringArg(start, "date"));
  const [dayOff, setDayOff] = useState(asked?.length === 0);
  // The form edits two; a card with more keeps the rest.
  const [shifts, setShifts] = useState(() => [split(asked?.[0]), split(asked?.[1])]);
  const [noBreaks, setNoBreaks] = useState(Array.isArray(start.breaks) && start.breaks.length === 0);
  const ids = { staff: useId(), day: useId(), shift: useId() };
  const staff = useQuery(api.services.admin.listStaff, {});

  const whole = shifts.filter((shift) => shift.start && shift.end);
  const half = shifts.some((shift) => Boolean(shift.start) !== Boolean(shift.end));
  const keptBreaks = Array.isArray(start.breaks) && start.breaks.length ? start.breaks : undefined;
  useReportRequest(staffId && day && (dayOff || (whole.length && !half))
    ? {
      staff_id: staffId, date: day,
      shifts: dayOff ? [] : [...whole.map((shift) => `${shift.start}-${shift.end}`), ...(asked?.slice(2) ?? [])],
      ...(noBreaks ? { breaks: [] } : keptBreaks && !dayOff ? { breaks: keptBreaks } : {}),
    }
    : null, onChange);

  const setShift = (index: number, part: "start" | "end", value: string) =>
    setShifts((now) => now.map((shift, at) => (at === index ? { ...shift, [part]: value } : shift)));

  return (
    <div className="grid gap-4">
      <Field id={ids.staff} label={t("rows.staffMember")}>
        <PickerSelect
          id={ids.staff}
          value={staffId}
          onChange={setStaffId}
          options={staff?.filter((person) => person.status === "active").map((person) => ({ value: person._id as string, label: person.name }))}
          placeholder={t("forms.timeOff.chooseStaff")}
        />
      </Field>
      <Field id={ids.day} label={t("rows.shiftDay")}>
        <Input id={ids.day} type="date" value={day} onChange={(event) => setDay(event.target.value)} className="h-11" />
      </Field>
      <label className="flex min-h-11 items-center gap-3 text-sm">
        <input type="checkbox" className="size-5 accent-primary" checked={dayOff} onChange={(event) => setDayOff(event.target.checked)} />
        {t("values.choice.dayOff")}
      </label>
      {dayOff ? null : (
        <>
          {shifts.map((shift, index) => {
            const name = index === 0 ? t("forms.shift.first") : optional(t("forms.shift.second"));
            return (
              <fieldset key={index} className="grid min-w-0 gap-2">
                <legend className="mb-2 text-sm font-medium leading-none">{name}</legend>
                <div className="grid grid-cols-[repeat(2,minmax(0,1fr))] gap-3">
                  <Field id={`${ids.shift}-${index}-start`} label={t("forms.timeOff.startTime")}>
                    <Input id={`${ids.shift}-${index}-start`} type="time" value={shift.start} onChange={(event) => setShift(index, "start", event.target.value)} className="h-11" />
                  </Field>
                  <Field id={`${ids.shift}-${index}-end`} label={t("forms.timeOff.endTime")}>
                    <Input id={`${ids.shift}-${index}-end`} type="time" value={shift.end} onChange={(event) => setShift(index, "end", event.target.value)} className="h-11" />
                  </Field>
                </div>
              </fieldset>
            );
          })}
          <label className="flex min-h-11 items-center gap-3 text-sm">
            <input type="checkbox" className="size-5 accent-primary" checked={noBreaks} onChange={(event) => setNoBreaks(event.target.checked)} />
            {t("forms.shift.noBreaks")}
          </label>
        </>
      )}
    </div>
  );
}
