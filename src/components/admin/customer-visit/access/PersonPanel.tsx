import type { CustomerPermission } from "convex/shared/customerPermissions";
import { Eye } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { MoreMenu } from "@/components/ui/more-menu";
import Link from "@/platform/link";
import CopyFrom from "./CopyFrom";
import { countOf, isVisitTeam, nameOf, otherAccess, switchHeld, type Person } from "./people";
import SwitchList from "./SwitchList";
import VillaChecks from "./VillaChecks";
import WhatChanges from "./WhatChanges";

/** One person's own list. Each switch saves at once. */
export default function PersonPanel({ person, branches, first, copyFrom, onClose, onSwitch, onCopy, onVillas, onStart, onReset, onSeeAs, children }: {
  person: Person;
  branches: string;
  /** What their first list would give and take. Only read for someone without a list. */
  first: { gains: readonly string[]; loses: readonly string[] };
  copyFrom: readonly Person[];
  onClose: () => void;
  onSwitch: (key: CustomerPermission, on: boolean) => void;
  onCopy: (from: Person, permissions: CustomerPermission[]) => void;
  onVillas: (ids: Person["registrationPropertyIds"]) => void;
  /** Gives a first list that keeps what they can do today. */
  onStart: () => void;
  /** Takes the list away, back to today's rules. */
  onReset: () => void;
  onSeeAs: () => void;
  /** Messages shown over the panel. */
  children?: ReactNode;
}) {
  const name = nameOf(person);
  const plain = person.access === null, other = otherAccess(person);
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent panel className="content-start md:grid-rows-[auto_minmax(0,1fr)_auto] max-md:max-h-[92dvh]" data-testid="person-panel">
        <DialogHeader>
          <DialogTitle className="[overflow-wrap:anywhere]">{name}</DialogTitle>
          <DialogDescription className="[overflow-wrap:anywhere]">
            {person.email}{branches ? ` · ${branches}` : ""} · {plain ? "Today’s rules" : `${isVisitTeam(person) ? "No Checkout · " : ""}${countOf(person)}`}
          </DialogDescription>
          {person.claimed ? null : (
            <p className="text-sm text-muted-foreground">
              {person.expired ? <>The invite expired. Renew it in <Link href="/admin/settings?tab=team" className="font-medium text-foreground underline underline-offset-2">Settings › Team</Link>.</> : "Invited. This list counts from the moment they accept."}
            </p>
          )}
          {other ? <p className="text-sm text-muted-foreground" data-testid="other-access">{other}</p> : null}
        </DialogHeader>
        {plain ? (
          <div className="grid content-start gap-4">
            <p className="text-sm leading-6 text-muted-foreground">
              {name} works as before: no customer pages, and everything their role in Team opens. Their own list starts as close to that as it can. After that you switch things on and off here.
            </p>
            <WhatChanges name={name} {...first} />
            <div className="flex flex-wrap gap-2"><Button onClick={onStart}>Start their own list</Button></div>
            <CopyFrom people={copyFrom} onCopy={onCopy} />
          </div>
        ) : (
          <div className="grid min-w-0 content-start gap-5 md:-mx-6 md:overflow-y-auto md:px-6">
            <CopyFrom people={copyFrom} onCopy={onCopy} />
            <SwitchList on={person.permissions} onChange={onSwitch} held={(key) => switchHeld(person, key)}
              after={{ ids: <VillaChecks selected={person.registrationPropertyIds} onChange={onVillas} /> }} />
          </div>
        )}
        {plain ? null : (
          <div className="sticky -bottom-6 -mx-6 -mb-6 flex items-center gap-2 border-t border-border bg-card px-6 pt-3 pb-[max(env(safe-area-inset-bottom),0.75rem)] md:static">
            <Button className="min-w-0 flex-1 whitespace-normal [overflow-wrap:anywhere]" onClick={onSeeAs}><Eye aria-hidden className="size-4" /> See the page as {name}</Button>
            <MoreMenu label={`More for ${name}`} items={[{ label: "Back to today’s rules", onSelect: onReset }]} />
          </div>
        )}
        {children}
      </DialogContent>
    </Dialog>
  );
}
