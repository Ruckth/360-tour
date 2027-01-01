import { Check } from "lucide-react";
import { useId } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

export type ReasonFieldProps = {
  value: string;
  onChange: (value: string) => void;
  /** Quick reasons. Tapping one sets the text; staff can still edit it. */
  chips: readonly string[];
  label?: string;
  /** What the chips group is called to a screen reader (default "Quick reason", from `label`). */
  chipsLabel?: string;
  id?: string;
  disabled?: boolean;
  required?: boolean;
  error?: string | null;
  placeholder?: string;
  /** The longest reason the server keeps. */
  maxLength?: number;
  /** Smaller chips and a screen-reader-only label, for a reason inside a tight panel. */
  compact?: boolean;
  /**
   * false: only the chips, labelled by `label`, for a panel that keeps its own-text field
   * elsewhere (e.g. under "More"). The caller then supplies that field.
   */
  showInput?: boolean;
  className?: string;
};

/** A reason field with quick reasons to press, flat until one is picked. */
export function ReasonField({
  value,
  onChange,
  chips,
  label = "Reason",
  chipsLabel,
  id,
  disabled = false,
  required = true,
  error,
  placeholder = "Pick one or type",
  maxLength,
  compact = false,
  showInput = true,
  className,
}: ReasonFieldProps) {
  const autoId = useId();
  const inputId = id ?? `reason-${autoId}`;
  const errorId = `${inputId}-error`;
  const current = value.trim();

  return (
    <div className={cn("grid gap-2", className)}>
      {showInput ? (
        <Label htmlFor={inputId} className={cn(compact && "sr-only")}>{label}</Label>
      ) : (
        <p id={`${inputId}-label`} className={cn("text-sm leading-none font-medium", compact && "sr-only")}>{label}</p>
      )}
      {chips.length > 0 ? (
        <div role="group" {...(showInput ? { "aria-label": chipsLabel ?? `Quick ${label.toLowerCase()}` } : { "aria-labelledby": `${inputId}-label` })} className={cn("flex flex-wrap", compact ? "-mx-2.5" : "-mx-3")}>
          {chips.map((chip) => {
            const pressed = current === chip;
            return (
              <button
                key={chip}
                type="button"
                aria-pressed={pressed}
                disabled={disabled}
                onClick={() => onChange(chip)}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-lg font-semibold whitespace-nowrap transition-colors pointer-coarse:min-h-11 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-45",
                  compact ? "min-h-8 px-2.5 text-xs" : "min-h-10 px-3 text-sm",
                  pressed ? "bg-foreground text-background" : "hover:bg-muted",
                )}
              >
                {pressed ? <Check aria-hidden className="size-3.5 shrink-0" /> : null}
                {chip}
              </button>
            );
          })}
        </div>
      ) : null}
      {showInput ? <Input
        id={inputId}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        required={required}
        aria-required={required ? "true" : undefined}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        disabled={disabled}
        placeholder={placeholder}
        maxLength={maxLength}
        autoComplete="off"
        className={cn(error && "border-destructive focus-visible:ring-destructive")}
      /> : null}
      {error ? (
        <p id={errorId} className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
