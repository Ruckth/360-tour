import { ArrowDown, ArrowUp, Check } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { Claimant, Rate } from "convex/shared/referralProgram";
import { Button } from "@/components/ui/button";
import { InfoTip } from "@/components/ui/info-tip";
import { QuantityStepper } from "@/components/ui/quantity-stepper";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import { CLAIMANT, LANGUAGE, baht, percentText } from "../programme-copy";

/** The small editors the Settings rows open into. Money is satang, percentages bps. */

export function Field({ label, children, className }: { label: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={cn("grid content-start gap-1.5", className)}>
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}

export function Num({ value, onChange, min = 0, max, step = 1, format = String, label }: {
  value: number; onChange: (value: number) => void; min?: number; max: number; step?: number; format?: (value: number) => string; label: string;
}) {
  return (
    <QuantityStepper
      value={value} min={min} max={max} step={step} formatValue={format} onChange={onChange}
      decreaseLabel={`Lower ${label}`} increaseLabel={`Raise ${label}`} limitMessage={`${format(max)} at most`}
    />
  );
}

export type ChipOption<T extends string> = { id: T; label: ReactNode; icon?: ReactNode; unavailable?: string };

/**
 * Several on at once (ToggleGroup is single-choice): pills in the ReasonField chip look. One stays on
 * unless `minOne` is false (a set of checks that may all be off). An unavailable option shows disabled
 * with an ⓘ saying why.
 */
export function Chips<T extends string>({ label, value, options, onChange, disabled, minOne = true }: {
  label: string; value: readonly T[]; options: ChipOption<T>[]; onChange: (value: T[]) => void; disabled?: boolean; minOne?: boolean;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap items-center gap-1.5">
      {options.map((option) => {
        const on = value.includes(option.id);
        const last = minOne && on && value.length === 1;
        const chip = (
          <button
            key={option.id}
            type="button"
            aria-pressed={on}
            disabled={disabled || last || Boolean(option.unavailable)}
            title={last ? "Keep at least one" : undefined}
            onClick={() => {
              const next = on ? value.filter((id) => id !== option.id) : [...value, option.id];
              onChange(options.map((o) => o.id).filter((id) => next.includes(id)));
            }}
            className={cn(
              "inline-flex min-h-8 items-center gap-1.5 rounded-full border px-3 text-xs font-semibold whitespace-nowrap transition-colors pointer-coarse:min-h-11 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed",
              option.unavailable && "border-dashed opacity-60",
              on ? "border-foreground bg-foreground text-background" : "border-border bg-muted text-foreground hover:border-foreground/40",
            )}
          >
            {on ? <Check aria-hidden className="size-3.5" /> : null}
            {option.icon}
            {option.label}
          </button>
        );
        return option.unavailable ? (
          <span key={option.id} className="inline-flex items-center gap-0.5">
            {chip}
            <InfoTip label={`Why ${typeof option.label === "string" ? option.label : option.id} is unavailable`}>{option.unavailable}</InfoTip>
          </span>
        ) : chip;
      })}
    </div>
  );
}

type Amount = { kind: "fixed"; amount: number } | { kind: "percent"; bps: number };

/** Fixed ฿ or a whole percent (friend offers, the inviter's reward). */
export function AmountEditor({ value, onChange, label, fixed, percent }: {
  value: Amount; onChange: (value: Amount) => void; label: string;
  fixed: { min: number; max: number; step: number; start: number }; percent: { max: number; start: number };
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <ToggleGroup
        variant="segmented" tone="subtle" sizing="fit" aria-label={`${label} as`} value={value.kind}
        onValueChange={(kind) => onChange(kind === value.kind ? value : kind === "fixed" ? { kind, amount: fixed.start } : { kind, bps: percent.start })}
      >
        <ToggleGroupItem value="fixed">Fixed ฿</ToggleGroupItem>
        <ToggleGroupItem value="percent">Percent</ToggleGroupItem>
      </ToggleGroup>
      {value.kind === "fixed"
        ? <Num value={value.amount} min={fixed.min} max={fixed.max} step={fixed.step} format={baht} onChange={(amount) => onChange({ kind: "fixed", amount })} label={label} />
        : <Num value={value.bps} min={100} max={percent.max} step={100} format={percentText} onChange={(bps) => onChange({ kind: "percent", bps })} label={label} />}
    </div>
  );
}

/** A partner rate: a percent in 0.5% steps, a fixed ฿ paid once per sale, or off. */
export function RateEditor({ rate, onChange, label }: { rate: Rate; onChange: (rate: Rate) => void; label: string }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <ToggleGroup
        variant="segmented" tone="subtle" sizing="fit" aria-label={`${label} as`} value={rate.kind}
        onValueChange={(kind) => onChange(kind === rate.kind ? rate : kind === "percent" ? { kind, bps: 1000 } : kind === "fixed" ? { kind, amount: 20_000 } : { kind })}
      >
        <ToggleGroupItem value="percent">%</ToggleGroupItem>
        <ToggleGroupItem value="fixed">฿ a sale</ToggleGroupItem>
        <ToggleGroupItem value="off">Off</ToggleGroupItem>
      </ToggleGroup>
      {rate.kind === "percent" ? <Num value={rate.bps} min={50} max={3000} step={50} format={percentText} onChange={(bps) => onChange({ kind: "percent", bps })} label={label} /> : null}
      {rate.kind === "fixed" ? <Num value={rate.amount} min={5_000} max={500_000} step={5_000} format={baht} onChange={(amount) => onChange({ kind: "fixed", amount })} label={label} /> : null}
    </div>
  );
}

