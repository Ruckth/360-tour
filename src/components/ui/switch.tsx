import type { ComponentProps } from "react";

type SwitchProps = Omit<ComponentProps<"input">, "type" | "role" | "className" | "checked" | "defaultChecked" | "onChange"> & {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
};

export function Switch({ checked, onCheckedChange, onKeyDown, ...props }: SwitchProps) {
  return (
    <span className="relative isolate inline-flex h-11 w-11 shrink-0 items-center justify-center">
      <input
        {...props}
        type="checkbox"
        role="switch"
        checked={checked}
        onChange={(event) => onCheckedChange(event.currentTarget.checked)}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          if (event.defaultPrevented || event.key !== "Enter") return;
          if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          if (!event.repeat) event.currentTarget.click();
        }}
        className="peer absolute inset-0 z-10 h-full w-full cursor-pointer appearance-none rounded-md bg-transparent focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-not-allowed"
      />
      <span aria-hidden className="h-6 w-10 rounded-full bg-muted-foreground/70 peer-checked:bg-foreground peer-disabled:opacity-50" />
      <span aria-hidden className="pointer-events-none absolute left-1 size-5 rounded-full bg-background shadow-sm transition-transform peer-checked:translate-x-4 peer-disabled:opacity-50" />
    </span>
  );
}
