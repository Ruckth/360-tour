import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { expectedCash } from "convex/shared/cashCount";
import { satangToBaht } from "convex/shared/money";
import { resortMidnight } from "convex/shared/time";
import { useId, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { InputGroup } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { parseMoneyInput } from "@/lib/money-input";
import { errorText } from "@/shared/format/errors";
import { formatMoney } from "@/shared/format";
import { staffDate, staffTime } from "@/shared/format/dates";
import { personLabel } from "../person-label";

export type Day = NonNullable<FunctionReturnType<typeof api.pos.cashCounts.day>>;
type Count = Day["counts"][number];

const amountText = (satang: number) => String(satangToBaht(satang));
/** An empty start is no change in the drawer; an empty count is not a count. */
const amountOf = (text: string) => parseMoneyInput(text.trim() || "x");

/** The two amounts somebody types before anything else is said. `sums`: what a manager may see beside it. */
export function CountForm({ day, start, sums, colleague, onTyping, onSaved, onCancel }: {
  day: string; start: Day["start"]; sums: Day["expected"]; colleague: Count | null;
  onTyping: (typed: boolean) => void; onSaved: () => void; onCancel?: () => void;
}) {
  const id = useId();
  const save = useMutation(api.pos.cashCounts.count);
  const [counted, setCounted] = useState("");
  const [typedFloat, setFloat] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<{ field?: "counted" | "float"; text: string } | null>(null);
  // The same amounts sent again after a lost answer are the same count.
  const sent = useRef({ values: "", key: "" });
  const float = typedFloat ?? (start?.amount ? amountText(start.amount) : "");
  const floatSatang = float.trim() ? amountOf(float) : 0;

  function type(next: { counted?: string; float?: string }) {
    const now = { counted: next.counted ?? counted, float: next.float ?? typedFloat };
    setCounted(now.counted);
    setFloat(now.float);
    setError(null);
    onTyping(now.counted !== "" || now.float !== null);
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const amount = amountOf(counted), field = Number.isNaN(amount) ? "counted" : Number.isNaN(floatSatang) ? "float" : undefined;
    if (field) {
      setError({ field, text: "Type the amount in baht, for example 1250 or 1250.50." });
      document.getElementById(`${id}-${field}`)?.focus();
      return;
    }
    const values = `${day}:${amount}:${floatSatang}`;
    if (sent.current.values !== values) sent.current = { values, key: crypto.randomUUID() };
    setPending(true);
    try {
      await save({ day, counted: amount, float: floatSatang, clientKey: sent.current.key });
      onSaved();
    } catch (cause) {
      setError({ text: errorText(cause, "Could not save the count. Try again.") });
      setPending(false);
    }
  }
  const field = (name: "counted" | "float", label: string, value: string, hint?: string) => (
    <div className="grid gap-1.5">
      <Label htmlFor={`${id}-${name}`}>{label}</Label>
      <InputGroup prefix="฿" invalid={error?.field === name}>
        <input id={`${id}-${name}`} inputMode="decimal" autoComplete="off" value={value} disabled={pending} maxLength={16}
          aria-invalid={error?.field === name} aria-describedby={[hint && `${id}-${name}-hint`, error?.field === name && `${id}-error`].filter(Boolean).join(" ") || undefined}
          onChange={(event) => type({ [name]: event.target.value })} className="px-3 text-base tabular-nums" />
      </InputGroup>
      {hint ? <p id={`${id}-${name}-hint`} className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );

  return (
    <form onSubmit={(event) => void submit(event)} noValidate aria-label="Count the drawer" className="grid gap-4">
      {colleague ? <p className="text-sm">{personLabel(colleague.by)} counted at {staffTime(colleague.at)}. Your count corrects it; both stay.</p> : null}
      {field("counted", "Cash in the drawer", counted, sums ? undefined : "Count first. What was expected shows once you save.")}
      {field("float", "Change that was in it at the start of the day", float,
        !start ? "Leave it empty if there was none." : start.day === day ? "As in the count before." : `What the count on ${staffDate(resortMidnight(start.day), { weekday: true })} left.`)}
      {sums && !Number.isNaN(floatSatang) ? (
        <p className="text-sm tabular-nums">Expected in the drawer: <span className="font-semibold">{formatMoney(expectedCash({ float: floatSatang, methods: sums.methods }))}</span></p>
      ) : null}
      {error ? <p id={`${id}-error`} role="alert" className="text-sm text-destructive">{error.text}</p> : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" disabled={pending} className="min-h-11">{pending ? "Saving…" : "Save the count"}</Button>
        {onCancel ? <Button variant="ghost" className="min-h-11" disabled={pending} onClick={onCancel}>Cancel</Button> : null}
      </div>
    </form>
  );
}
