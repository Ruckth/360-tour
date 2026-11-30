"use client";

import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useId, useRef, useState, type ReactNode } from "react";
import { EmptyState, SkeletonRows, useDebounced } from "@/components/admin/admin-bulk";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import Link from "@/platform/link";
import { errorText } from "@/lib/staff-bookings";
import { staffDate, staffDateTime } from "@/lib/staff-time";
import { cn } from "@/lib/utils";
import { CHANNELS, ratingText } from "./customer-history";
import { chatPath, contactLabel, TOUCH } from "./customer-ui";
import { resortDateLabel } from "./customer-value";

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
    <Section title="Chats" className={className} action={canLink ? <Button ref={linkButton} variant="outline" onClick={() => setChoosing(true)}>Link a chat</Button> : null}>
      {suggestions?.length ? (
        <ul aria-label="Suggested chats" className="grid gap-1">
          {suggestions.map((chat) => (
            <li key={chat._id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border p-2 text-sm">
              <span>Phone matches this {CHANNELS[chat.channel]} chat{chat.name ? ` · ${chat.name}` : ""} <span className="text-xs text-muted-foreground">· last message {staffDate(chat.lastAt)}</span></span>
              <Button disabled={pending} onClick={() => void run(() => confirm({ conversationId: chat._id, customerId }), "Chat linked.")}>Link</Button>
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
        <ul className="grid max-h-80 gap-1 overflow-y-auto">
          {choices.map((chat) => (
            <li key={chat._id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border p-2 text-sm">
              <div className="grid min-w-0 gap-0.5">
                <span className="font-medium">{CHANNELS[chat.channel]}{chat.name ? ` · ${chat.name}` : ""}</span>
                <span className="text-xs text-muted-foreground">{contactLabel(chat.contact)} · last message {staffDate(chat.lastAt)}{chat.linkedTo ? ` · linked to ${chat.linkedTo}` : ""}</span>
              </div>
              <Button variant={chat.linkedTo ? "outline" : "default"} disabled={pending}
                onClick={() => void run(() => link({ conversationId: chat._id, customerId, expected: chat.link }), "Chat linked.")}>{chat.linkedTo ? "Move here" : "Link"}</Button>
            </li>
          ))}
        </ul>
      )}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    </div>
  );
}

/** Reviews staff linked to this customer: rating, date and status, with Unlink. Never linked by author name. */
export function CustomerReviews({ customerId, canLink, className, onSaved }: { customerId: Id<"customers">; canLink: boolean; className?: string; onSaved: (message: string) => void }) {
  const reviews = useQuery(api.pos.customerLinks.customerReviews, { customerId });
  const unlink = useMutation(api.pos.customerLinks.unlinkReview);
  const { pending, error, run } = useLinkWrite(onSaved);
  const [choosing, setChoosing] = useState(false);
  const linkButton = useRef<HTMLButtonElement>(null);
  return (
    <Section title="Reviews" className={className} action={canLink ? <Button ref={linkButton} variant="outline" onClick={() => setChoosing(true)}>Link a review</Button> : null}>
      {reviews === undefined ? <SkeletonRows label="Loading reviews" rows={2} /> : reviews.items.length === 0 ? <EmptyState compact>No reviews linked yet.</EmptyState> : (
        <ul className="grid divide-y divide-border">
          {reviews.items.map((review) => (
            <li key={review._id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
              <div className="grid min-w-0 gap-0.5">
                <span className="font-medium">{ratingText(review.rating)}{review.title ? ` · ${review.title}` : ""}</span>
                <span className="text-xs text-muted-foreground">{review.property} · {resortDateLabel(review.date)} · <ReviewStatus status={review.status} /></span>
              </div>
              {canLink ? <Button variant="link" className={cn("h-auto p-0", TOUCH)} disabled={pending} aria-label={`Unlink review from ${resortDateLabel(review.date)}`}
                onClick={() => void run(() => unlink({ reviewId: review._id, expected: review.link }), "Review unlinked.")}>Unlink</Button> : null}
            </li>
          ))}
        </ul>
      )}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <Dialog open={choosing} onOpenChange={setChoosing}>
        <DialogContent onCloseAutoFocus={(event) => { event.preventDefault(); linkButton.current?.focus(); }}>
          <DialogHeader>
            <DialogTitle>Link a review</DialogTitle>
            <DialogDescription>Latest reviews first. Link one only when you know this customer wrote it: a matching name isn’t enough.</DialogDescription>
          </DialogHeader>
          {choosing ? <ReviewChoices customerId={customerId} onLinked={(message) => { setChoosing(false); onSaved(message); }} /> : null}
        </DialogContent>
      </Dialog>
    </Section>
  );
}

const ReviewStatus = ({ status }: { status: "verified" | "unverified" }) => <>{status === "verified" ? "Verified stay" : "Not verified"}</>;

function ReviewChoices({ customerId, onLinked }: { customerId: Id<"customers">; onLinked: (message: string) => void }) {
  // Fixed pages with Previous and Next (each page's own cursor), so a review added meanwhile never drops a row.
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const [villa, setVilla] = useState<Id<"properties"> | null>(null);
  const page = useQuery(api.pos.customerLinks.reviewChoices, { cursor: cursors.at(-1) ?? null, propertyId: villa });
  // The last page's villas stay listed while a new page loads, so the filter doesn't jump.
  const [shown, setShown] = useState(page);
  if (page !== undefined && page !== shown) setShown(page);
  const villas = shown?.villas ?? [];
  const link = useMutation(api.pos.customerLinks.linkReview);
  const { pending, error, run } = useLinkWrite(onLinked);
  const villaId = useId();
  const filter = villas.length > 1 ? (
    <div className="grid gap-1">
      <Label htmlFor={villaId}>Villa</Label>
      <select id={villaId} value={villa ?? ""} onChange={(event) => { setVilla((event.target.value || null) as Id<"properties"> | null); setCursors([null]); }}
        className="h-11 rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-2 focus-visible:outline-ring">
        <option value="">All villas</option>
        {villas.map((option) => <option key={option._id} value={option._id}>{option.name}</option>)}
      </select>
    </div>
  ) : null;
  if (page === undefined) return <div className="grid gap-2">{filter}<SkeletonRows label="Loading reviews" rows={3} /></div>;
  const results = page.page;
  const hasNext = !page.isDone && Boolean(page.continueCursor);
  return (
    <div className="grid gap-2">
      {filter}
      {results.length === 0 ? <EmptyState compact>{cursors.length > 1 ? "No more reviews." : villa ? "No reviews for this villa yet." : "No reviews yet."}</EmptyState> : (
        <ul className="grid max-h-80 gap-1 overflow-y-auto">
          {results.map((review) => {
            const here = review.link.customerId === customerId;
            return (
              <li key={review._id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border p-2 text-sm">
                <div className="grid min-w-0 gap-0.5">
                  <span className="font-medium">{review.author} · {ratingText(review.rating)}</span>
                  <span className="text-xs text-muted-foreground">{review.property} · {resortDateLabel(review.date)}{review.linkedTo ? ` · linked to ${review.linkedTo}` : ""}</span>
                </div>
                {here ? <Badge variant="muted">Linked here</Badge> : (
                  <Button variant={review.linkedTo ? "outline" : "default"} disabled={pending}
                    onClick={() => void run(() => link({ reviewId: review._id, customerId, expected: review.link }), "Review linked.")}>{review.linkedTo ? "Move here" : "Link"}</Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {cursors.length > 1 || hasNext ? (
        <nav aria-label="Review pages" className="flex justify-end gap-2">
          <Button variant="outline" disabled={cursors.length === 1} onClick={() => setCursors(cursors.slice(0, -1))}>Newer</Button>
          <Button variant="outline" disabled={!hasNext} onClick={() => setCursors([...cursors, page.continueCursor])}>Older</Button>
        </nav>
      ) : null}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    </div>
  );
}
