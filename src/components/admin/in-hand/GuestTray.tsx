import { UserRound } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { HandGuest } from "@/lib/admin/in-hand/hold";

/** Who it is for: a walk-in needs no name. */
export function GuestTray({ guest, onGuest }: { guest: HandGuest | null; onGuest: (guest: HandGuest) => void }) {
  const [name, setName] = useState(guest?.kind === "new" ? guest.name : "");
  return (
    <div className="grid gap-2 p-1.5">
      <button type="button" onClick={() => onGuest({ kind: "walkin" })} className="flex min-h-11 items-center gap-2.5 rounded-lg px-2.5 text-start text-sm outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring">
        <UserRound aria-hidden className="size-4" />
        <span><span className="block font-semibold">Walk-in</span><span className="block text-xs text-muted-foreground">No name needed</span></span>
      </button>
      <form className="grid gap-1.5 px-2.5 pb-1" onSubmit={(event) => { event.preventDefault(); if (name.trim()) onGuest({ kind: "new", name: name.trim(), phone: "", email: "" }); }}>
        <Label htmlFor="hand-guest">Name</Label>
        <Input id="hand-guest" value={name} maxLength={200} onChange={(event) => setName(event.target.value)} className="max-md:text-base" autoComplete="off" />
        <Button type="submit" variant="ghost" size="sm" className="justify-self-start" disabled={!name.trim()}>Add as a new guest</Button>
      </form>
    </div>
  );
}
