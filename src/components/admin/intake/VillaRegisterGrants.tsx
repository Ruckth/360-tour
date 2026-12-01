import type { Id } from "convex/_generated/dataModel";

type PropertyId = Id<"properties">;

export function VillaRegisterGrants({ villas, selectedIds, disabled, onChange }: {
  villas: { _id: PropertyId; name: string }[];
  selectedIds: PropertyId[];
  disabled: boolean;
  onChange: (ids: PropertyId[]) => Promise<boolean>;
}) {
  return (
    <fieldset className="grid w-full gap-2" disabled={disabled}>
      <legend className="mb-2 text-xs text-muted-foreground">Villa guest registers</legend>
      {villas.map(villa => {
        const selected = selectedIds.includes(villa._id);
        return (
          <label key={villa._id} className="flex w-fit items-center gap-2 text-sm">
            <input type="checkbox" checked={selected} onChange={() => void onChange(
              selected ? selectedIds.filter(id => id !== villa._id) : [...selectedIds, villa._id],
            )} />
            {villa.name}
          </label>
        );
      })}
    </fieldset>
  );
}
