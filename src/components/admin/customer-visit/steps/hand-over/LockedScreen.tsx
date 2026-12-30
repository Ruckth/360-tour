import { useClerk } from "@clerk/tanstack-react-start";
import { releaseSession } from "@/lib/react/held-session";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useQuery } from "convex/react";
import { Lock } from "lucide-react";
import { useRef, useState } from "react";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import FormFill from "../../forms/FormFill";
import WhileOpen from "../../page/WhileOpen";
import { MAX_TRIES, setHandOverFailed, unlock, type HandOver } from "./lock";

/** What the customer sees: the form, and a way back for staff. No name, menu or address of another page. */
export default function LockedScreen({ lock }: { lock: HandOver }) {
  const [asking, setAsking] = useState(false);
  return (
    <ConfirmProvider>
      <main className="mx-auto grid min-h-dvh w-full max-w-xl content-start gap-4 px-4 pt-[max(env(safe-area-inset-top),1rem)] pb-8">
        <div className="flex justify-end">
          <Button type="button" variant="ghost" size="sm" className="min-h-11" onClick={() => setAsking(true)}><Lock aria-hidden className="size-4" />Staff</Button>
        </div>
        <InlineErrorBoundary message="Please give the device back to the staff.">
          <Form lock={lock} />
        </InlineErrorBoundary>
      </main>
      {asking ? <Code lock={lock} onClose={() => setAsking(false)} /> : null}
    </ConfirmProvider>
  );
}

function Form({ lock }: { lock: HandOver }) {
  const mine = useQuery(api.visits.access.mine, {});
  const saved = useRef(false);
  const whole = lock.visit && lock.customerId;
  const giveBack = <p role="status" className="text-sm">Please give the device back to the staff.</p>;
  if (!mine || !whole) return whole ? <SkeletonRows label="Loading the form" rows={5} /> : giveBack;
  return (
    <WhileOpen customerId={null} visit={lock.visit} everyone={mine.permissions.includes("openAll")} panels={false} onClosed={() => { if (!saved.current) setHandOverFailed(lock.visit); }} closed={giveBack}>
      <FormFill handedOver handedTo={lock.customerId as Id<"customers">} visitKey={lock.visit} visitRevision={0} formKey={lock.formKey} permissions={mine.permissions} onDone={() => { saved.current = true; setHandOverFailed(null); }} onRefused={() => { if (!saved.current) setHandOverFailed(lock.visit); }} onCancel={() => {}} />
    </WhileOpen>
  );
}

function Code({ lock, onClose }: { lock: HandOver; onClose: () => void }) {
  const { signOut } = useClerk();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState(false);
  const spent = lock.tries >= MAX_TRIES;
  async function submit() {
    setBusy(true);
    const open = await unlock(lock, code);
    setBusy(false);
    setWrong(!open);
    setCode("");
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Back to staff</DialogTitle>
          <DialogDescription>{spent ? "Too many wrong codes. Sign in again." : "Enter the 4-digit code set on this device."}</DialogDescription>
        </DialogHeader>
        {spent ? null : (
          <form className="grid gap-3" onSubmit={(event) => { event.preventDefault(); if (code.length === 4) void submit(); }}>
            <Input autoFocus type="password" inputMode="numeric" autoComplete="off" maxLength={4} aria-label="4-digit code" value={code}
              onChange={(event) => { setCode(event.target.value.replace(/\D/g, "")); setWrong(false); }} />
            <p role="alert" className="text-sm text-destructive empty:hidden">{wrong ? "That’s not the code." : ""}</p>
            <Button type="submit" className="min-h-11" disabled={busy || code.length !== 4}>Unlock</Button>
          </form>
        )}
        <Button type="button" variant="ghost" className="min-h-11" onClick={() => { releaseSession(); void signOut({ redirectUrl: "/admin" }); }}>Sign in again</Button>
      </DialogContent>
    </Dialog>
  );
}
