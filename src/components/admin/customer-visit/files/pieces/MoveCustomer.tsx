import { useQuery } from "convex/react";
import { useState } from "react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useDebounced } from "@/components/admin/admin-bulk";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export type Target = { id: Id<"customers">; name: string };

/**
 * Picks who a wrongly filed file belongs to. Only for people who may open any customer; the one place to
 * swap when the app's shared customer search arrives.
 */
export function MoveCustomer({ customerId, mayOpenAll, target, onChange }: { customerId: Id<"customers">; mayOpenAll: boolean; target?: Target; onChange: (target?: Target) => void }) {
  const [search, setSearch] = useState("");
  const words = useDebounced(search.trim());
  const found = useQuery(api.visits.files.moveTargets, mayOpenAll && !target && words.length >= 2 ? { customerId, query: words } : "skip");
  if (!mayOpenAll) return <p className="text-sm text-muted-foreground">Wrong customer? Ask someone who can open any customer.</p>;
  if (target) return (
    <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
      <span>Move to {target.name}</span>
      <Button type="button" variant="ghost" size="sm" onClick={() => onChange(undefined)}>Keep it here</Button>
    </div>
  );
  return (
    <div className="grid gap-2">
      <label className="grid gap-1 text-sm">Wrong customer? Move it to
        <Input value={search} onChange={event => setSearch(event.target.value)} maxLength={200} placeholder="Name, phone or email" autoComplete="off" />
      </label>
      {found?.map(customer => (
        <Button key={customer.id} type="button" variant="outline" className="h-auto min-h-11 justify-start gap-2 whitespace-normal" onClick={() => onChange({ id: customer.id, name: customer.name })}>
          {customer.name}<span className="text-muted-foreground">{customer.hint}</span>
        </Button>
      ))}
      {found && !found.length ? <p className="text-sm text-muted-foreground">No one found.</p> : null}
    </div>
  );
}