type Message = { en: string; th: string; zh: string };

/** The share message in each language, with placeholders to add and a filled-in preview. */
export function MessageEditor({ value, onChange, preview }: { value: Message; onChange: (value: Message) => void; preview: (text: string) => string }) {
  const [lang, setLang] = useState<keyof Message>("en");
  return (
    <div className="grid gap-2">
      <ToggleGroup variant="segmented" tone="subtle" sizing="fit" aria-label="Message language" value={lang} onValueChange={setLang}>
        {(Object.keys(LANGUAGE) as (keyof Message)[]).map((l) => <ToggleGroupItem key={l} value={l}>{LANGUAGE[l]}</ToggleGroupItem>)}
      </ToggleGroup>
      <Textarea
        aria-label={`Share message in ${LANGUAGE[lang]}`} lang={lang} className="min-h-16" maxLength={280}
        value={value[lang]} onChange={(event) => onChange({ ...value, [lang]: event.target.value })}
      />
      <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        Add
        {["{name}", "{offer}", "{resort}", "{link}"].map((tag) => (
          <Button key={tag} type="button" size="sm" variant="outline" className="h-7 px-2 font-mono text-xs" onClick={() => onChange({ ...value, [lang]: `${value[lang]} ${tag}`.trim() })}>{tag}</Button>
        ))}
      </div>
      <p className="rounded-md bg-muted/60 px-2.5 py-1.5 text-xs [overflow-wrap:anywhere]" lang={lang}>{preview(value[lang])}</p>
    </div>
  );
}

/** Who wins a shared booking: an ordered list moved with ↑ and ↓, not a drag. */
export function OrderEditor({ value, onChange }: { value: Claimant[]; onChange: (value: Claimant[]) => void }) {
  return (
    <ol className="m-0 grid list-none gap-1 p-0">
      {value.map((claimant, index) => {
        const move = (to: number) => {
          const next = [...value];
          next.splice(index, 1);
          next.splice(to, 0, claimant);
          onChange(next);
        };
        return (
          <li key={claimant} className="flex items-center gap-2 text-sm">
            <span className="w-5 text-center font-semibold tabular-nums text-muted-foreground">{index + 1}</span>
            <span className="min-w-0 flex-1">{CLAIMANT[claimant]}</span>
            <Button type="button" size="icon" variant="ghost" className="size-9" disabled={index === 0} aria-label={`Move ${CLAIMANT[claimant].toLowerCase()} up`} onClick={() => move(index - 1)}><ArrowUp className="size-4" /></Button>
            <Button type="button" size="icon" variant="ghost" className="size-9" disabled={index === value.length - 1} aria-label={`Move ${CLAIMANT[claimant].toLowerCase()} down`} onClick={() => move(index + 1)}><ArrowDown className="size-4" /></Button>
          </li>
        );
      })}
    </ol>
  );
}

/** A choice the build can't offer yet: shown, switched off, with the reason behind ⓘ. */
export function Unavailable({ label, children }: { label: string; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
      <span className="rounded-full border border-dashed border-border px-3 py-1.5 font-semibold opacity-60">{label}</span>
      <InfoTip label={`Why ${label.toLowerCase()} is unavailable`}>{children}</InfoTip>
    </span>
  );
}
