import type { Party } from "@/lib/admin/parties";

/** The coloured spine and "1 of 3" on a calendar bar. */
export function PartySpine({ party }: { party: Party }) {
  return <span aria-hidden data-party-spine className="absolute inset-y-0 left-0 w-1 rounded-s-[inherit]" style={{ backgroundColor: party.color }} />;
}
export function PartyCount({ party }: { party: Party }) {
  return <span data-party className="shrink-0 whitespace-nowrap text-xs font-semibold tabular-nums">{party.index} of {party.size}</span>;
}

export type PartyMember = { id: string; name: string; detail: string; owes: string };

/** The rest of the family, with what each still owes: each is its own booking with its own bill. */
export function PartyList({ party, members, current, onOpen }: { party: Party; members: readonly PartyMember[]; current: string; onOpen: (id: string) => void }) {
  return (
    <section aria-label={party.samePhone ? "Same phone number" : "Came together"} className="grid gap-1">
      <h3 className="flex items-center gap-2 text-sm font-medium">
        <span aria-hidden className="h-4 w-1 rounded-full" style={{ backgroundColor: party.color }} />
        {party.samePhone ? "Same phone" : "Came together"} · {party.size} bookings
      </h3>
      <ul className="grid">
        {members.map((member, index) => (
          <li key={member.id}>
            <button type="button" aria-current={member.id === current ? "true" : undefined} disabled={member.id === current} onClick={() => onOpen(member.id)}
              className="flex min-h-11 w-full items-center justify-between gap-3 rounded-md px-2 py-1 text-left text-sm hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:bg-muted/60">
              <span className="grid min-w-0">
                <span className="[overflow-wrap:anywhere]">{index + 1} of {party.size} · {member.name}</span>
                <span className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{member.detail}</span>
              </span>
              <span className="shrink-0 text-xs font-medium tabular-nums">{member.owes}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
