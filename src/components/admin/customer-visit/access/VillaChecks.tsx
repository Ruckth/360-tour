import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";

/** The villas whose guest register a person may open. Guest registration works only for the ones chosen here. */
export default function VillaChecks({ selected, onChange, disabled = false }: { selected: readonly Id<"properties">[]; onChange: (ids: Id<"properties">[]) => void; disabled?: boolean }) {
  const villas = useQuery(api.catalog.properties.adminList, {});
  return (
    <fieldset className="grid min-w-0 gap-2 pb-3" disabled={disabled}>
      <legend className="pb-1.5 text-xs text-muted-foreground">{selected.length ? "For these villas" : "Choose the villas. Until then nothing opens."}</legend>
      <div className="flex min-w-0 flex-wrap gap-2">
        {villas === undefined ? <span className="text-xs text-muted-foreground">Loading villas…</span> : villas.length === 0 ? <span className="text-xs text-muted-foreground">No villas yet.</span> : villas.map((villa) => {
          const checked = selected.includes(villa._id);
          return (
            <label key={villa._id} className="inline-flex min-h-11 min-w-0 cursor-pointer items-center gap-2 rounded-lg border border-border px-3 text-sm hover:bg-muted has-checked:border-foreground/60 has-checked:font-medium has-focus-visible:ring-2 has-focus-visible:ring-ring">
              <input type="checkbox" className="size-4 shrink-0 accent-foreground" checked={checked} onChange={() => onChange(checked ? selected.filter((id) => id !== villa._id) : [...selected, villa._id])} />
              <span className="min-w-0 [overflow-wrap:anywhere]">{villa.name}</span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
