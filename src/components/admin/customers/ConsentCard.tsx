"use client";

import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { CHANNEL_LABELS, CONSENT_CHANNELS, SOURCE_LABELS, type ConsentChannel, type ConsentSource } from "convex/shared/customerConsent";
import { useId, useRef, useState, type FormEvent } from "react";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { errorText } from "@/lib/staff-bookings";
import { staffDate, staffDateTime } from "@/lib/staff-time";
import { cn } from "@/lib/utils";
import { TOUCH } from "./customer-ui";

type Consent = FunctionReturnType<typeof api.pos.customerConsent.customerConsent>;
type ChannelState = Consent["channels"][number];
/** `refusal`: a Not asked channel the guest said no to, recorded as a withdrawal so a merge can't turn it into Agreed. */
type Dialogs = { kind: "record" } | { kind: "withdraw"; channel: ConsentChannel; refusal: boolean } | null;

const SOURCES = Object.keys(SOURCE_LABELS) as ConsentSource[];

/** "Agreed", "Withdrawn" or "Not asked". */
export const consentStatus = (state: Pick<ChannelState, "granted">) => (state.granted === null ? "Not asked" : state.granted ? "Agreed" : "Withdrawn");

/** How and when it was recorded: "3 Dec · In person · Mali". */
export function consentDetail(state: Pick<ChannelState, "at" | "source" | "by">) {
  if (state.at === null || !state.source) return null;
  return [staffDate(state.at), SOURCE_LABELS[state.source], state.by].filter(Boolean).join(" · ");
}

/**
 * Marketing consent (PDPA) on the profile: each channel's state with when and how it was recorded,
 * Record consent and Withdraw, and the history. Every channel is off until the guest agrees. Staff
 * record it; nothing here sends a message.
 */
