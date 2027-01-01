import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useMutation, usePaginatedQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { resortDateLabel } from "convex/shared/time";
import { useState } from "react";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { sourceLabel } from "@/components/admin/labels";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { Button } from "@/components/ui/button";
import type { AppHref } from "@/platform/href";
import Link from "@/platform/link";
import { staffDate } from "@/shared/format/dates";
import { errorText } from "@/shared/format/errors";

type Line = FunctionReturnType<typeof api.visits.erasure.lines>["page"][number];

/** Each kind: its heading, what one is called, and what a tick does to it. */
const KIND: Record<Line["kind"], { heading: string; one: string; tick: string }> = {
  chat: { heading: "Chats", one: "Chat", tick: "The whole chat is emptied." },
  lead: { heading: "Leads", one: "Lead", tick: "The lead is removed." },
  consent: { heading: "Consents", one: "Consent", tick: "The consent is removed." },
  stay: { heading: "Stays", one: "Stay", tick: "The stay remains, without their name, number and email." },
  visit: { heading: "Appointments", one: "Appointment", tick: "The appointment remains, without their name, number and email." },
  bill: { heading: "Bills", one: "Bill", tick: "The bill remains, without their name, number and email." },
  registration: { heading: "Guest registrations", one: "Guest registration", tick: "The registration is removed." },
  waiting: { heading: "Spa waiting list", one: "Spa waiting list", tick: "They come off the list." },
  customer: { heading: "Other customers", one: "Customer", tick: "Only the words about this person go. The other customer stays." },
  note: { heading: "Notes and other records", one: "Note", tick: "Only the words about this person go." },
};
const REASON: Record<Line["reason"], string> = {
  numberNow: "Their number or email now",
  numberBefore: "A number or email they used before",
  counted: "Names someone else, but was counted for this customer",
  invite: "Has their invitation code",
  anotherName: "Linked to them, but gives another name",
  sameName: "Same name only",
};

const dateOf = (date: Line["date"]) => typeof date === "string" ? resortDateLabel(date) : date === null ? null : staffDate(date);

/** What the look found, by kind. A tick is saved at once; nothing changes until the owner erases. */
export function ErasureList({ customerId, after = false, locked = false }: {
  customerId: Id<"customers">;
  /** After the erasing: no names, and only what goes as a whole can still be ticked. */
  after?: boolean;
  locked?: boolean;
}) {
  const { results, status, loadMore } = usePaginatedQuery(api.visits.erasure.lines, { customerId }, { initialNumItems: after ? 10 : 50 });
  const tick = useMutation(api.visits.erasure.tick);
  const dismiss = useMutation(api.visits.erasure.dismiss);
  const [error, setError] = useState("");
  /** What was just ticked, until it is saved. */
  const [saving, setSaving] = useState<Record<string, boolean>>({});
  async function run(line: Line, task: () => Promise<unknown>) {
    setError("");
    try { await task(); } catch (failure) { setError(errorText(failure, "Couldn't save that. Try again.")); }
    setSaving((current) => Object.fromEntries(Object.entries(current).filter(([id]) => id !== line.id)));
  }
  function choose(line: Line, ticked: boolean) {
    setSaving((current) => ({ ...current, [line.id]: ticked }));
    void run(line, () => tick({ customerId, lines: [line.id], ticked }));
  }
  if (status === "LoadingFirstPage") return <SkeletonRows label="Loading" />;
  const kinds = [...new Set(results.map((line) => line.kind))];
  return (
    <div className="grid gap-5">
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      {kinds.map((kind) => (
        <section key={kind} aria-label={KIND[kind].heading} className="grid gap-1">
          <h3 className="text-base font-semibold">{KIND[kind].heading}</h3>
          {!after || results.some((line) => line.kind === kind && line.canTick) ? <p className="text-muted-foreground">If ticked: {KIND[kind].tick}</p> : null}
          <ul className="divide-y divide-border">
            {results.filter((line) => line.kind === kind).map((line) => (
              <Row key={line.id} line={line} ticked={saving[line.id] ?? line.ticked} after={after} locked={locked}
                onTick={(ticked) => choose(line, ticked)}
                onDismiss={() => void run(line, () => dismiss({ customerId, line: line.id }))} />
            ))}
          </ul>
        </section>
      ))}
      {status === "CanLoadMore" || status === "LoadingMore"
        ? <Button type="button" variant="ghost" className="-ml-4 min-h-11 justify-self-start" disabled={status === "LoadingMore"} onClick={() => loadMore(50)}>{status === "LoadingMore" ? "Loading…" : "Show more"}</Button>
        : null}
    </div>
  );
}

function Row({ line, ticked, after, locked, onTick, onDismiss }: { line: Line; ticked: boolean; after: boolean; locked: boolean; onTick: (ticked: boolean) => void; onDismiss: () => void }) {
  const date = dateOf(line.date);
  const what = line.what === null ? null : line.kind === "chat" ? sourceLabel(line.what) : line.what;
  const title = line.name ?? what ?? KIND[line.kind].one;
  const said = [title, date].filter(Boolean).join(", ");
  const text = (
    <span className="grid min-w-0 gap-0.5 [overflow-wrap:anywhere]">
      <span><span className="font-medium">{title}</span>{date ? <span className="text-muted-foreground"> · {date}</span> : null}</span>
      <span className="text-muted-foreground">{REASON[line.reason]}{line.name && what ? ` · ${what}` : ""}{line.owner ? ` · Linked to ${line.owner}` : ""}</span>
      {line.around ? <span className="text-muted-foreground">“{line.around}”</span> : null}
      {line.changed || line.late || line.gone ? (
        <span className="flex flex-wrap gap-1 pt-0.5">
          {line.late ? <StatusBadge tone="info" label="New" /> : null}
          {line.gone ? <StatusBadge tone="muted" label="Deleted since" /> : line.changed ? <StatusBadge tone="warning" label="Changed since" /> : null}
        </span>
      ) : null}
    </span>
  );
  return (
    <li className="flex items-start gap-2 py-1">
      {line.canTick
        ? <label className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-start gap-3 py-2"><input type="checkbox" className="mt-0.5 size-5 shrink-0 accent-foreground" checked={ticked} disabled={locked} onChange={(event) => onTick(event.target.checked)} />{text}</label>
        : <div className="flex min-h-11 min-w-0 flex-1 items-start py-2">{text}</div>}
      {!line.canTick && !line.href && !line.gone ? <span className="self-center py-2 text-right text-muted-foreground">Can’t be opened</span> : null}
      {line.href && !line.gone
        ? <Link href={line.href as AppHref} target="_blank" rel="noopener" preload={false} aria-label={`Open ${said} (opens in a new tab)`} className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center px-1 underline underline-offset-4">Open</Link>
        : null}
      {after && (line.changed || line.gone) ? <Button type="button" variant="ghost" size="sm" className="min-h-11 shrink-0" aria-label={`Take ${said} off the list`} onClick={onDismiss}>Take off</Button> : null}
    </li>
  );
}
