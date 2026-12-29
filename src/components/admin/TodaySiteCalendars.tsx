import { useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "convex/_generated/api";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { addDaysIso, nightsBetweenIso } from "@/lib/booking/dates";
import type { AppHref } from "@/platform/href";
import Link from "@/platform/link";
import { cn } from "@/lib/utils";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { staffDateTime } from "@/shared/format/dates";
import { stayRange } from "./admin-bookings-shared";
import { useConfirm } from "./ConfirmDialog";
import { sourceLabel } from "./labels";
import { SiteStayName, useWork } from "./SiteStayDetails";

type Today = FunctionReturnType<typeof api.bookings.calendar.siteStays.today>;
type Clash = Today["clashes"][number];
type Side = { key: string; name: string; start: string; end: string; href?: AppHref };

const LINK = "inline-flex min-h-11 items-center text-sm font-semibold underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
/** Lines about other sites' bookings shown before "Show more". */
const SHOWN = 3;

function sidesOf(clash: Clash): Side[] {
  return [
    { key: clash.id, name: [sourceLabel(clash.site), clash.guestName].filter(Boolean).join(" · "), start: clash.start, end: clash.end },
    ...clash.others.map((other, index): Side => ({
      key: `${index}`, start: other.start, end: other.end,
      name: other.kind === "site" ? [sourceLabel(other.site), other.name].filter(Boolean).join(" · ") : other.kind === "block" ? `Blocked · ${other.name}` : other.name,
      ...(other.kind === "booking" ? { href: `/admin/hotel?booking=${encodeURIComponent(other.bookingId)}` as AppHref } : {}),
    })),
  ];
}

/** Each stay as a bar over the same days, so the nights they share stand out. A week before the overlap and two after it at most. */
function Bars({ sides }: { sides: Side[] }) {
  const starts = sides.map((side) => side.start).sort(), ends = sides.map((side) => side.end).sort();
  const shared = starts[1];
  const earliest = addDaysIso(shared, -7), latest = addDaysIso(shared, 14);
  const from = starts[0] > earliest ? starts[0] : earliest, to = ends[ends.length - 1] < latest ? ends[ends.length - 1] : latest;
  const days = Math.max(1, nightsBetweenIso(from, to));
  const at = (day: string) => Math.min(100, Math.max(0, (nightsBetweenIso(from, day) / days) * 100));
  return (
    <div aria-hidden="true" className="relative grid gap-1">
      {sides.map((side, index) => (
        <div key={side.key} className="h-2.5 rounded-full bg-muted">
          <div className={cn("h-full rounded-full", index === 0 ? "bg-destructive" : "bg-foreground/70")} style={{ marginInlineStart: `${at(side.start)}%`, width: `${Math.max(3, at(side.end) - at(side.start))}%` }} />
        </div>
      ))}
    </div>
  );
}

function ClashRow({ clash }: { clash: Clash }) {
  const allow = useMutation(api.bookings.calendar.siteStays.allowOverlap);
  const confirm = useConfirm();
  const { busy, error, run } = useWork("Could not save.");
  const sides = sidesOf(clash);
  const what = clash.others.every((other) => other.kind === "block") ? `sold on ${sourceLabel(clash.site)}, but blocked here`
    : clash.others.some((other) => other.kind !== "block" && other.start === clash.start && other.end === clash.end) ? "same dates twice. One guest or two?" : "two stays on the same nights";
  return (
    <li className="grid gap-2 rounded-xl border border-destructive/50 bg-destructive/5 p-3 sm:p-4">
      <p className="font-semibold text-destructive">{clash.villa}: {what}</p>
      <Bars sides={sides} />
      <ul className="grid gap-0.5 text-sm">
        {sides.map((side) => (
          <li key={side.key} className="flex flex-wrap items-center gap-x-2">
            {side.href ? <Link href={side.href} className={cn(LINK, "[overflow-wrap:anywhere]")}>{side.name}</Link> : <span className="font-medium [overflow-wrap:anywhere]">{side.name}</span>}
            <span className="tabular-nums text-muted-foreground">{stayRange(side)}</span>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {clash.link ? <a href={clash.link} target="_blank" rel="noreferrer" className={LINK}>Open on {sourceLabel(clash.site)}</a> : null}
        <Button variant="outline" size="sm" disabled={busy} onClick={async () => {
          if (await confirm({ title: "Same guest, or no problem?", description: "This warning goes away until the dates change. The nights stay closed.", confirmLabel: "Hide warning" })) await run(() => allow({ stayId: clash.id }));
        }}>Not a problem</Button>
      </div>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    </li>
  );
}

function LeftRow({ site, villa, stays }: { site: string; villa: string; stays: Today["left"] }) {
  const open = useMutation(api.bookings.calendar.siteStays.openLeft);
  const confirm = useConfirm();
  const { busy, error, run } = useWork("Could not open the nights.");
  const name = sourceLabel(site);
  return (
    <li className="grid gap-2 rounded-xl border border-amber-500/50 bg-amber-50/70 p-3 text-sm sm:p-4 dark:bg-amber-400/5">
      <p><span className="font-semibold">{villa}: {name} suddenly lists nothing for {stays.slice(0, 3).map(stayRange).join(", ")}{stays.length > 3 ? ` and ${stays.length - 3} more` : ""}.</span> Still closed here, in case it is a mistake. They open by themselves after about 6 hours if {name} still says so.</p>
      <Button variant="outline" size="sm" className="justify-self-start" disabled={busy} onClick={async () => {
        if (await confirm({ title: "Open these nights?", description: `Check on ${name} first that nobody booked them.`, confirmLabel: "Open the nights" })) await run(() => open({ stayIds: stays.map((stay) => stay.id) }));
      }}>Open the nights</Button>
      {error ? <p role="alert" className="text-destructive">{error}</p> : null}
    </li>
  );
}

function NewsRow({ item, onDone, busy }: { item: Today["news"][number]; onDone: () => void; busy: boolean }) {
  const [naming, setNaming] = useState(false);
  const what = item.what === "moved" ? `moved to ${stayRange(item)}` : `${item.what} ${stayRange(item)}`;
  return (
    <li className="grid gap-1 py-1">
      <div className="flex flex-wrap items-center gap-x-4">
        <p className="min-w-0 basis-full [overflow-wrap:anywhere] sm:flex-1 sm:basis-40">
          <span className="font-semibold">{sourceLabel(item.site)}:</span> {what}, {item.villa}
          {item.was ? <span className="text-muted-foreground"> (was {stayRange(item.was)})</span> : null}
          {item.guestName ? <span className="text-muted-foreground"> · {item.guestName}</span> : null}
        </p>
        <div className="flex items-center gap-x-4">
          {item.link ? <a href={item.link} target="_blank" rel="noreferrer" aria-label={`Open ${stayRange(item)} on ${sourceLabel(item.site)}`} className={LINK}>Open</a> : null}
          {item.what !== "cancelled" && !naming ? <button type="button" className={LINK} onClick={() => setNaming(true)}>{item.guestName ? "Change name" : "Add name"}</button> : null}
          <button type="button" className={LINK} disabled={busy} aria-label={`Done with ${sourceLabel(item.site)} ${stayRange(item)}`} onClick={onDone}>Done</button>
        </div>
      </div>
      {naming ? <SiteStayName stayId={item.id} name={item.guestName} onDone={() => setNaming(false)} /> : null}
    </li>
  );
}

function News({ news }: { news: Today["news"] }) {
  const seen = useMutation(api.bookings.calendar.siteStays.seen);
  const { busy, error, run } = useWork("Could not save.");
  const [all, setAll] = useState(false);
  const shown = all ? news : news.slice(0, SHOWN);
  return (
    <div className="rounded-xl border border-border bg-card px-3 py-2 text-sm sm:px-4">
      <ul className="divide-y divide-border">
        {shown.map((item) => <NewsRow key={item.id} item={item} busy={busy} onDone={() => void run(() => seen({ stayIds: [item.id] }))} />)}
      </ul>
      {news.length > SHOWN ? (
        <div className="flex flex-wrap gap-x-4 border-t border-border">
          {!all ? <button type="button" className={LINK} onClick={() => setAll(true)}>Show {news.length - SHOWN} more</button> : null}
          <button type="button" className={LINK} disabled={busy} onClick={() => void run(() => seen({ stayIds: news.map((item) => item.id) }))}>Done with all</button>
        </div>
      ) : null}
      {error ? <p role="alert" className="text-destructive">{error}</p> : null}
    </div>
  );
}

const List = ({ children }: { children: ReactNode }) => <ul className="grid gap-3">{children}</ul>;

/** Today's lines about the other booking sites: guests on the same nights first, then what was booked or changed there. */
export function TodaySiteCalendars() {
  const { data } = useQueryStatus(api.bookings.calendar.siteStays.today, {});
  if (!data || !(data.clashes.length + data.left.length + data.silent.length + data.news.length)) return null;
  const left = new Map<string, Today["left"]>();
  for (const stay of data.left) left.set(stay.sourceId, [...left.get(stay.sourceId) ?? [], stay]);
  return (
    <section aria-label="Other booking sites" className="grid gap-3">
      {data.clashes.length ? <List>{data.clashes.map((clash) => <ClashRow key={clash.id} clash={clash} />)}</List> : null}
      {left.size || data.silent.length ? (
        <List>
          {[...left].map(([sourceId, stays]) => <LeftRow key={sourceId} site={stays[0].site} villa={stays[0].villa} stays={stays} />)}
          {data.silent.map((source) => (
            <li key={source.id} className="flex flex-wrap items-center gap-x-4 rounded-xl border border-amber-500/50 bg-amber-50/70 px-3 py-1 text-sm sm:px-4 dark:bg-amber-400/5">
              <p className="min-w-40 flex-1"><span className="font-semibold">{source.villa}: we can’t read {sourceLabel(source.site)}.</span> New bookings there don’t close here{source.since ? ` since ${staffDateTime(source.since)}` : ""}.</p>
              <Link href="/admin/hotel?panel=ota-calendars" className={LINK}>Fix the link</Link>
            </li>
          ))}
        </List>
      ) : null}
      {data.news.length ? <News news={data.news} /> : null}
    </section>
  );
}
