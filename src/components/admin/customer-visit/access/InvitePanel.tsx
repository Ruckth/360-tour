import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { CustomerPermission } from "convex/shared/customerPermissions";
import { UserRoundX } from "lucide-react";
import { useId, useState, type FormEvent } from "react";
import { BranchMultiSelect, type SelectableBranch } from "@/components/admin/branch/BranchMultiSelect";
import { StaffPicker } from "@/components/admin/StaffPicker";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FieldLabel } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { errorText } from "@/shared/format/errors";
import CopyFrom from "./CopyFrom";
import { withSwitch, type Person } from "./people";
import SwitchList from "./SwitchList";
import VillaChecks from "./VillaChecks";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** Checkout switches: people who take payments are invited in Team. */
const TILL: readonly CustomerPermission[] = ["money", "refund"];
const FIRST: CustomerPermission[] = ["care", "note"];
const NOBODY = "nobody";

/** "Visit team (no Checkout)": email, branches, the person on the team they are, and their list, sent in one step. */
export default function InvitePanel({ people, branches, onClose, onInvited }: {
  people: readonly Person[];
  branches: readonly SelectableBranch[];
  onClose: () => void;
  onInvited: (email: string) => void;
}) {
  const id = useId();
  const invite = useMutation(api.visits.access.invite);
  const team = useQuery(api.services.admin.listStaff, {});
  const [email, setEmail] = useState("");
  const [staffId, setStaffId] = useState<string>(NOBODY);
  const [branchIds, setBranchIds] = useState<Id<"branches">[]>(() => branches.slice(0, 1).map((branch) => branch.id));
  const [access, setAccess] = useState<CustomerPermission[]>(FIRST);
  const [villas, setVillas] = useState<Id<"properties">[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<{ field?: "email" | "branches"; text: string } | null>(null);
  const [touched, setTouched] = useState(false);
  const { confirmDiscard } = useUnsavedGuard(touched && !saving, { search: false });
  // An expired invitation holds nobody.
  const taken = new Set(people.filter((person) => !person.expired).map((person) => person.staffId).filter((value) => value !== null));
  const free = team?.filter((staff) => !taken.has(staff._id)) ?? [];
  const edit = (task: () => void) => { setTouched(true); setError(null); task(); };
  const close = () => { void (async () => { if (!touched || await confirmDiscard()) onClose(); })(); };

  async function submit(event: FormEvent) {
    event.preventDefault();
    const address = email.trim().toLowerCase();
    if (!EMAIL.test(address)) return setError({ field: "email", text: "Enter a valid email." });
    if (!branchIds.length) return setError({ field: "branches", text: "Select at least one branch." });
    if (!access.length) return setError({ text: "Turn on at least one switch." });
    setSaving(true);
    setError(null);
    try {
      await invite({
        email: address, branchIds, access, registrationPropertyIds: access.includes("ids") ? villas : [],
        staffId: free.find((staff) => staff._id === staffId)?._id ?? null,
      });
      onInvited(address);
    } catch (cause) {
      setError({ text: errorText(cause, "Couldn’t send the invite. Try again.") });
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent panel className="content-start max-md:max-h-[92dvh]" data-testid="invite-panel">
        <DialogHeader>
          <DialogTitle>Invite to the Visit team</DialogTitle>
          <DialogDescription>For a doctor, nurse or therapist. They never get Checkout.</DialogDescription>
        </DialogHeader>
        <form noValidate onSubmit={(event) => void submit(event)} className="grid min-w-0 gap-5">
          <div className="grid min-w-0 gap-1.5">
            <FieldLabel htmlFor={`${id}-email`}>Email</FieldLabel>
            <Input id={`${id}-email`} type="email" inputMode="email" autoComplete="off" maxLength={254} placeholder="name@example.com" value={email} disabled={saving}
              aria-invalid={error?.field === "email" || undefined} aria-describedby={error?.field === "email" ? `${id}-error` : undefined} onChange={(event) => edit(() => setEmail(event.target.value))} />
          </div>
          {branches.length > 1 ? (
            <BranchMultiSelect branches={branches} selectedIds={branchIds} disabled={saving} hint="" error={error?.field === "branches" ? error.text : undefined}
              onToggle={(branchId) => edit(() => setBranchIds(branchIds.includes(branchId) ? branchIds.filter((entry) => entry !== branchId) : [...branchIds, branchId]))} />
          ) : null}
          {free.length ? (
            <div className="grid min-w-0 gap-1">
              <span id={`${id}-staff`} className="text-xs font-semibold text-muted-foreground">Who they are in Therapists</span>
              <StaffPicker labelledBy={`${id}-staff`} value={staffId} disabled={saving} onValueChange={(next) => edit(() => setStaffId(next))}
                options={[{ value: NOBODY, label: "Nobody", icon: <UserRoundX aria-hidden /> }, ...free.map((staff) => ({ value: staff._id, label: staff.name, staff }))]} />
            </div>
          ) : null}
          <CopyFrom people={people.filter((person) => person.role !== "owner" && person.access !== null)} disabled={saving} onCopy={(_, permissions) => edit(() => setAccess(permissions.filter((key) => !TILL.includes(key))))} />
          <SwitchList on={access} omit={TILL} disabled={saving} onChange={(key, on) => edit(() => setAccess(withSwitch(access, key, on)))}
            after={{ ids: <VillaChecks selected={villas} disabled={saving} onChange={(ids) => edit(() => setVillas(ids))} /> }} />
          <p className="text-xs text-muted-foreground">No email is sent. Tell them to sign in at the staff address with this email within 14 days.</p>
          {error && error.field !== "branches" ? <p id={`${id}-error`} role="alert" className="text-sm text-destructive">{error.text}</p> : null}
          <div className="sticky -bottom-6 -mx-6 -mb-6 flex justify-end gap-2 border-t border-border bg-card px-6 pt-3 pb-[max(env(safe-area-inset-bottom),0.75rem)]">
            <Button type="button" variant="ghost" disabled={saving} onClick={close}>Cancel</Button>
            <Button type="submit" disabled={saving}>{saving ? "Inviting…" : "Invite"}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
