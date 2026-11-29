"use client";

import { Check } from "lucide-react";
import { useRef, type KeyboardEvent } from "react";
import { CALENDAR_COLOR_KEYS, isCalendarColorKey, type CalendarColorKey } from "convex/shared/calendarColors";
import { presetColor, storedColor } from "@/lib/admin/calendar-colors";
import { useTranslations } from "@/platform/intl";
import { cn } from "@/lib/utils";

/**
 * The preset calendar colours as one radio group (arrow keys move, Space/Enter picks). A colour
 * saved before the presets shows as an extra "Current colour" swatch until another is picked.
 * `allowAutomatic` adds a first "Automatic" choice whose value is null.
 */
export function CalendarColorPicker({ label, value, onChange, name, allowAutomatic = false, disabled }: {
  label: string;
  value: string | null;
  onChange: (value: CalendarColorKey | string | null) => void;
  /** Mirrors the value into a hidden input for forms read with FormData. */
  name?: string;
  allowAutomatic?: boolean;
  disabled?: boolean;
}) {
  const t = useTranslations("Commerce.calendar");
  const legacy = value && !isCalendarColorKey(value) && storedColor(value) ? value : null;
  const options: Array<{ value: string | null; label: string; color?: string }> = [
    ...(allowAutomatic ? [{ value: null, label: t("automatic") }] : []),
    ...(legacy ? [{ value: legacy, label: t("currentColour"), color: legacy }] : []),
    ...CALENDAR_COLOR_KEYS.map((key) => ({ value: key, label: t(`colours.${key}`), color: presetColor(key) })),
  ];
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);
  const selected = Math.max(0, options.findIndex((option) => option.value === value));

  function onKeyDown(event: KeyboardEvent, index: number) {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const next = (index + step + options.length) % options.length;
    buttons.current[next]?.focus();
    onChange(options[next].value);
  }

  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-1.5">
      {name ? <input type="hidden" name={name} value={value ?? ""} /> : null}
      {options.map((option, index) => {
        const checked = index === selected;
        return (
          <button
            key={option.value ?? "automatic"}
            ref={(element) => { buttons.current[index] = element; }}
            type="button"
            role="radio"
            aria-checked={checked}
            aria-label={option.label}
            title={option.label}
            tabIndex={checked ? 0 : -1}
            disabled={disabled}
            onClick={() => onChange(option.value)}
            onKeyDown={(event) => onKeyDown(event, index)}
            className={cn(
              "relative flex size-9 items-center justify-center rounded-full border border-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:opacity-50 pointer-coarse:size-11",
              checked && "ring-2 ring-foreground ring-offset-2 ring-offset-background",
              option.color ? "" : "bg-[conic-gradient(var(--calendar-blue),var(--calendar-teal),var(--calendar-amber),var(--calendar-pink),var(--calendar-blue))]",
            )}
            style={option.color ? { backgroundColor: option.color } : undefined}
          >
            {checked ? <Check aria-hidden className="size-4 text-white drop-shadow dark:text-slate-950" /> : null}
          </button>
        );
      })}
    </div>
  );
}
