import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { Mail, MessageCircle, Phone } from "lucide-react";
import { useLayoutEffect, useState } from "react";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { chatPath } from "@/components/admin/customers/customer-ui";
import { useForToday } from "@/components/admin/customers/use-for-today";
import { Button, ButtonLink } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { errorText } from "@/shared/format/errors";
import { staffTime } from "@/shared/format/dates";
import { lockedWhile } from "../../locked";

type Contact = FunctionReturnType<typeof api.visits.day.contact>;
const LINK = "-mx-3 inline-flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm font-semibold [overflow-wrap:anywhere] hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring";

export default function ContactBody({ customerId, onTyped }: { customerId: Id<"customers">; onTyped: (typed: boolean) => void }) {
  const contact = useQuery(api.visits.day.contact, useForToday({ customerId }));
  const [editing, setEditing] = useState<Contact | null>(null);
  const [saved, setSaved] = useState(false);
  if (!contact) return <SkeletonRows label="Loading contact details" rows={3} />;
  if (editing) return <Edit customerId={customerId} from={editing} onTyped={onTyped} onClose={(changed) => { setEditing(null); setSaved(changed); }} />;
  return (
    <div className="grid gap-2">
      {contact.phone ? (
        <a className={LINK} href={`tel:${contact.phone}`}><Phone aria-hidden className="size-4" />Call, ending {contact.phone.replace(/\D/g, "").slice(-4)}</a>
      ) : <p className="text-sm text-muted-foreground">No phone number on file.</p>}
      {contact.conversationId ? <ButtonLink href={chatPath(contact.conversationId)} variant="ghost" size="sm" className="-mx-3 min-h-11 justify-start"><MessageCircle aria-hidden className="size-4" />Open the chat</ButtonLink> : null}
      {contact.whatsappUrl ? <a className={LINK} href={contact.whatsappUrl} target="_blank" rel="noreferrer"><MessageCircle aria-hidden className="size-4" />WhatsApp</a> : null}
      {contact.lineUrl ? <a className={LINK} href={contact.lineUrl} target="_blank" rel="noreferrer"><MessageCircle aria-hidden className="size-4" />LINE</a> : null}
      {contact.email ? <a className={LINK} href={`mailto:${contact.email}`}><Mail aria-hidden className="size-4" />{contact.email}</a> : <p className="text-sm text-muted-foreground">No email on file.</p>}
      {saved ? <p role="status" className="text-sm font-medium">Saved.</p> : null}
      <Button variant="ghost" size="sm" className="-ml-3 min-h-11 justify-self-start" onClick={() => { setSaved(false); setEditing(contact); }}>Edit phone or email</Button>
    </div>
  );
}

/** `from` is what was on file when the form opened: its revision guards against writing over someone else's change. */
function Edit({ customerId, from, onTyped, onClose }: { customerId: Id<"customers">; from: Contact; onTyped: (typed: boolean) => void; onClose: (saved: boolean) => void }) {
  const update = useMutation(api.visits.day.updateContact);
  const [phone, setPhone] = useState(from.phone ?? "");
  const [email, setEmail] = useState(from.email ?? "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const typed = phone.trim() !== (from.phone ?? "") || email.trim() !== (from.email ?? "");
  // Before anything else can be pressed: Escape right after typing asks too.
  useLayoutEffect(() => { onTyped(typed); return () => onTyped(false); }, [typed, onTyped]);
  async function save() {
    setBusy(true);
    setError("");
    try {
      // Only what was edited is sent.
      const result = await update({
        customerId, expectedRevision: from.revision,
        ...(phone.trim() === (from.phone ?? "") ? {} : { phone: phone.trim() || null }),
        ...(email.trim() === (from.email ?? "") ? {} : { email: email.trim() || null }),
      });
      if (result.kind === "saved") onClose(true);
      else setError(result.kind === "taken" ? "Another customer has this phone or email. Nothing changed." : `Too many tries. Try again after ${staffTime(result.retryAt)}.`);
    } catch (failure) {
      setError(errorText(failure, "Couldn't save. Check your connection and try again."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form {...lockedWhile(busy)} className="grid gap-3" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <label className="grid gap-1 text-sm font-medium">Phone<Input value={phone} onChange={(event) => setPhone(event.target.value)} type="tel" autoComplete="off" className="h-11" /></label>
      <label className="grid gap-1 text-sm font-medium">Email<Input value={email} onChange={(event) => setEmail(event.target.value)} type="email" autoComplete="off" className="h-11" /></label>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <div className="flex gap-2">
        <Button type="submit" className="min-h-11" disabled={busy}>Save</Button>
        <Button type="button" variant="ghost" className="min-h-11" onClick={() => onClose(false)}>Cancel</Button>
      </div>
    </form>
  );
}