export function ConsentCard({ customerId, canEdit, canGrant, className, onSaved }: {
  customerId: Id<"customers">; canEdit: boolean; canGrant: boolean; className?: string; onSaved: (message: string) => void;
}) {
  const consent = useQuery(api.pos.customerConsent.customerConsent, { customerId });
  const headingId = useId();
  const [dialog, setDialog] = useState<Dialogs>(null);
  const [history, setHistory] = useState(false);
  const opener = useRef<HTMLButtonElement | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  // After a withdrawal its Withdraw button is gone, so focus lands on the card heading instead.
  const toHeading = useRef(false);
  const open = (next: Exclude<Dialogs, null>, from: HTMLButtonElement) => { opener.current = from; toHeading.current = false; setDialog(next); };
  const saved = (message: string) => { setDialog(null); onSaved(message); };
  return (
    <section aria-labelledby={headingId} className={cn("grid content-start gap-3", className)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 ref={heading} id={headingId} tabIndex={-1} className="text-lg font-semibold outline-none">Marketing consent</h3>
        {canEdit && canGrant ? <Button variant="outline" onClick={(event) => open({ kind: "record" }, event.currentTarget)}>Record consent</Button> : null}
      </div>
      <p className="text-xs text-muted-foreground">Off until the guest agrees. Review requests, return offers and occasion messages need it; messages about a booking or bill they already have, and the one feedback email after a stay, don&apos;t.</p>
      {consent === undefined ? <SkeletonRows label="Loading consent" rows={3} /> : <>
        <ul aria-label="Consent by channel" className="grid divide-y divide-border">
          {consent.channels.map((state) => {
            const detail = consentDetail(state);
            return (
              <li key={state.channel} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2 text-sm">
                <div className="grid min-w-0 gap-0.5">
                  <span className="font-medium">{CHANNEL_LABELS[state.channel]}</span>
                  <span className="text-xs text-muted-foreground">
                    <span className={cn(state.granted && "font-medium text-emerald-700 dark:text-emerald-400")}>{consentStatus(state)}</span>
                    {detail ? ` · ${detail}` : ""}
                  </span>
                </div>
                {canEdit && state.granted ? (
                  <Button variant="link" className={cn("h-auto p-0", TOUCH)} aria-label={`Withdraw ${CHANNEL_LABELS[state.channel]} consent`}
                    onClick={(event) => open({ kind: "withdraw", channel: state.channel, refusal: false }, event.currentTarget)}>Withdraw</Button>
                ) : canEdit && state.granted === null ? (
                  <Button variant="link" className={cn("h-auto p-0", TOUCH)} aria-label={`Record ${CHANNEL_LABELS[state.channel]} refusal`}
                    onClick={(event) => open({ kind: "withdraw", channel: state.channel, refusal: true }, event.currentTarget)}>Record refusal</Button>
                ) : null}
              </li>
            );
          })}
        </ul>
        {consent.history.length ? (
          <div className="grid gap-2">
            <Button variant="link" className={cn("h-auto justify-self-start p-0", TOUCH)} aria-expanded={history} onClick={() => setHistory(!history)}>{history ? "Hide consent history" : "Show consent history"}</Button>
            {history ? (
              <ol aria-label="Consent history" className="grid gap-1 text-xs">
                {consent.history.map((event) => (
                  <li key={event.key} className="rounded-md border border-border p-2">
                    <span className="font-medium">{CHANNEL_LABELS[event.channel]} · {event.granted ? "Agreed" : "Withdrawn"}</span>
                    <span className="block text-muted-foreground">{staffDateTime(event.at)} · {SOURCE_LABELS[event.source]} · {event.by} · wording {event.wording}</span>
                    {event.wordingText ? (
                      <details className="mt-1">
                        <summary className={cn("cursor-pointer text-muted-foreground underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring", TOUCH)}>Wording shown</summary>
                        <p className="mt-1">{event.wordingText}</p>
                      </details>
                    ) : null}
                  </li>
                ))}
                {consent.more ? <li className="text-muted-foreground">Showing the latest {consent.history.length}. Older entries are kept.</li> : null}
              </ol>
            ) : null}
          </div>
        ) : null}
      </>}
      <Dialog open={dialog !== null} onOpenChange={(next) => { if (!next) setDialog(null); }}>
        <DialogContent onCloseAutoFocus={(event) => { event.preventDefault(); (toHeading.current ? heading.current : opener.current)?.focus(); }}>
          {dialog?.kind === "record" && consent ? <RecordConsentForm customerId={customerId} consent={consent} onCancel={() => setDialog(null)} onSaved={saved} /> : null}
          {dialog?.kind === "withdraw" && consent ? <WithdrawForm customerId={customerId} channel={dialog.channel} refusal={dialog.refusal} wording={consent.withdrawal} onCancel={() => setDialog(null)} onSaved={(message) => { toHeading.current = true; saved(message); }} /> : null}
        </DialogContent>
      </Dialog>
    </section>
  );
}

function useWrite(onSaved: (message: string) => void) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function run(task: () => Promise<unknown>, success: string) {
    if (pending) return;
    setPending(true);
    setError("");
    try { await task(); onSaved(success); }
    catch (err) { setError(errorText(err, "Couldn't save this. Try again.")); }
    finally { setPending(false); }
  }
  return { pending, error, setError, run };
}

