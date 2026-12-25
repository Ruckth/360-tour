import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { useEffect, useState, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { errorText } from "@/shared/format/errors";
import { staffTime } from "@/shared/format/dates";
import { lockedWhile } from "../../locked";

type Same = Extract<FunctionReturnType<typeof api.visits.day.createCustomer>, { kind: "same" }>["customers"];

const contactText = (contact: Same[number]["contact"]) =>
  contact.kind === "phone" ? `phone ending ${contact.last4}` : contact.kind === "email" ? contact.masked : contact.kind === "phoneOnFile" ? "phone on file" : "no contact";

export const tryAgain = (retryAt: number) => `Too many tries. Try again after ${staffTime(retryAt)}.`;

/** Who was made of these words, when what came after it failed: trying again goes on with them. */
export type Made = { of: string; customerId: Id<"customers"> } | null;
/** What closing the form now would lose: words not saved yet, or the answer to a save. */
export type Held = "typed" | "saving" | null;

/** A new customer: the server looks for the same phone or email before making one. */
export default function NewCustomerForm({ name: given = "", everyone, madeRef, onHeld, onDone, onMatch }: {
  name?: string;
  /** With `openAll`: sees who has the number, and may add another profile with it. */
  everyone: boolean;
  /** Kept by whoever draws this for as long as someone may try again: closing the form makes nobody twice. */
  madeRef: RefObject<Made>;
  onHeld: (held: Held) => void;
  /** Without it, inside "Link customer": link by the number or email typed here. */
  onMatch?: (match: string) => void;
  /** Made, or picked from the ones found. What it goes on to do is waited for, so nobody is made twice meanwhile. */
  onDone: (customerId: Id<"customers">, made: boolean) => unknown;
}) {
  const create = useMutation(api.visits.day.createCustomer);
  const [name, setName] = useState(given);
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [same, setSame] = useState<Same | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const held = busy ? "saving" : name.trim() !== given.trim() || phone.trim() || email.trim() ? "typed" : null;
  useEffect(() => { onHeld(held); }, [held, onHeld]);
  useEffect(() => () => onHeld(null), [onHeld]);
  async function save(anyway: boolean) {
    setBusy(true);
    setError("");
    try {
      const about = { name: name.trim(), ...(phone.trim() ? { phone: phone.trim() } : {}), ...(email.trim() ? { email: email.trim() } : {}) }, of = JSON.stringify(about);
      if (madeRef.current?.of === of) return void await onDone(madeRef.current.customerId, true);
      const result = await create({ ...about, anyway });
      if (result.kind === "created") {
        madeRef.current = { of, customerId: result.customerId };
        await onDone(result.customerId, true);
      }
      else if (result.kind === "limited") setError(tryAgain(result.retryAt));
      else setSame(result.customers);
    } catch (failure) {
      setError(errorText(failure, "Couldn't add the customer. Check your connection and try again."));
    } finally {
      setBusy(false);
    }
  }
  const change = (set: (value: string) => void) => (event: { target: { value: string } }) => { set(event.target.value); setSame(null); };
  return (
    <form {...lockedWhile(busy)} className="grid gap-3" onSubmit={(event) => { event.preventDefault(); void save(false); }}>
      <label className="grid gap-1 text-sm font-medium">Name<Input value={name} onChange={change(setName)} required maxLength={120} autoComplete="off" className="h-11" /></label>
      <label className="grid gap-1 text-sm font-medium">Phone<Input value={phone} onChange={change(setPhone)} type="tel" autoComplete="off" className="h-11" /></label>
      <label className="grid gap-1 text-sm font-medium">Email<Input value={email} onChange={change(setEmail)} type="email" autoComplete="off" className="h-11" /></label>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      {same ? (
        <div role="alert" className="grid gap-2 rounded-lg border border-border p-3 text-sm">
          <p className="font-medium">Someone with this phone or email is already a customer.</p>
          {everyone ? (
            <>
              {same.map((customer) => (
                <Button key={customer.id} type="button" variant="outline" className="h-auto min-h-11 justify-start whitespace-normal text-left" onClick={() => onDone(customer.id, false)}>
                  Use {customer.name}, {contactText(customer.contact)}
                </Button>
              ))}
              <Button type="button" variant="ghost" className="min-h-11" disabled={busy} onClick={() => void save(true)}>Add a new customer anyway</Button>
            </>
          ) : onMatch ? (
            <Button type="button" className="min-h-11" onClick={() => onMatch(phone.trim() || email.trim())}>Link by this {phone.trim() ? "number" : "email"}</Button>
          ) : null}
        </div>
      ) : <Button type="submit" className="min-h-11" disabled={busy || !name.trim()}>Add customer</Button>}
    </form>
  );
}
