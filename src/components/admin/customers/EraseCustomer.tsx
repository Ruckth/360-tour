import { ChevronRight } from "lucide-react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useId, useState, type FormEvent, type ReactNode } from "react";
import { EmptyState, SkeletonRows } from "@/components/admin/admin-bulk";
import { useStaffAccess } from "@/components/admin/staff-access";
import type { CustomerId } from "@/components/checkout/types";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import Link from "@/platform/link";
import type { AppHref } from "@/platform/href";
import { staffDateTime } from "@/shared/format/dates";
import { errorText } from "@/shared/format/errors";
import { CustomerLedger } from "./CustomerLedger";
import { customerPath } from "./customer-ui";
import { ErasureList } from "./ErasureList";
import { useKeptQuery } from "@/shared/convex/kept-queries";

type Status = FunctionReturnType<typeof api.visits.erasure.status>;
type Preview = FunctionReturnType<typeof api.visits.erasure.preview>;

const same = (a: string, b: string) => a.trim().replace(/\s+/g, " ").toLowerCase() === b.trim().replace(/\s+/g, " ").toLowerCase();
const records = (count: number) => count === 1 ? "1 record" : `${count.toLocaleString("en-US")} records`;

/** One write at a time, with what went wrong. */
function useTask(fallback: string) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const run = async (task: () => Promise<unknown>) => {
    setPending(true);
    setError("");
    try { await task(); return true; } catch (failure) { setError(errorText(failure, fallback)); return false; } finally { setPending(false); }
  };
  return { pending, error, run };
}

/** Starts a look, also again. */
function useLook(customerId: CustomerId) {
  const look = useMutation(api.visits.erasure.look);
  const task = useTask("Couldn't start looking. Try again.");
  return { ...task, look: () => void task.run(() => look({ customerId: customerId as Id<"customers"> })) };
}

/** The buttons stay in reach under a long list; the bar covers the dialog's own bottom padding. */
function Actions({ children }: { children: ReactNode }) {
  // `--pane-pad`: the quick view's own padding, when this is its content.
  return <div className="sticky -bottom-(--pane-pad,max(1.5rem,env(safe-area-inset-bottom))) z-10 -mx-(--pane-pad,1.5rem) -mb-(--pane-pad,max(1.5rem,env(safe-area-inset-bottom))) flex flex-wrap justify-end gap-2 border-t border-border bg-card px-(--pane-pad,1.5rem) pt-3 pb-(--pane-pad,max(1.5rem,env(safe-area-inset-bottom))) [&>*]:min-h-11">{children}</div>;
}

/**
 * Erasing a customer, one step at a time: what it does, looking for their records (which changes nothing),
 * the owner's choice line by line, and their name typed to erase. The steps are kept on the server, so
 * closing this loses nothing.
 */
export function EraseCustomer({ customerId, name, onCancel, onStarted }: { customerId: CustomerId; name: string; onCancel: () => void; onStarted: () => void }) {
  const id = customerId as Id<"customers">;
  const status = useQuery(api.visits.erasure.status, { customerId: id });
  const preview = useQuery(api.visits.erasure.preview, { customerId: id });
  const looking = useLook(customerId);
  const [confirming, setConfirming] = useState(false);
  if (!status || !preview) return <SkeletonRows label="Loading" />;
  const failure = looking.error ? <p role="alert" className="text-destructive">{looking.error}</p> : null;
  const keep = <Button type="button" variant="ghost" disabled={looking.pending} onClick={onCancel}>Keep customer</Button>;
  if (status.phase === "look" && status.state === "running") return (
    <div className="grid gap-4 text-sm">
      <Progress label="Looking for their records" value={status.progress} />
      <p>Nothing has been changed. You can close this and come back; the look goes on by itself.</p>
      <Actions><Button type="button" variant="ghost" onClick={onCancel}>Close</Button></Actions>
    </div>
  );
  if (status.phase === "look" && status.state === "ready") {
    if (confirming && !status.old) return <Confirm customerId={id} name={name} status={status} preview={preview} onBack={() => setConfirming(false)} onStarted={onStarted} />;
    return (
      <div className="grid gap-4 text-sm">
        <p className="text-base font-semibold">{status.lines ? `${records(status.lines)} may be theirs` : "Nothing else was found"}</p>
        {status.old
          ? <p role="alert" className="rounded-lg border border-destructive p-3">This list is out of date: a day has passed, or their profile changed. Look again before you erase.</p>
          : status.lines ? <p>Tick only what is really theirs. What you don’t tick isn’t changed.</p> : null}
        <Limits status={status} />
        <FinishFirst preview={preview} />
        <details className="group border-y border-border">
          <summary className="flex cursor-pointer list-none items-center gap-2 font-medium min-h-11 [&::-webkit-details-marker]:hidden"><ChevronRight aria-hidden className="size-4 shrink-0 motion-safe:transition-transform group-open:rotate-90" />What goes, what stays, what they lose</summary>
          <div className="grid gap-3 pb-3"><WhatItDoes /><Lost customerId={id} points={preview.points} /></div>
        </details>
        {status.numberNow && !status.old ? <TickAll customerId={id} count={status.numberNow} /> : null}
        {status.lines ? <ErasureList customerId={id} locked={status.old} /> : null}
        {failure}
        <Actions>
          <Button type="button" variant="ghost" disabled={looking.pending} onClick={looking.look}>Look again</Button>
          {status.old ? null : <Button type="button" onClick={() => setConfirming(true)}>{status.ticked ? `Next: ${records(status.ticked)} ticked` : "Next: nothing ticked"}</Button>}
        </Actions>
      </div>
    );
  }
  const stopped = status.phase === "look" && status.state === "failed";
  return (
    <div className="grid gap-4 text-sm">
      {stopped ? <p role="alert" className="rounded-lg border border-destructive p-3">Looking stopped before the end. Nothing was changed. Try again.</p> : null}
      <WhatItDoes />
      <FinishFirst preview={preview} />
      <Lost customerId={id} points={preview.points} />
      <p>First we look for records that may be theirs. This changes nothing. You choose before anything is erased.</p>
      {failure}
      <Actions>{keep}<Button type="button" disabled={looking.pending} onClick={looking.look}>{stopped ? "Try again" : "Look for their records"}</Button></Actions>
    </div>
  );
}

