import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useId, useRef, useState, type ReactNode } from "react";
import { EmptyState, SkeletonRows, useDebounced } from "@/components/admin/admin-bulk";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import Link from "@/platform/link";
import { errorText } from "@/shared/format/errors";
import { staffDate, staffDateTime } from "@/shared/format/dates";
import { cn } from "@/lib/utils";
import { CHANNELS } from "./customer-history";
import { chatPath, contactLabel, TOUCH } from "./customer-ui";

const TEXT_LINK = cn("inline-flex items-center text-sm font-medium underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring", TOUCH);

/** One write at a time; its error stays beside the list. */
function useLinkWrite(onSaved: (message: string) => void) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function run(task: () => Promise<unknown>, success: string) {
    if (pending) return false;
    setPending(true);
    setError("");
    try { await task(); onSaved(success); return true; }
    catch (err) { setError(errorText(err, "Couldn't save this link. Try again.")); return false; }
    finally { setPending(false); }
  }
  return { pending, error, setError, run };
}

function Section({ title, action, children, className }: { title: string; action?: ReactNode; children: ReactNode; className?: string }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className={cn("grid content-start gap-3", className)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={id} className="text-lg font-semibold">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

/**
 * Chats linked to this customer, each opening in Chats, with Unlink. WhatsApp chats whose number is
 * exactly this customer's phone are suggested for a one-tap Link; staff link others here or from the chat.
 */
export function CustomerChats({ customerId, canLink, className, onSaved }: { customerId: Id<"customers">; canLink: boolean; className?: string; onSaved: (message: string) => void }) {
  const chats = useQuery(api.pos.customerLinks.customerConversations, { customerId });
  const suggestions = useQuery(api.pos.customerLinks.chatSuggestions, canLink ? { customerId } : "skip");
  const unlink = useMutation(api.pos.customerLinks.unlinkConversation);
  const confirm = useMutation(api.pos.customerLinks.confirmChatSuggestion);
  const { pending, error, run } = useLinkWrite(onSaved);
  const [choosing, setChoosing] = useState(false);
  const linkButton = useRef<HTMLButtonElement>(null);
  return (
    <Section title="Chats" className={className} action={canLink ? <Button ref={linkButton} variant="ghost" className="-mr-4" onClick={() => setChoosing(true)}>Link a chat</Button> : null}>
      {suggestions?.length ? (
        <ul aria-label="Suggested chats" className="grid divide-y divide-border border-b border-border">
          {suggestions.map((chat) => (
            <li key={chat._id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
              <span>Phone matches this {CHANNELS[chat.channel]} chat{chat.name ? ` · ${chat.name}` : ""} <span className="text-xs text-muted-foreground">· last message {staffDate(chat.lastAt)}</span></span>
              <Button variant="ghost" className="-mr-4" disabled={pending} onClick={() => void run(() => confirm({ conversationId: chat._id, customerId }), "Chat linked.")}>Link</Button>
            </li>
          ))}
        </ul>
      ) : null}
      {chats === undefined ? <SkeletonRows label="Loading chats" rows={2} /> : chats.items.length === 0 ? <EmptyState compact>No chats linked yet.</EmptyState> : (
        <ul className="grid divide-y divide-border">
          {chats.items.map((chat) => (
            <li key={chat._id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
              <div className="grid min-w-0 gap-0.5">
                <span className="font-medium">{CHANNELS[chat.channel]}{chat.name ? ` · ${chat.name}` : ""}</span>
                <span className="text-xs text-muted-foreground">Last message {staffDateTime(chat.lastAt)}</span>
              </div>
              <div className="flex items-center gap-3">
                <Link href={chatPath(chat._id)} className={TEXT_LINK}>Open chat</Link>
                {canLink ? <Button variant="link" className={cn("h-auto p-0", TOUCH)} disabled={pending} aria-label={`Unlink ${CHANNELS[chat.channel]} chat`}
                  onClick={() => void run(() => unlink({ conversationId: chat._id, expected: chat.link }), "Chat unlinked.")}>Unlink</Button> : null}
              </div>
            </li>
          ))}
        </ul>
      )}
      {chats?.more ? <p className="text-xs text-muted-foreground">Showing the latest 20 chats.</p> : null}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <Dialog open={choosing} onOpenChange={setChoosing}>
        <DialogContent onCloseAutoFocus={(event) => { event.preventDefault(); linkButton.current?.focus(); }}>
          <DialogHeader>
            <DialogTitle>Link a chat</DialogTitle>
            <DialogDescription>Chats from this customer’s phone or email are listed first. Search to find another.</DialogDescription>
          </DialogHeader>
          {choosing ? <ChatChoices customerId={customerId} onLinked={(message) => { setChoosing(false); onSaved(message); }} /> : null}
        </DialogContent>
      </Dialog>
    </Section>
  );
}

function ChatChoices({ customerId, onLinked }: { customerId: Id<"customers">; onLinked: (message: string) => void }) {
  const [query, setQuery] = useState("");
  const search = useDebounced(query.trim());
  const choices = useQuery(api.pos.customerLinks.conversationChoices, { customerId, ...(search.length >= 2 ? { query: search } : {}) });
  const link = useMutation(api.pos.customerLinks.linkConversation);
  const { pending, error, run } = useLinkWrite(onLinked);
  const id = useId();
  return (
    <div className="grid gap-3">
      <div className="grid gap-1">
        <Label htmlFor={id}>Search chats</Label>
        <Input id={id} value={query} maxLength={100} placeholder="Name, phone or email" onChange={(event) => setQuery(event.target.value)} className="h-11" />
      </div>
      {choices === undefined ? <SkeletonRows label="Loading chats" rows={2} /> : choices.length === 0 ? <EmptyState compact>No matching chats.</EmptyState> : (
        <ul className="grid max-h-80 divide-y divide-border overflow-y-auto">
          {choices.map((chat) => (
            <li key={chat._id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
              <div className="grid min-w-0 gap-0.5">
                <span className="font-medium">{CHANNELS[chat.channel]}{chat.name ? ` · ${chat.name}` : ""}</span>
                <span className="text-xs text-muted-foreground">{contactLabel(chat.contact)} · last message {staffDate(chat.lastAt)}{chat.linkedTo ? ` · linked to ${chat.linkedTo}` : ""}</span>
              </div>
              <Button variant="ghost" disabled={pending}
                onClick={() => void run(() => link({ conversationId: chat._id, customerId, expected: chat.link }), "Chat linked.")}>{chat.linkedTo ? "Move here" : "Link"}</Button>
            </li>
          ))}
        </ul>
      )}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    </div>
  );
}
