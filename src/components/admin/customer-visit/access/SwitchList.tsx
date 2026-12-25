import { type CustomerPermission } from "convex/shared/customerPermissions";
import { CUSTOMER_PERMISSION_GROUPS } from "@/components/admin/customer-visit/permission-labels";
import { useId, type ReactNode } from "react";
import { useStaffAccess } from "@/components/admin/staff-access";
import { Switch } from "@/components/ui/switch";

/** Whether a group's records are switched off for the whole shop: its switches save, and open nothing yet. */
export function useGroupNote() {
  const switches = useStaffAccess().customerSwitches;
  return (label: string) => label === "Health" && switches?.health === false ? "Health records are switched off for now." : null;
}

/** All switches of one person, one 44px row each. `held`: why a switch can't be moved. */
export default function SwitchList({ on, onChange, held, omit = [], after, disabled = false }: {
  on: readonly CustomerPermission[];
  onChange: (key: CustomerPermission, on: boolean) => void;
  held?: (key: CustomerPermission) => string | null;
  omit?: readonly CustomerPermission[];
  /** More to choose under a switch that is on (the villas of guest registration). */
  after?: Partial<Record<CustomerPermission, ReactNode>>;
  disabled?: boolean;
}) {
  const id = useId();
  const noteOf = useGroupNote();
  return CUSTOMER_PERMISSION_GROUPS.map((group) => {
    const rows = group.permissions.filter(({ key }) => !omit.includes(key));
    const note = noteOf(group.label);
    return rows.length ? (
      <fieldset key={group.label} className="grid min-w-0">
        <legend className="pb-1 text-xs font-semibold text-muted-foreground">{group.label}</legend>
        {note ? <p className="pb-1 text-xs text-muted-foreground">{note}</p> : null}
        <div className="divide-y divide-border border-y border-border">
          {rows.map(({ key, label }) => {
            const why = held?.(key) ?? null;
            return (
              <div key={key} className="grid min-w-0">
                <label className="flex min-h-11 min-w-0 cursor-pointer items-center gap-3 text-sm has-disabled:cursor-default">
                  <span className="min-w-0 flex-1 py-1.5 [overflow-wrap:anywhere]">
                    {label}
                    {why ? <span id={`${id}-${key}`} className="block text-xs text-muted-foreground">{why}</span> : null}
                  </span>
                  <Switch checked={on.includes(key)} disabled={disabled || why !== null} aria-describedby={why ? `${id}-${key}` : undefined} onCheckedChange={(next) => onChange(key, next)} />
                </label>
                {on.includes(key) ? after?.[key] : null}
              </div>
            );
          })}
        </div>
      </fieldset>
    ) : null;
  });
}