function WhatItDoes() {
  return (
    <ul className="grid list-disc gap-1 pl-5">
      <li>Goes: contact details, care records, photos, forms, results, and chats linked to them.</li>
      <li>Stays: stays, appointments and bills. They say “Erased customer”.</li>
      <li>Issued tax papers keep what they say.</li>
    </ul>
  );
}

function Lost({ customerId, points }: { customerId: Id<"customers">; points: number }) {
  return (
    <section className="grid gap-2 border-t border-border pt-3">
      <p className="font-semibold">They can’t use these again. They stay on the erased record.</p>
      <p>Points: <span className="tabular-nums">{points}</span></p>
      <CustomerLedger customerId={customerId} inDialog />
    </section>
  );
}

/** What stops the erasing, each with what to do and where; and what to come may be theirs. */
function FinishFirst({ preview: { blockers, questions } }: { preview: Preview }) {
  return <>
    {blockers.length ? (
      <section aria-label="Finish these first" className="grid gap-1 rounded-lg border border-destructive p-3">
        <p className="font-semibold">Finish these first</p>
        <ul className="grid gap-1">{blockers.map((item) => <li key={item.href + item.label} className="[overflow-wrap:anywhere]">
          <Link href={item.href as AppHref} className="inline-flex items-center underline underline-offset-4 min-h-11">{item.label}</Link>
          <p className="text-muted-foreground">{item.todo}</p>
        </li>)}</ul>
      </section>
    ) : null}
    {questions.length ? (
      <section aria-label="Is this theirs?" className="grid gap-1 border-t border-border pt-3">
        <p className="font-semibold">Is this theirs?</p>
        <p className="text-muted-foreground">Still to come, under their number or email, but not linked to them. If it is theirs, finish or cancel it first.</p>
        <ul className="grid gap-1">{questions.map((item) => <li key={item.href}><Link href={item.href as AppHref} className="inline-flex items-center underline underline-offset-4 min-h-11">{item.label}</Link></li>)}</ul>
      </section>
    ) : null}
  </>;
}

/** Why the list may not be everything. */
function Limits({ status }: { status: Status }) {
  const notes = [
    status.cut ? "There was too much to list it all. Some records that may name them aren’t shown." : null,
    status.unsearched.includes("shared") ? "We didn’t search with a number or email that another customer has too." : null,
    status.unsearched.includes("short") ? "We didn’t search with their number. It is too short to be a whole phone number." : null,
    status.unsearched.includes("resort") ? "We didn’t search with a number or email that belongs to the resort, staff, a partner or a supplier." : null,
  ].filter((note) => note !== null);
  return notes.length ? <ul className="grid gap-1 border-l-2 border-foreground/60 pl-3">{notes.map((note) => <li key={note}>{note}</li>)}</ul> : null;
}

