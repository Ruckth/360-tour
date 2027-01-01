import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { lastOf, type PastVisit } from "./use-last";
import { PICK } from "../../look";

export type Pressure = "gentle" | "medium" | "firm";
const PRESSURES: readonly [Pressure, string][] = [["gentle", "Gentle"], ["medium", "Medium"], ["firm", "Firm"]];

type Picked = { pressure: Pressure | null; scent: string | null };

export type Choices = {
  pressure: Pressure | null; scent: string | null; gentle: boolean; scents: readonly string[];
  asked: readonly { key: "pressure" | "scent"; value: string; from: "booking" | "visit" }[];
};

const FROM = { booking: "Answered when booking", visit: "Answered on the form" };

/**
 * What is shown as chosen and where it came from: saved on this visit, else what the customer already
 * answered for it, else last time's. A doctor's "gentle only" wins over all of them.
 */
export function shownChoices(saved: Choices, earlier: readonly PastVisit[]) {
  const last = lastOf(earlier);
  const asked = (key: "pressure" | "scent") => saved.asked.find((item) => item.key === key);
  const offered = saved.pressure ?? (asked("pressure")?.value as Pressure | undefined) ?? last.pressure;
  // A saved choice that is still the customer's answer says so too.
  const from = (key: "pressure" | "scent", chosen: string | null, fromLast: boolean) => {
    const answer = asked(key);
    if (chosen) return answer?.value === chosen ? FROM[answer.from] : "";
    return answer ? FROM[answer.from] : fromLast ? "From last time" : "";
  };
  return {
    pressure: saved.gentle ? "gentle" as const : offered,
    scent: saved.scent ?? asked("scent")?.value ?? last.scent,
    pressureFrom: saved.gentle ? "" : from("pressure", saved.pressure, !!last.pressure),
    scentFrom: from("scent", saved.scent, !!last.scent),
  };
}

function Choice({ label, from, options, value, disabled, onPick }: {
  label: string; from: string; options: readonly (readonly [string, string])[]; value: string | null;
  disabled: (option: string) => boolean; onPick: (option: string) => void;
}) {
  return (
    <div role="group" aria-label={label} className="grid min-w-0 gap-1.5">
      <p className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-sm"><span className="font-semibold">{label}</span>{from ? <span className="text-xs text-muted-foreground">{from}</span> : null}</p>
      <div className="flex min-w-0 flex-wrap gap-2">
        {options.map(([option, words]) => (
          <Button key={option} type="button" size="sm" variant="ghost" className={cn(PICK, "h-auto min-h-11 min-w-11 whitespace-normal")}
            aria-pressed={value === option} disabled={disabled(option)} onClick={() => onPick(option)}>{words}</Button>
        ))}
      </div>
    </div>
  );
}

export default function PressureScent({ choices, earlier, busy = false, hide, onPick }: {
  choices: Choices; earlier: readonly PastVisit[]; busy?: boolean;
  /** Asked elsewhere on the step. */
  hide?: ReadonlySet<string>;
  /** The whole choice as now shown, with the tapped one changed, and the tapped one alone. */
  onPick: (next: Picked, tapped: Partial<Picked>) => void;
}) {
  const shown = shownChoices(choices, earlier);
  const scents = [...new Set([...choices.scents, ...(shown.scent ? [shown.scent] : [])])];
  return (
    <div className="grid min-w-0 gap-3">
      {hide?.has("pressure") ? null : <Choice label="Pressure" from={shown.pressureFrom} options={PRESSURES} value={shown.pressure}
        disabled={(option) => busy || choices.gentle && option !== "gentle"} onPick={(option) => onPick({ pressure: option as Pressure, scent: shown.scent }, { pressure: option as Pressure })} />}
      {hide?.has("scent") ? null : <Choice label="Scent" from={shown.scentFrom} options={scents.map((scent) => [scent, scent] as const)} value={shown.scent}
        disabled={() => busy} onPick={(scent) => onPick({ pressure: shown.pressure, scent }, { scent })} />}
    </div>
  );
}
