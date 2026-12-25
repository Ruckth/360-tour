import type { CustomerPermission } from "convex/shared/customerPermissions";
import { Settings, SlidersHorizontal, UserRoundPlus } from "lucide-react";
import { memo, useCallback, useDeferredValue, useLayoutEffect, useMemo, useRef, useState } from "react";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { Button, ButtonLink } from "@/components/ui/button";
import { SelectField } from "@/components/ui/select-field";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { Toast, useToast } from "@/components/ui/toast";
import Link from "@/platform/link";
import { useRouter } from "@/platform/navigation";
import { customerVisitPath } from "../../page/visit-links";
import LinkCustomer from "../LinkCustomer";
import { useNextVisit } from "../use-next-visit";
import NewCustomerForm from "./NewCustomerForm";
import StopSharingDialog from "./StopSharingDialog";
import RowLink from "./RowLink";
import { grouped, NO_FILTER, type Filter } from "./rows";
import { useReady } from "./use-ready";
import { useTodayRows } from "./use-today";
import VisitRow from "./VisitRow";

const SCROLL_KEY = "customers.today.scroll";
const readScroll = () => {
  try { return Number(sessionStorage.getItem(SCROLL_KEY)) || 0; } catch { return 0; }
};
const keepScroll = (top: number) => {
  try { sessionStorage.setItem(SCROLL_KEY, String(Math.round(top))); } catch { /* a browser that keeps nothing */ }
};

/** The rows, drawn again only when what they show changes, not on each letter typed. */
const Groups = memo(function Groups({ groups, current, canBook, onOpen, onLinked }: {
  groups: ReturnType<typeof grouped>; current?: string; canBook: boolean; onOpen: () => void; onLinked: () => void;
}) {
  return groups.map((group) => (
    <section key={group.id} aria-label={group.label} className="overflow-hidden rounded-xl border border-border bg-card">
      <h2 className="border-b border-border px-3 py-2 text-sm font-semibold">{group.label} <span className="font-normal text-muted-foreground">{group.rows.length}</span></h2>
      <ul>
        {group.rows.map((row) => (
          <VisitRow key={row.visit} row={row} current={row.visit === current} onOpen={onOpen}
            link={!row.customerId && !row.unconfirmed && canBook ? (
              <LinkCustomer name={row.name} what={row.what} onLinked={onLinked}
                visit={{ key: row.visit, appointmentRevision: row.kind === "appointment" ? row.revision : null, ...(row.kind === "stay" ? { bookingRevision: row.revision } : {}) }} />
            ) : undefined} />
        ))}
      </ul>
    </section>
  ));
});