function TickAll({ customerId, count }: { customerId: Id<"customers">; count: number }) {
  const tick = useMutation(api.visits.erasure.tick);
  const task = useTask("Couldn't tick them. Try again.");
  return <div className="grid gap-1">
    <Button type="button" variant="ghost" className="-ml-4 h-auto justify-self-start whitespace-normal text-left min-h-11" disabled={task.pending} onClick={() => void task.run(() => tick({ customerId, lines: "numberNow", ticked: true }))}>Tick all with their number now ({count})</Button>
    <p className="text-muted-foreground">Stays and appointments still to come are left out. Tick those one by one.</p>
    {task.error ? <p role="alert" className="text-destructive">{task.error}</p> : null}
  </div>;
}

function Progress({ label, value }: { label: string; value: number }) {
  return (
    <div className="grid gap-2">
      <p role="status" className="font-medium">{label}…</p>
      <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value} className="h-2 overflow-hidden rounded-full bg-muted">
        <div className="h-full origin-left bg-foreground motion-safe:transition-transform motion-safe:duration-200" style={{ transform: `scaleX(${Math.max(4, value) / 100})` }} />
      </div>
    </div>
  );
}

/** The last step: the one action here that can't be undone, with the name typed. */
function Confirm({ customerId, name, status, preview, onBack, onStarted }: { customerId: Id<"customers">; name: string; status: Status; preview: Preview; onBack: () => void; onStarted: () => void }) {
  const erase = useMutation(api.visits.erasure.erase);
  const field = useId();
  const [typed, setTyped] = useState("");
  const [operationKey] = useState(() => crypto.randomUUID());
  const { pending, error, run } = useTask("Couldn't start erasing. Try again.");
  const left = status.lines - status.ticked;
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (await run(() => erase({ customerId, confirmName: typed, operationKey }))) onStarted();
  }
  return (
    <form onSubmit={(event) => void submit(event)} className="grid gap-4 text-sm">
      <p className="text-base font-semibold [overflow-wrap:anywhere]">Erase {name} for good?</p>
      <ul className="grid list-disc gap-1 pl-5">
        <li>Their own records go.</li>
        <li>{status.ticked ? `Of the list, the ${records(status.ticked)} you ticked ${status.ticked === 1 ? "changes" : "change"} too.` : "Nothing is ticked, so no other record changes."}</li>
        {left ? <li>{records(left)} you left {left === 1 ? "isn’t" : "aren’t"} changed. You can still see {left === 1 ? "it" : "them"} here afterwards.</li> : null}
      </ul>
      <FinishFirst preview={preview} />
      <p className="font-semibold text-destructive">This can’t be undone.</p>
      <label htmlFor={field} className="grid gap-1 font-medium [overflow-wrap:anywhere]">
        Type {name} to confirm
        <Input id={field} value={typed} autoComplete="off" onChange={(event) => setTyped(event.target.value)} />
      </label>
      {error ? <p role="alert" className="text-destructive">{error}</p> : null}
      <Actions>
        <Button type="button" variant="ghost" disabled={pending} onClick={onBack}>Back to the list</Button>
        <Button type="submit" variant="destructive" disabled={pending || preview.blockers.length > 0 || !same(typed, name)}>{pending ? "Erasing…" : "Erase customer"}</Button>
      </Actions>
    </form>
  );
}

/** A profile that can't be opened: the owner is told when that is because it is being erased. */
export function ErasingNotice({ customerId, back, children }: { customerId: CustomerId; back: ReactNode; children: ReactNode }) {
  const access = useStaffAccess();
  if (access.capabilities.manageTeam !== true) return children;
  return (
    <InlineErrorBoundary resetKey={customerId} message="" renderFallback={() => children}>
      <Closed customerId={customerId} back={back}>{children}</Closed>
    </InlineErrorBoundary>
  );
}

function Closed({ customerId, back, children }: { customerId: CustomerId; back: ReactNode; children: ReactNode }) {
  const status = useQuery(api.visits.erasure.status, { customerId: customerId as Id<"customers"> });
  const resume = useResume(customerId);
  if (status?.phase !== "erase" || status.state !== "running" && status.state !== "failed") return children;
  return (
    <EmptyState action={<div className="flex flex-wrap justify-center gap-2">
      {back}
      {/* Asking again starts a job that stopped; one that is running is left alone. */}
      <Button type="button" variant="ghost" className="min-h-11" onClick={resume}>{status.state === "failed" ? "Try again" : "Check again"}</Button>
    </div>}>
      {status.state === "failed"
        ? <p role="alert">Erasing this customer stopped at the step “{status.stoppedAt}”. The profile is blank and closed, but not everything is removed yet.</p>
        : <p role="status">Erasing this customer. It goes on by itself; this page shows the erased record when it is done.</p>}
    </EmptyState>
  );
}

