import type { ConvexReactClient } from "convex/react";
import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { useId, useState } from "react";
import { adminSettingsTabPath } from "@/components/admin/admin-routes";
import { MARKETING_ROLE_LABELS, ROLE_LABELS } from "@/components/admin/staff-access";
import { monthOnlyLabel } from "@/components/admin/staff-pay/staff-pay-copy";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import Link from "@/platform/link";
import { errorText } from "@/shared/format/errors";

type Person = FunctionReturnType<typeof api.auth.staffAccess.listPeople>[number];

/** What the sign-in linked to a therapist opens. `removable`: an owner's access is never ended from here. */
export type LinkedAccess = {
  email: string;
  opens: string;
  removable: boolean;
  /** "2026-12": pay of theirs not marked paid yet, which they stop seeing with their sign-in. */
  unpaid: string | null;
  staffGrant: { id: Id<"staffGrants">; revision: number } | null;
  /** Under its own email, which can differ from the one they work under. */
  marketingGrant: { id: Id<"marketingGrants">; revision: number; email: string } | null;
};

const version = <T,>(grant: { id: T; revision: number } | null) => grant ? { id: grant.id, revision: grant.revision } : null;

/** The access a therapist's linked sign-in still has, or null when nothing is linked or nothing is left. Asked by people who manage the team. */
export async function linkedAccess(convex: Pick<ConvexReactClient, "query">, staffId: Id<"staff">): Promise<LinkedAccess | null> {
  const [links, people, unpaid] = await Promise.all([
    convex.query(api.services.intake.linkedAccounts, {}),
    convex.query(api.auth.staffAccess.listPeople, {}),
    // Only a line of advice: archiving never waits for it.
    convex.query(api.services.pay.months.unpaid, { staffId }).catch(() => null),
  ]);
  const link = links.find((row) => row.staffId === staffId);
  const person = link?.email ? people.find((row) => row.email === link.email) : undefined, desk = person?.staffGrant;
  // The Marketing access of this very sign-in, else an invitation under their email. A separate account under the same email is another person's.
  const invited = person && !person.separateMarketingAccount ? person.marketingGrant : null;
  const marketing = link?.marketing ?? (person && invited ? { ...invited, email: person.email } : null);
  if (!desk && !marketing) return null;
  const email = person?.email ?? marketing!.email;
  return {
    email,
    opens: [
      ...(desk ? [person.desk?.noTill ? "their own work" : ROLE_LABELS[desk.role]] : []),
      ...(marketing ? [`Marketing ${MARKETING_ROLE_LABELS[marketing.role]}${marketing.email === email ? "" : ` (${marketing.email})`}`] : []),
    ].join(" and "),
    removable: person?.role !== "owner",
    unpaid: person?.staffGrant ? unpaid : null,
    staffGrant: version(desk ?? null),
    marketingGrant: marketing ? { id: marketing.id, revision: marketing.revision, email: marketing.email } : null,
  };
}

/** The Archive question's own line: the sign-in they keep, with "Remove access too" ticked. */
export function ArchiveAccess({ access, onChange }: { access: LinkedAccess; onChange: (remove: boolean) => void }) {
  return (
    <span className="mt-3 grid gap-1 border-t border-border pt-3 text-foreground [overflow-wrap:anywhere]">
      <span>{access.email} still signs in: {access.opens}.</span>
      {access.removable ? (
        <>
          <label className="flex min-h-11 items-center gap-2 font-medium">
            <input type="checkbox" defaultChecked className="size-4 accent-foreground" onChange={(event) => onChange(event.target.checked)} />
            Remove access too
          </label>
          {access.unpaid ? <span>Then they can’t see My pay either, and {monthOnlyLabel(access.unpaid)} isn’t marked paid yet.</span> : null}
        </>
      ) : <span>An owner’s access stays. Change it in Settings → Team.</span>}
    </span>
  );
}

/** Invite opens in its own tab, so what is typed here stays. */
const InviteLink = () => (
  <Link href={adminSettingsTabPath("team")} target="_blank" className="inline-flex min-h-11 items-center px-1 text-sm font-medium underline underline-offset-2">Invite</Link>
);

const NOBODY = "none";
/** People who accepted their team invitation and are linked to no other therapist. */
export function SignInPicker({ value, onChange, disabled }: { value: string; onChange: (email: string) => void; disabled?: boolean }) {
  const id = useId();
  const people = useQuery(api.auth.staffAccess.listPeople, {});
  const links = useQuery(api.services.intake.linkedAccounts, {});
  const taken = new Set(links?.map((link) => link.email));
  const free = links && people?.filter((person: Person) => person.staffGrant?.claimed && !taken.has(person.email));
  return (
    <div className="grid gap-2">
      <Label htmlFor={id}>Sign-in (optional)</Label>
      <div className="flex min-w-0 items-center gap-2">
        {!free ? <Spinner label="Loading team" /> : free.length ? (
          <Select value={value || NOBODY} onValueChange={(next) => onChange(next === NOBODY ? "" : next)} disabled={disabled}>
            <SelectTrigger id={id} className="min-h-11 w-full min-w-0 font-normal sm:min-h-9"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={NOBODY}>Not linked</SelectItem>
              {free.map((person) => <SelectItem key={person.email} value={person.email}>{person.email}</SelectItem>)}
            </SelectContent>
          </Select>
        ) : <p id={id} className="min-w-0 flex-1 text-sm text-muted-foreground">Nobody on the team is free to link.</p>}
        <InviteLink />
      </div>
      <p className="text-xs text-muted-foreground">They see the work assigned to them in My services.</p>
    </div>
  );
}

/** Edit staff: who signs in as this therapist, with Unlink; else the picker. */
export function StaffSignIn({ staffId, name }: { staffId: Id<"staff">; name: string }) {
  const links = useQuery(api.services.intake.linkedAccounts, {});
  const save = useMutation(api.services.intake.setFulfillmentAccount);
  const [choice, setChoice] = useState("");
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<{ text: string; failed?: boolean } | null>(null);
  const linked = links?.find((link) => link.staffId === staffId);

  async function update(email: string | null) {
    if (saving) return;
    setStatus(null);
    setSaving(true);
    try {
      await save({ staffId, email });
      setStatus({ text: email ? `${name} signs in as ${email}.` : `Unlinked. ${name} no longer sees My services.` });
      setChoice("");
    } catch (err) {
      setStatus({ text: errorText(err, "Could not change the sign-in. Try again."), failed: true });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="grid gap-2 border-t border-border pt-4">
      {links === undefined ? <Spinner label="Loading sign-in" /> : linked ? (
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <p className="min-w-0 text-sm [overflow-wrap:anywhere]"><span className="font-medium">Signs in as</span> {linked.email ?? "an account that left the team"}</p>
          <Button type="button" variant="ghost" className="-me-4" disabled={saving} onClick={() => void update(null)}>Unlink</Button>
        </div>
      ) : <>
        <SignInPicker value={choice} onChange={setChoice} disabled={saving} />
        {choice ? <Button type="button" variant="ghost" className="-ms-4 h-auto min-h-11 max-w-full justify-self-start whitespace-normal text-start [overflow-wrap:anywhere]" disabled={saving} onClick={() => void update(choice)}>Link {choice}</Button> : null}
      </>}
      {status ? <p role={status.failed ? "alert" : "status"} className={status.failed ? "text-sm text-destructive" : "text-sm"}>{status.text}</p> : null}
    </div>
  );
}
