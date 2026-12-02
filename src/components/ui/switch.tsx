import type { ComponentProps } from "react";

type SwitchProps = Omit<ComponentProps<"input">, "type" | "role" | "className" | "checked" | "defaultChecked" | "onChange"> & {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
};

export function Switch({ checked, onCheckedChange, ...props }: SwitchProps) {
  return (
    <span className="relative inline-flex h-11 w-11 shrink-0 items-center justify-center">
      <input
        {...props}
        type="checkbox"
        role="switch"
        checked={checked}
        onChange={(event) => onCheckedChange(event.currentTarget.checked)}
        className="peer absolute inset-0 z-10 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
      />
      <span aria-hidden className="h-6 w-10 rounded-full bg-muted-foreground/70 peer-checked:bg-foreground peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-disabled:opacity-50" />
      <span aria-hidden className="pointer-events-none absolute left-1 size-5 rounded-full bg-background shadow-sm transition-transform peer-checked:translate-x-4 peer-disabled:opacity-50" />
    </span>
  );
}
