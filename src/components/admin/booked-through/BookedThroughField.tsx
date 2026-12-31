import { api } from "convex/_generated/api";
import { MAX_AGENT_NAME, type BookedThrough } from "convex/shared/bookedThrough";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SelectField } from "@/components/ui/select-field";
import { useKeptQuery } from "@/shared/convex/kept-queries";
import { throughOptions, type Through } from "./booked-through";

/**
 * "Booked through" (optional), beside "Heard from": where the booking itself was made. One line; an agent also has a
 * name, and the ones typed before are offered.
 */
export function BookedThroughField({ id, value, onChange, disabled }: { id: string; value: Through; onChange: (next: Through) => void; disabled?: boolean }) {
  return (
    <div className="grid content-start gap-4 sm:grid-cols-2">
      <div className="grid content-start gap-1.5">
        <Label htmlFor={id}>Booked through <span className="font-normal text-muted-foreground">(optional)</span></Label>
        <SelectField id={id} value={value.through ?? ""} options={throughOptions(value.through)} disabled={disabled}
          onValueChange={(next) => onChange({ ...value, through: (next || null) as BookedThrough | null })} />
      </div>
      {value.through === "agent" ? <AgentName id={`${id}-agent`} value={value.agent} onChange={(agent) => onChange({ ...value, agent })} disabled={disabled} /> : null}
    </div>
  );
}

function AgentName({ id, value, onChange, disabled }: { id: string; value: string; onChange: (name: string) => void; disabled?: boolean }) {
  const names = useKeptQuery(api.bookings.admin.listAgents, {});
  return (
    <div className="grid content-start gap-1.5">
      <Label htmlFor={id}>Agent’s name <span className="font-normal text-muted-foreground">(optional)</span></Label>
      <Input id={id} list={`${id}-names`} autoComplete="off" maxLength={MAX_AGENT_NAME} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)} />
      <datalist id={`${id}-names`}>{names?.map((name) => <option key={name} value={name} />)}</datalist>
    </div>
  );
}
