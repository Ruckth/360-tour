import { useRef, type ComponentPropsWithoutRef, type RefObject } from "react";
import { cn } from "@/lib/utils";
import { PickerFormControl, usePickerValue, type PickerValueProps } from "./picker-field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./select";

type SelectFieldProps = PickerValueProps & Omit<ComponentPropsWithoutRef<typeof SelectTrigger>,
  "value" | "defaultValue" | "name" | "onChange" | "children"
> & {
  ref?: RefObject<HTMLButtonElement | null>;
  options: readonly { value: string; label: string; disabled?: boolean }[];
  container?: HTMLElement | null;
  autoComplete?: string;
  /** Shown while nothing is chosen. */
  placeholder?: string;
};

const ITEM_PREFIX = "item:";

export function SelectField({
  value, defaultValue, onValueChange, name, required, disabled, options, container,
  ref, className, autoComplete, placeholder, ...triggerProps
}: SelectFieldProps) {
  const localRef = useRef<HTMLButtonElement>(null);
  const trigger = ref ?? localRef;
  const field = usePickerValue({ value, defaultValue, onValueChange });
  const selected = options.find(option => option.value === field.value);

  // Radix reserves "" for its placeholder. Prefix every item so a real empty
  // choice (e.g. "All villas") stays distinct from any value supplied by the app.
  return <>
    <Select
      value={selected ? ITEM_PREFIX + selected.value : ""}
      onValueChange={item => {
        // A surrounding fieldset can become disabled while the portalled list is open.
        if (item.startsWith(ITEM_PREFIX) && !disabled && !trigger.current?.matches(":disabled")) {
          field.change(item.slice(ITEM_PREFIX.length));
        }
      }}
      disabled={disabled}
      autoComplete={autoComplete}
    >
      <SelectTrigger {...triggerProps} ref={trigger} value={selected?.value ?? ""} aria-required={required}
        className={cn("w-full min-w-0 max-md:text-base", className)}>
        <SelectValue placeholder={placeholder}>{selected?.label}</SelectValue>
      </SelectTrigger>
      <SelectContent
        container={container}
        className="max-h-[min(24rem,var(--radix-select-content-available-height))] max-w-[var(--radix-select-content-available-width)] [overflow-wrap:anywhere]"
      >
        {options.map(option => (
          <SelectItem key={option.value} value={ITEM_PREFIX + option.value} disabled={option.disabled}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
    {(name || required) && <PickerFormControl name={name} value={selected?.value ?? ""} disabled={disabled}
      problem={required && !selected?.value ? "Choose an option." : ""} focusRef={trigger} onReset={field.reset} />}
  </>;
}
