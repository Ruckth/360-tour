import { type CustomerPermission } from "convex/shared/customerPermissions";
import { CUSTOMER_PERMISSION_GROUPS } from "@/components/admin/customer-visit/permission-labels";
import { Check } from "lucide-react";
import { cn } from "@/lib/utils";
import { nameOf, setupOf, switchHeld, type Person } from "./people";
import { useGroupNote } from "./SwitchList";

const cell = "h-11 p-0 text-center";
const box = "grid size-6 place-items-center rounded-md border-2 transition-colors duration-150 motion-reduce:transition-none [&>svg]:size-3.5";

/** People across, switches down. It shows only as many people as fit, so it never scrolls sideways. */
export default function PermissionTable({ people, onOpen, onSwitch }: {
  people: readonly Person[];
  onOpen: (person: Person) => void;
  onSwitch: (person: Person, key: CustomerPermission, on: boolean) => void;
}) {
  const noteOf = useGroupNote();
  return (
    <div className="overflow-hidden rounded-xl border border-border bg-card">
      <table className="w-full table-fixed border-collapse text-sm">
        <thead>
          <tr className="border-b border-border align-bottom">
            <th scope="col" className="w-[13.5rem] px-4 py-3 text-left text-xs font-semibold text-muted-foreground">Permission</th>
            <th scope="col" className="px-1 py-3 text-center text-sm font-semibold">You</th>
            {people.map((person) => (
              <th key={person.grantId} scope="col" className="px-1 py-1.5 text-center align-bottom font-normal">
                <button type="button" onClick={() => onOpen(person)} className="grid min-h-11 w-full min-w-0 content-center rounded-md px-0.5 py-1 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring">
                  <span className="min-w-0 text-sm font-semibold underline decoration-border underline-offset-4 [overflow-wrap:anywhere]">{nameOf(person)}</span>
                  <span className="min-w-0 text-[11px] leading-tight text-muted-foreground">{setupOf(person)}</span>
                </button>
              </th>
            ))}
          </tr>
        </thead>
        {CUSTOMER_PERMISSION_GROUPS.map((group) => (
          <tbody key={group.label} className="border-b border-border last:border-b-0">
            <tr>
              <th scope="colgroup" colSpan={people.length + 2} className="px-4 pt-3 pb-1 text-left text-xs font-semibold text-muted-foreground">
                {group.label}{noteOf(group.label) ? <span className="font-normal"> · {noteOf(group.label)}</span> : null}
              </th>
            </tr>
            {group.permissions.map(({ key, label }) => (
              <tr key={key} className="hover:bg-muted/40">
                <th scope="row" className="px-4 py-1 text-left font-medium [overflow-wrap:anywhere]">{label}</th>
                <td className={cell}><span className="inline-grid place-items-center align-middle opacity-55"><span aria-hidden className={cn(box, "border-primary bg-primary text-primary-foreground")}><Check strokeWidth={3} /></span><span className="sr-only">On</span></span></td>
                {people.map((person) => {
                  if (person.access === null) return <td key={person.grantId} className={cn(cell, "text-muted-foreground")}><span aria-hidden>–</span><span className="sr-only">Today’s rules</span></td>;
                  const on = person.permissions.includes(key), why = switchHeld(person, key);
                  return (
                    <td key={person.grantId} className={cell}>
                      <button type="button" role="checkbox" aria-checked={on} aria-label={`${nameOf(person)}: ${label}`} title={why ?? undefined} disabled={why !== null} onClick={() => onSwitch(person, key, !on)}
                        className="group inline-grid size-11 place-items-center rounded-md align-middle focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-55">
                        <span aria-hidden className={cn(box, on ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground/50 bg-background text-transparent group-enabled:group-hover:border-foreground")}><Check strokeWidth={3} /></span>
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        ))}
      </table>
    </div>
  );
}