function useResume(customerId: CustomerId) {
  const erase = useMutation(api.visits.erasure.erase);
  return () => void erase({ customerId: customerId as Id<"customers">, confirmName: "", operationKey: crypto.randomUUID() }).catch(() => {});
}

/** On an erased profile, for the owner: what elsewhere may still name them, and looking once more. */
export function ErasedRecord({ customerId }: { customerId: CustomerId }) {
  const access = useStaffAccess();
  if (access.capabilities.manageTeam !== true) return null;
  return <InlineErrorBoundary resetKey={customerId} message="" renderFallback={() => null}><Left customerId={customerId} /></InlineErrorBoundary>;
}

function Left({ customerId }: { customerId: CustomerId }) {
  const id = customerId as Id<"customers">;
  const status = useQuery(api.visits.erasure.status, { customerId: id });
  const looking = useLook(customerId);
  if (status?.phase !== "erase") return null;
  const box = "grid gap-3 border-y border-border py-4 text-sm";
  if (status.state === "running") return <section aria-label="Erasing" className={box}><Progress label="Going over their records" value={status.progress} /></section>;
  const failure = looking.error ? <p role="alert" className="text-destructive">{looking.error}</p> : null;
  if (status.state === "failed") return (
    <section aria-label="Erasing" className={box}>
      <p role="alert">Going over their records stopped at the step “{status.stoppedAt}”. Try again.</p>
      {failure}
      <Button type="button" variant="ghost" className="-ml-4 min-h-11 justify-self-start" disabled={looking.pending} onClick={looking.look}>Try again</Button>
    </section>
  );
  // "Nothing else" is said only after a search that was whole.
  const whole = !status.cut && !status.unsearched.length;
  return (
    <section aria-label="Erasing" className={box}>
      <div className="grid gap-1">
        <h2 className="text-base font-semibold">{status.lines ? `Erased. You left these: ${records(status.lines)}` : whole ? "Erased. Nothing else names them." : "Erased. The list is empty, but we couldn’t look everywhere."}</h2>
        {status.lines ? <p className="text-muted-foreground">They may still name this person. Names aren’t shown here any more. Where there is a link, open the record and change it by hand. Chats, leads, consents and registrations can still be ticked.</p> : null}
        {status.lookedAt ? <p className="text-muted-foreground">Last looked {staffDateTime(status.lookedAt)}</p> : null}
      </div>
      <Limits status={status} />
      {status.lines ? <ErasureList customerId={id} after /> : null}
      {status.ticked ? <EraseTicked customerId={id} count={status.ticked} /> : null}
      {failure}
      <Button type="button" variant="ghost" className="-ml-4 min-h-11 justify-self-start" disabled={looking.pending} onClick={looking.look}>Look again</Button>
    </section>
  );
}

/** Two taps: what is ticked afterwards goes for good too. */
function EraseTicked({ customerId, count }: { customerId: Id<"customers">; count: number }) {
  const erase = useMutation(api.visits.erasure.erase);
  const [operationKey] = useState(() => crypto.randomUUID());
  const [asked, setAsked] = useState(false);
  const { pending, error, run } = useTask("Couldn't erase them. Try again.");
  return (
    <div className="grid gap-2">
      {asked ? <p className="font-semibold text-destructive">Erase the {records(count)} you ticked? This can’t be undone.</p> : null}
      {error ? <p role="alert" className="text-destructive">{error}</p> : null}
      <div className="flex flex-wrap gap-2 [&>*]:min-h-11">
        {asked ? <Button type="button" variant="ghost" disabled={pending} onClick={() => setAsked(false)}>Not now</Button> : null}
        <Button type="button" variant="destructive" disabled={pending} onClick={() => asked ? void run(() => erase({ customerId, confirmName: "", operationKey })) : setAsked(true)}>{asked ? "Erase for good" : `Erase the ${records(count)} ticked`}</Button>
      </div>
    </div>
  );
}

/** One line on the customers list for each erasing that stopped, until it is done. */
export function UnfinishedErasures() {
  const access = useStaffAccess();
  if (access.capabilities.manageTeam !== true) return null;
  return <InlineErrorBoundary resetKey="erasures" message="" renderFallback={() => null}><Unfinished /></InlineErrorBoundary>;
}

function Unfinished() {
  const rows = useKeptQuery(api.visits.erasure.unfinished, {});
  return rows?.length ? (
    <ul className="grid gap-1 px-4 pt-3 sm:px-6">
      {rows.map((row) => <li key={row.customerId} role="alert" className="text-sm text-destructive">
        <Link href={customerPath(row.customerId)} className="inline-flex items-center underline underline-offset-4 min-h-11">Erasing a customer didn’t finish. Open it and try again.</Link>
      </li>)}
    </ul>
  ) : null;
}
