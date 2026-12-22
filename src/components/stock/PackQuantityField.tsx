import type { ReactNode } from "react";
import { FieldError, NumberField } from "@/components/admin/marketing/MarketingBits";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { describePack, formatUnits, packOf, parsePackQuantity, unitName, type PackLine, type PackText } from "./purchase-pack";

/**
 * The quantity input for purchasing. Unpacked lines keep one base-unit field. Packed lines read like the display
 * format, "[3] × Bottle + [50] ml", with the conversion and base-unit total underneath (red above `max`).
 * Ids: `${id}` packs or quantity, `${id}-loose`, `${id}-hint`, `${id}-total`, `${id}-err`.
 */
export function PackQuantityField({
  id, label, line, value, onChange, error, hint, max, disabled, placeholder, className, name, sayName = false,
}: {
  id: string;
  label: ReactNode;
  line: PackLine;
  value: PackText;
  onChange: (patch: Partial<PackText>) => void;
  error?: string;
  hint?: ReactNode;
  /** Base units allowed. Packed lines turn the total red above it. */
  max?: number;
  disabled?: boolean;
  /** Unpacked lines only. */
  placeholder?: string;
  className?: string;
  /** The item the box counts: what a scan message calls it. */
  name?: string;
  /** Say `name` in the box's accessible name too, where nothing else around the box does. */
  sayName?: boolean;
}) {
  const pack = packOf(line);
  const parsed = pack ? parsePackQuantity(value, line, { allowZero: true }) : undefined;
  const total = parsed?.ok ? parsed.value ?? 0 : 0;
  const over = max !== undefined && total > max;
  const describedBy = [error && `${id}-err`, hint && `${id}-hint`, pack && `${id}-total`].filter(Boolean).join(" ") || undefined;
  const input = { disabled, "aria-invalid": error ? true : undefined, "aria-describedby": describedBy, "data-scan-name": name } as const;
  // The words on screen stay as they are; the box's own name also says which item it is.
  const item = sayName && name ? <span className="sr-only">: {name}</span> : null;
  const named = (words: string) => (sayName && name ? `${name}: ${words}` : words);
  const hintText = hint ? <p id={`${id}-hint`} className="text-xs text-muted-foreground">{hint}</p> : null;

  if (!pack) {
    return (
      <div className={cn("grid gap-1.5", className)}>
        <Label htmlFor={id}>{label}{item}</Label>
        <NumberField id={id} value={value.quantityText} placeholder={placeholder ?? "0"} {...input}
          onChange={event => onChange({ quantityText: event.target.value })} />
        {hintText}
        <FieldError id={`${id}-err`}>{error}</FieldError>
      </div>
    );
  }
  const unit = unitName(line);
  return (
    <fieldset className={cn("grid min-w-0 gap-1.5", className)}>
      <legend className="mb-1.5 text-sm font-medium leading-none text-foreground">{label}{item}</legend>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-sm text-foreground">
        <div className="w-20">
          <NumberField id={id} aria-label={named(`${pack.label}, ${formatUnits(pack.size, line)} each`)} placeholder="0" value={value.quantityText}
            {...input} onChange={event => onChange({ quantityText: event.target.value })} />
        </div>
        <label htmlFor={id} className="break-words">× {pack.label}</label>
        <span aria-hidden className="text-muted-foreground">+</span>
        <div className="w-20">
          <NumberField id={`${id}-loose`} aria-label={named(`Loose ${unit}`)} placeholder="0" value={value.looseText ?? ""}
            {...input} onChange={event => onChange({ looseText: event.target.value })} />
        </div>
        <label htmlFor={`${id}-loose`} className="break-words">{unit}</label>
      </div>
      <p id={`${id}-total`} className={cn("text-xs tabular-nums", over ? "font-medium text-destructive" : "text-muted-foreground")}>
        {describePack(pack, line)}
        {total > 0 ? ` · Total ${formatUnits(total, line)}` : ""}
        {over ? ` · more than the ${formatUnits(max, line)} allowed` : ""}
      </p>
      {hintText}
      <FieldError id={`${id}-err`}>{error}</FieldError>
    </fieldset>
  );
}
