import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { dayPayAmount, dayPayLimit, parseQuantity, quantityText, quantityWords } from "convex/shared/staffPay/dayPay";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { formatDateRange } from "@/shared/format";
import { errorText } from "@/shared/format/errors";
import { baht } from "./staff-pay-copy";

type Suggestion = NonNullable<FunctionReturnType<typeof api.services.pay.months.dayPay>>;
/** `topUp`: what closing the month adds to reach their guaranteed minimum. Day pay doesn't count towards it, as a bonus typed by hand doesn't. */
type Of = { staffId: Id<"staff">; month: string; name: string; topUp: number; onSaved: (message: string) => void };

/**
 * Day or hour pay for a month that has ended, from the roster: what was rostered less time off, times the rate. The owner
 * may change the number; only the button adds it, as one pay line. Nothing shows once it is added or the month is closed.
 */
export function DayPaySuggestion(of: Of) {
  const found = useQuery(api.services.pay.months.dayPay, { staffId: of.staffId, month: of.month });
  return found && !found.added ? <DayPayForm {...of} found={found} /> : null;
}

const UNIT = { day: "days", hour: "hours" } as const;

function DayPayForm({ staffId, month, name, topUp, onSaved, found: { stretches, unknown } }: Of & { found: Suggestion }) {
  const id = useId();
  const add = useMutation(api.services.pay.months.addDayPayLine);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const rows = stretches.map((row) => {
    const text = typed[row.from] ?? quantityText(row.quantity), quantity = parseQuantity(text);
    return { ...row, text, quantity: quantity !== null && quantity <= dayPayLimit(row) ? quantity : null };
  });
  const total = rows.reduce((sum, { rate, quantity }) => sum + (quantity === null ? 0 : dayPayAmount({ rate, quantity })), 0);
  const kind = rows.every((row) => row.unit === "hour") ? "Hour" : "Day";

  async function save() {
    const ready = rows.flatMap(({ from, unit, rate, quantity }) => quantity === null ? [] : [{ from, unit, rate, quantity }]);
    const wrong = rows.find((row) => row.quantity === null);
    if (wrong) return setError(`Enter 0–${quantityText(dayPayLimit(wrong))} ${UNIT[wrong.unit]}.`);
    setSaving(true);
    setError("");
    try {
      await add({ staffId, month, stretches: ready });
      onSaved(`${kind} pay of ${baht(total)} added for ${name}.`);
    } catch (err) {
      setError(errorText(err, "Couldn’t add it. Try again."));
      setSaving(false);
    }
  }

  return (
    <section aria-label={`${name}’s ${kind.toLowerCase()} pay from the roster`} className="grid gap-2">
      {rows.map((row) => (
        <div key={row.from} className="grid gap-1">
          <Label htmlFor={`${id}-${row.from}`}>
            {rows.length > 1 ? `${formatDateRange(row.from, row.to)}: ` : ""}
            {row.rostered ? `${quantityWords(row.rostered, row.unit)} on the roster, ${quantityText(row.off)} off:` : `No shifts on the roster. Enter the ${UNIT[row.unit]}:`}
          </Label>
          <span className="flex flex-wrap items-center gap-2 tabular-nums">
            <Input id={`${id}-${row.from}`} inputMode="decimal" autoComplete="off" className="w-20 text-end" value={row.text} disabled={saving}
              onChange={(event) => setTyped((now) => ({ ...now, [row.from]: event.target.value }))} />
            <span>× {baht(row.rate)} = <span className="font-medium">{row.quantity === null ? "…" : baht(dayPayAmount({ rate: row.rate, quantity: row.quantity }))}</span></span>
          </span>
        </div>
      ))}
      {unknown ? <p className="text-xs text-amber-800 dark:text-amber-300">The roster has no record for {unknown === 1 ? "1 of these days" : `${unknown} of these days`}: the usual weekly shifts are counted instead. Check the number.</p> : null}
      {topUp ? <p className="text-xs text-muted-foreground">The {baht(topUp)} top-up to their guaranteed minimum is added as well: {kind.toLowerCase()} pay doesn’t count towards it.</p> : null}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <div>
        <Button size="sm" variant="outline" className="h-auto min-h-9 max-w-full whitespace-normal py-1" disabled={saving || !total} onClick={() => void save()}>
          {saving ? <Spinner label="Saving" className="text-current" /> : null}
          Add {kind.toLowerCase()} pay of {baht(total)}
        </Button>
      </div>
    </section>
  );
}
