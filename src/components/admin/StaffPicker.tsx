import * as ToggleGroupPrimitive from "@radix-ui/react-toggle-group";
import { Check } from "lucide-react";
import type { ReactNode } from "react";
import type { Doc } from "convex/_generated/dataModel";
import { StaffAvatar } from "@/components/admin/StaffAvatar";

export type StaffPickerOption = {
  value: string;
  /** The name the team uses: "Mali", or "Any" / "Auto" for a choice that isn't one person. */
  label: string;
  /** One short line under the name: "3 open", "Archived", the person it would pick. */
  note?: string;
  /** The person's photo, or initials on their colour. Without one, `icon` stands in. */
  staff?: Pick<Doc<"staff">, "name" | "avatarUrl" | "color">;
  icon?: ReactNode;
};

/**
 * Picks one person the way a till does: photos and names in a wrapping row, no borders, a tick on
 * the chosen one. A single-select toggle group, so arrow keys move between people. Sized for a
 * team; a long or searchable list belongs in EntityPicker.
 */
export function StaffPicker({ id, label, labelledBy, value, onValueChange, options, disabled }: {
  id?: string;
  /** The group's name when no visible label points at it. */
  label?: string;
  labelledBy?: string;
  /** "" when nobody is chosen yet. */
  value: string;
  onValueChange: (value: string) => void;
  options: StaffPickerOption[];
  disabled?: boolean;
}) {
  return (
    <ToggleGroupPrimitive.Root
      type="single"
      id={id}
      aria-label={label}
      aria-labelledby={labelledBy}
      value={value}
      // Tapping the chosen person again keeps them: there is always one choice once made.
      onValueChange={(next) => { if (next) onValueChange(next); }}
      disabled={disabled}
      className="-mx-1 flex flex-wrap"
    >
      {options.map((option) => (
        <ToggleGroupPrimitive.Item
          key={option.value}
          value={option.value}
          // Read as "Mali, 3 open": the photo's initials are decoration.
          aria-label={option.note ? `${option.label}, ${option.note}` : option.label}
          className="group/pick grid w-[4.75rem] content-start justify-items-center gap-1 rounded-lg px-1 py-2 text-center transition-colors outline-none hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 data-[state=on]:bg-muted motion-reduce:transition-none"
        >
          <span className="relative">
            {option.staff ? (
              <StaffAvatar staff={option.staff} className="size-10 text-sm" />
            ) : (
              <span aria-hidden className="grid size-10 place-items-center rounded-full bg-muted text-muted-foreground group-data-[state=on]/pick:bg-background [&_svg]:size-4.5">
                {option.icon}
              </span>
            )}
            <span aria-hidden className="absolute -end-1 -bottom-1 hidden size-4.5 place-items-center rounded-full bg-primary text-primary-foreground ring-2 ring-background group-data-[state=on]/pick:grid">
              <Check className="size-2.5" strokeWidth={3} />
            </span>
          </span>
          <span className="w-full truncate text-xs font-medium">{option.label}</span>
          {option.note ? <span className="w-full text-[0.6875rem] leading-tight text-muted-foreground [overflow-wrap:anywhere]">{option.note}</span> : null}
        </ToggleGroupPrimitive.Item>
      ))}
    </ToggleGroupPrimitive.Root>
  );
}