/** Today's visits, in the order the day is worked. `current` is the visit open beside the list. */
export default function TodayList({ permissions, current, beside = false }: { permissions: readonly CustomerPermission[]; current?: string; beside?: boolean }) {
  const router = useRouter();
  const { day, showMore } = useTodayRows();
  useReady(day?.rows, current);
  // The open visit is never offered as the next one.
  const { data: next } = useNextVisit(current);
  const [filter, setFilter] = useState<Filter>(NO_FILTER);
  const [filtering, setFiltering] = useState(false);
  const [adding, setAdding] = useState(false);
  const [stopping, setStopping] = useState(false);
  const toast = useToast();
  const top = useRef<HTMLDivElement>(null);
  const restored = useRef(false);
  const everyone = permissions.includes("openAll");
  // The letters show at once; the rows follow when the phone has time.
  const text = useDeferredValue(filter.text);
  const { activity, mine, unpaid, sort } = filter;
  const groups = useMemo(() => grouped(day?.rows ?? [], { text, activity, mine, unpaid, sort }), [day?.rows, text, activity, mine, unpaid, sort]);
  const open = useCallback(() => keepScroll(beside ? top.current?.parentElement?.scrollTop ?? 0 : window.scrollY), [beside]);
  const { show } = toast;
  const linked = useCallback(() => show("Customer linked."), [show]);
  // Back from a customer lands where the person was in the list.
  useLayoutEffect(() => {
    if (!day || restored.current) return;
    restored.current = true;
    const kept = readScroll();
    if (!kept) return;
    if (beside) top.current?.parentElement?.scrollTo({ top: kept });
    else window.scrollTo({ top: kept });
  }, [day, beside]);
  if (!day) return <SkeletonRows label="Loading today" rows={6} />;
  const activities = [...new Set(day.rows.map((row) => row.activityKey))].sort();
  const changed = filter.activity || filter.unpaid || filter.sort !== "time";
  const set = (patch: Partial<Filter>) => setFilter((now) => ({ ...now, ...patch }));
  return (
    <div ref={top} className="grid content-start gap-3">
      <div className="flex items-center gap-2">
        <Input type="search" value={filter.text} onChange={(event) => set({ text: event.target.value })} aria-label="Search today" placeholder="Search today" className="h-11 min-w-0 flex-1" />
        {permissions.includes("book") ? (
          <Button className="h-11 max-sm:w-11 max-sm:px-0" title="New customer" onClick={() => setAdding(true)}>
            <UserRoundPlus aria-hidden className="size-5" /><span className={beside ? "sr-only" : "max-sm:sr-only"}>New customer</span>
          </Button>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <SegmentedTabs variant="pill" label="Whose visits" value={filter.mine ? "mine" : "all"} onValueChange={(value) => set({ mine: value === "mine" })}
          tabs={[{ value: "all", label: "Everyone" }, { value: "mine", label: "My turn" }]} />
        <Button variant="outline" size="sm" className="pointer-coarse:min-h-11" aria-expanded={filtering} onClick={() => setFiltering((now) => !now)}>
          <SlidersHorizontal aria-hidden className="size-4" />Filter and sort{changed ? " (on)" : ""}
        </Button>
        <p role="status" className="ml-auto text-sm text-muted-foreground">{day.more ? `${day.rows.length}+ visits` : day.rows.length === 1 ? "1 visit" : `${day.rows.length} visits`}</p>
      </div>
      {filtering ? (
        <div className="flex flex-wrap items-end gap-3 rounded-xl border border-border bg-card p-3">
          <div className="grid min-w-44 gap-1 text-sm">Kind of visit
            <SelectField aria-label="Kind of visit" className="min-h-11" value={filter.activity} onValueChange={(activity) => set({ activity })}
              options={[{ value: "", label: "All kinds" }, ...activities.map((key) => ({ value: key, label: day.rows.find((row) => row.activityKey === key)!.activityName }))]} />
          </div>
          <div className="grid min-w-32 gap-1 text-sm">Sort by
            <SelectField aria-label="Sort by" className="min-h-11" value={filter.sort} onValueChange={(sort) => set({ sort: sort as Filter["sort"] })}
              options={[{ value: "time", label: "Time" }, { value: "name", label: "Name" }]} />
          </div>
          {permissions.includes("money") ? <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={filter.unpaid} onChange={(event) => set({ unpaid: event.target.checked })} />To pay only</label> : null}
          {changed ? <Button variant="ghost" className="min-h-11" onClick={() => set({ activity: "", unpaid: false, sort: "time" })}>Clear</Button> : null}
        </div>
      ) : null}
      {next ? (
        <RowLink row={next} onClick={open} className="flex min-h-11 items-center gap-2 rounded-xl border border-primary px-3 text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring">
          <span className="min-w-0 [overflow-wrap:anywhere]">Next for you: <strong>{next.name}</strong>{next.step ? `, ${next.step.label}` : ""}</span>
        </RowLink>
      ) : null}
      <Groups groups={groups} current={current} canBook={permissions.includes("book")} onOpen={open} onLinked={linked} />
      {groups.length ? null : day.rows.length ? (
        <div className="grid justify-items-center gap-2 rounded-xl border border-border bg-card p-6 text-sm">
          <p>No visit today matches.</p>
          <Button variant="outline" className="min-h-11" onClick={() => setFilter(NO_FILTER)}>Show all of today</Button>
        </div>
      ) : <p className="rounded-xl border border-border bg-card p-6 text-center text-sm">No visits today.</p>}
      {day.more ? (
        <div className="grid justify-items-center gap-1 text-sm">
          <p>Search and filters cover the {day.rows.length} visits shown.</p>
          {showMore ? <Button variant="outline" className="min-h-11" onClick={showMore}>Show more visits</Button> : null}
        </div>
      ) : null}
      {everyone && text.trim() ? <Link href="/admin/customers?scope=all" className="inline-flex min-h-11 items-center text-sm underline underline-offset-4">Search all customers instead</Link> : null}
      {permissions.includes("healthAdd") ? <Button variant="ghost" className="min-h-11 justify-self-start" onClick={() => setStopping(true)}>Withdraw consent or stop a link</Button> : null}
      {/* Beside a customer there is no other way to the settings without opening the menu; the list's own page has it above. */}
      {beside && permissions.includes("setup") ? <ButtonLink href="/admin/customers/settings" variant="ghost" className="min-h-11 justify-self-start"><Settings aria-hidden className="size-4" />Settings</ButtonLink> : null}
      {stopping ? <StopSharingDialog onClose={() => setStopping(false)} /> : null}
      {adding ? (
        <Dialog open onOpenChange={(isOpen) => { if (!isOpen) setAdding(false); }}>
          <DialogContent aria-describedby={undefined}>
            <DialogTitle>New customer</DialogTitle>
            <NewCustomerForm everyone={everyone} onDone={(customerId, made) => {
              setAdding(false);
              // Without `openAll` someone with no visit today can't be opened.
              if (everyone) router.push(customerVisitPath(customerId));
              else toast.show(made ? "Customer added." : "Customer found.");
            }} />
          </DialogContent>
        </Dialog>
      ) : null}
      <Toast current={toast.current} busy={toast.busy} error={toast.error} run={toast.run} dismiss={toast.dismiss} />
    </div>
  );
}