/** How the guest told staff: one choice. */
function SourceField({ value, onChange, label }: { value: ConsentSource | null; onChange: (value: ConsentSource) => void; label: string }) {
  const legendId = useId();
  return (
    <fieldset aria-labelledby={legendId} className="grid gap-2">
      <legend id={legendId} className="text-sm font-medium">{label}</legend>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {SOURCES.map((source) => (
          <label key={source} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-md border border-border px-3 text-sm has-[:checked]:border-foreground has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring">
            <input type="radio" name="source" value={source} checked={value === source} onChange={() => onChange(source)} className="size-4" />
            {SOURCE_LABELS[source]}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/**
 * Record consent: the current wording (staff show or read it to the guest first), the channels the
 * guest agreed to, and how they said so. Channels already agreed are shown checked and fixed.
 */
export function RecordConsentForm({ customerId, consent, onCancel, onSaved }: {
  customerId: Id<"customers">; consent: Pick<Consent, "channels" | "wording">; onCancel: () => void; onSaved: (message: string) => void;
}) {
  const record = useMutation(api.pos.customerConsent.recordConsent);
  const { pending, error, setError, run } = useWrite(onSaved);
  const agreed = new Set(consent.channels.filter((state) => state.granted).map((state) => state.channel));
  const [channels, setChannels] = useState<ConsentChannel[]>([]);
  const [source, setSource] = useState<ConsentSource | null>(null);
  const legendId = useId();
  const wordingId = useId();
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!channels.length) return setError("Choose the channels the guest agreed to.");
    if (!source) return setError("Choose how the guest told you.");
    // The wording version this dialog showed: the server refuses it once the wording has changed.
    void run(() => record({ customerId, channels, source, wording: consent.wording.version }), "Consent recorded.");
  }
  const toggle = (channel: ConsentChannel, on: boolean) => setChannels(on ? [...channels, channel] : channels.filter((value) => value !== channel));
  return (
    <form onSubmit={submit} className="grid gap-4">
      <DialogHeader>
        <DialogTitle>Record consent</DialogTitle>
        <DialogDescription>Show or read these words to the guest. Record only the channels they agree to.</DialogDescription>
      </DialogHeader>
      <figure className="grid gap-1 rounded-md border border-border bg-muted/40 p-3">
        <blockquote id={wordingId} className="text-sm">{consent.wording.text}</blockquote>
        <figcaption className="text-xs text-muted-foreground">Wording {consent.wording.version}</figcaption>
      </figure>
      <fieldset aria-labelledby={legendId} aria-describedby={wordingId} className="grid gap-2">
        <legend id={legendId} className="text-sm font-medium">Channels the guest agreed to</legend>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {CONSENT_CHANNELS.map((channel) => {
            const already = agreed.has(channel);
            return (
              <label key={channel} className={cn("flex min-h-11 items-center gap-2 rounded-md border border-border px-3 text-sm has-[:checked]:border-foreground has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-ring", already ? "text-muted-foreground" : "cursor-pointer")}>
                <input type="checkbox" checked={already || channels.includes(channel)} disabled={already} onChange={(event) => toggle(channel, event.target.checked)} className="size-4" />
                {CHANNEL_LABELS[channel]}{already ? " · already agreed" : ""}
              </label>
            );
          })}
        </div>
      </fieldset>
      <SourceField value={source} onChange={setSource} label="How did the guest tell you?" />
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" disabled={pending} onClick={onCancel}>Cancel</Button>
        <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Record consent"}</Button>
      </div>
    </form>
  );
}

/**
 * Withdraw one channel, or record a refusal on one never asked: both are kept as a withdrawal with how
 * the guest said so and the withdrawal wording, so a merge can't turn the guest's no into Agreed.
 */
export function WithdrawForm({ customerId, channel, wording, refusal = false, onCancel, onSaved }: {
  customerId: Id<"customers">; channel: ConsentChannel; wording: Consent["withdrawal"]; refusal?: boolean; onCancel: () => void; onSaved: (message: string) => void;
}) {
  const withdraw = useMutation(api.pos.customerConsent.withdrawConsent);
  const { pending, error, setError, run } = useWrite(onSaved);
  const [source, setSource] = useState<ConsentSource | null>(null);
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!source) return setError("Choose how the guest told you.");
    // The withdrawal wording version this dialog showed: the server refuses it once it has changed.
    void run(() => withdraw({ customerId, channel, source, wording: wording.version }), refusal ? "Refusal recorded." : "Consent withdrawn.");
  }
  return (
    <form onSubmit={submit} className="grid gap-4">
      <DialogHeader>
        <DialogTitle>{refusal ? `Record ${CHANNEL_LABELS[channel]} refusal` : `Withdraw ${CHANNEL_LABELS[channel]} consent`}</DialogTitle>
        <DialogDescription>{refusal
          ? "The guest said no to marketing on this channel. Confirm this with them; it is recorded and kept."
          : "Confirm this with the guest. The withdrawal is recorded and kept; with no channel left, their outreach leaves To chase."}</DialogDescription>
      </DialogHeader>
      <figure className="grid gap-1 rounded-md border border-border bg-muted/40 p-3">
        <blockquote className="text-sm">{wording.text}</blockquote>
        <figcaption className="text-xs text-muted-foreground">Wording {wording.version}</figcaption>
      </figure>
      <SourceField value={source} onChange={setSource} label="How did the guest tell you?" />
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" disabled={pending} onClick={onCancel}>Cancel</Button>
        <Button type="submit" variant="destructive" disabled={pending}>{pending ? "Saving…" : refusal ? "Record refusal" : "Withdraw consent"}</Button>
      </div>
    </form>
  );
}
