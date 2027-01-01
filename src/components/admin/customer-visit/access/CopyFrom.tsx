import type { CustomerPermission } from "convex/shared/customerPermissions";
import { useId } from "react";
import { Button } from "@/components/ui/button";
import { nameOf, type Person } from "./people";

/** Takes over the switches of someone who already has a list. */
export default function CopyFrom({ people, onCopy, disabled = false }: { people: readonly Person[]; onCopy: (from: Person, permissions: CustomerPermission[]) => void; disabled?: boolean }) {
  const id = useId();
  if (!people.length) return null;
  return (
    <div className="grid min-w-0 gap-2">
      <span id={id} className="text-xs font-semibold text-muted-foreground">Copy from</span>
      <div role="group" aria-labelledby={id} className="flex min-w-0 flex-wrap gap-2">
        {people.map((person) => (
          <Button key={person.grantId} type="button" size="sm" variant="secondary" className="max-w-full rounded-full whitespace-normal [overflow-wrap:anywhere] pointer-coarse:min-h-11" disabled={disabled} onClick={() => onCopy(person, [...person.permissions])}>
            {nameOf(person)}
          </Button>
        ))}
      </div>
    </div>
  );
}
