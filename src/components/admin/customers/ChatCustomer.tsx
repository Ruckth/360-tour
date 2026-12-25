import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useId, useState } from "react";
import { useDebounced } from "@/components/admin/admin-bulk";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import Link from "@/platform/link";
import { errorText } from "@/shared/format/errors";
import { cn } from "@/lib/utils";
import { canOpenCustomers } from "../admin-access";
import { useStaffAccess } from "../staff-access";
import { contactLabel, customerPath, TOUCH } from "./customer-ui";
import { PageLink } from "./PageLink";

const RESULTS = 5;

/**
 * The chat's customer, in the chat details: View customer and Unlink when linked; otherwise a one-tap
 * "Phone matches …" suggestion when the WhatsApp number is exactly one customer's phone, and Link to
 * customer from a search. Every link is a staff action.
 * Company-wide staff with Customers only; nobody else gets it or its reads.
 */
export function ChatCustomer({ conversationId }: { conversationId: Id<"conversations"> }) {
  if (!canOpenCustomers(useStaffAccess())) return null;
  return <ChatCustomerPanel conversationId={conversationId} />;
}

function ChatCustomerPanel({ conversationId }: { conversationId: Id<"conversations"> }) {
  const data = useQuery(api.pos.customerLinks.conversationCustomer, { conversationId });
  const link = useMutation(api.pos.customerLinks.linkConversation);
  // A suggestion is confirmed through its own mutation, which checks the match again before linking.
  const confirm = useMutation(api.pos.customerLinks.confirmChatSuggestion);
  const unlink = useMutation(api.pos.customerLinks.unlinkConversation);
  const [choosing, setChoosing] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function run(task: () => Promise<unknown>) {
    setPending(true);
    setError("");
    try { await task(); setChoosing(false); }
    catch (err) { setError(errorText(err, "Couldn't change this chat's customer. Try again.")); }
    finally { setPending(false); }
  }
  if (data === undefined) return <p className="text-sm text-muted-foreground">Loading customer…</p>;
  if (data === null) return null;
  const { customer } = data;
  return (
    <div className="grid gap-2 text-sm">
      <p className="font-medium">Customer</p>
      {customer ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <PageLink target={{ customerId: customer.mergedInto ?? customer._id }} closed={<span>{customer.name}</span>} off={<Link href={customerPath(customer.mergedInto ?? customer._id)} className={cn("inline-flex items-center underline underline-offset-4", TOUCH)}>View customer: {customer.name}</Link>}>
            {href => <Link href={href} className={cn("inline-flex items-center underline underline-offset-4", TOUCH)}>View customer: {customer.name}</Link>}
          </PageLink>
          <Button variant="link" className={cn("h-auto p-0", TOUCH)} disabled={pending} onClick={() => void run(() => unlink({ conversationId, expected: data.link }))}>Unlink</Button>
        </div>
      ) : data.suggestion ? (
        // One tap writes a normal staff link; nothing links on its own.
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>Phone matches {data.suggestion.name} <span className="text-xs text-muted-foreground">({contactLabel(data.suggestion.contact)})</span></span>
          <Button disabled={pending} onClick={() => { const id = data.suggestion!._id; void run(() => confirm({ conversationId, customerId: id })); }}>Link</Button>
        </div>
      ) : <p className="text-muted-foreground">Not linked to a customer.</p>}
      {choosing ? <CustomerSearch disabled={pending} onPick={(customerId) => void run(() => link({ conversationId, customerId, expected: data.link }))} onCancel={() => setChoosing(false)} />
        : <Button variant="outline" className="justify-self-start" onClick={() => setChoosing(true)}>{customer ? "Change customer" : "Link to customer"}</Button>}
      {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
    </div>
  );
}

function CustomerSearch({ disabled, onPick, onCancel }: { disabled: boolean; onPick: (customerId: Id<"customers">) => void; onCancel: () => void }) {
  const [query, setQuery] = useState("");
  const search = useDebounced(query.trim());
  const results = useQuery(api.pos.customers.listCustomers, search.length >= 2 ? { query: search, archived: false, paginationOpts: { numItems: RESULTS, cursor: null } } : "skip");
  const id = useId();
  return (
    <div className="grid gap-2">
      <Label htmlFor={id}>Find customer</Label>
      <Input id={id} autoFocus value={query} maxLength={200} placeholder="Name, phone or email" onChange={(event) => setQuery(event.target.value)} className="h-11" />
      {search.length < 2 ? <p className="text-xs text-muted-foreground">Type at least 2 characters.</p>
        : results === undefined ? <p className="text-xs text-muted-foreground">Searching…</p>
        : results.page.length === 0 ? <p className="text-xs text-muted-foreground">No customers match.</p> : (
          <ul className="grid gap-1">
            {results.page.filter((row) => !row.mergedInto).map((row) => (
              <li key={row._id}>
                <Button variant="outline" className="h-auto min-h-11 w-full justify-between whitespace-normal text-left" disabled={disabled} onClick={() => onPick(row._id)}>
                  <span className="font-medium">{row.name}</span><span className="text-xs text-muted-foreground">{contactLabel(row.contact)}</span>
                </Button>
              </li>
            ))}
          </ul>
        )}
      <Button variant="ghost" className="justify-self-start" onClick={onCancel}>Cancel</Button>
    </div>
  );
}
