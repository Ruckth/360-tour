import { api } from "convex/_generated/api";
import { cleanCustomerAccess, type CustomerPermission } from "convex/shared/customerPermissions";
import { CUSTOMER_PERMISSION_GROUPS } from "@/components/admin/customer-visit/permission-labels";
import { ChevronLeft, ChevronRight, UserPlus } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { EmptyState, SearchBox, SkeletonRows } from "@/components/admin/admin-bulk";
import type { SelectableBranch } from "@/components/admin/branch/BranchMultiSelect";
import { useConfirm } from "@/components/admin/ConfirmDialog";
import { useStaffAccess } from "@/components/admin/staff-access";
import { Button } from "@/components/ui/button";
import { Toast, useToast } from "@/components/ui/toast";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { errorText, refusalData } from "@/shared/format/errors";
import InvitePanel from "./InvitePanel";
import { changesFor, countOf, firstList, isVisitTeam, nameOf, setupOf, withSwitch, type Person } from "./people";
import PersonPanel from "./PersonPanel";
import PermissionTable from "./PermissionTable";
import SeeAsPanel from "./SeeAsPanel";
import { usePersonLists, type ListChange } from "./use-person-lists";
import WhatChanges from "./WhatChanges";

/** Settings › Permissions: who may do what on the customer pages, one list per person. Only the owner changes it. */
export default function PermissionsTab() {
  if (!useStaffAccess().capabilities.manageTeam) return <EmptyState>Only the owner can see and change who may do what.</EmptyState>;
  return <Permissions />;
}

type Panel = { kind: "person" | "seeAs"; id: Person["grantId"] } | { kind: "invite" };
/** The table needs this much for the words and for each person; below two people it is a list of names. */
const WORDS_PX = 216;
const PERSON_PX = 88;
/** From this many people on there is a search box. */
const MANY = 9;

/** How many people fit across, measured on the space the table really has. */
function usePeopleAcross() {
  const ref = useRef<HTMLDivElement>(null);
  const [across, setAcross] = useState(0);
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    const measure = () => setAcross(Math.floor((box.clientWidth - WORDS_PX) / PERSON_PX));
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(box);
    return () => seen.disconnect();
  }, []);
  return { ref, across };
}

function Permissions() {
  const me = useStaffAccess();
  const confirm = useConfirm();
  const toast = useToast();
  const loaded = useQueryStatus(api.visits.access.people, {});
  const lists = usePersonLists(loaded.data);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [search, setSearch] = useState("");
  const [first, setFirst] = useState(0);
  const { ref, across } = usePeopleAcross();
  const branches: SelectableBranch[] = me.branches.filter((branch) => branch.state !== "archived").map(({ id, name, state }) => ({ id, name, state }));
  const everyone = useMemo(() => lists.people ?? [], [lists.people]);
  // Those with their own list first: they are the ones this screen changes.
  const staff = everyone.filter((person) => person.role !== "owner").sort((a, b) => Number(a.access === null) - Number(b.access === null));
  const owners = everyone.filter((person) => person.role === "owner");
  const text = search.trim().toLowerCase();
  const found = text ? staff.filter((person) => `${nameOf(person)} ${person.email}`.toLowerCase().includes(text)) : staff;
  // "You" keeps its column, so the owner always sees what every switch on looks like.
  const perPage = Math.max(1, across - 1);
  const start = first < found.length ? first : 0;
  const page = found.slice(start, start + perPage);
  const open = panel && panel.kind !== "invite" ? everyone.find((person) => person.grantId === panel.id) : undefined;

  /**
   * Saves a list. Giving or taking Checkout is asked first, and a first list only goes out once the owner
   * has read what it gives and takes (`read`: they just did). The toast offers Undo.
   */
  async function change(person: Person, next: Omit<ListChange, "confirmTill">, done: string, read = false) {
    const name = nameOf(person);
    const had = !isVisitTeam(person), has = !isVisitTeam({ role: person.role, access: next.access });
    if (person.access === null && next.access && !read) {
      const sure = await confirm({
        title: has ? `Give ${name} their own list?` : `Take Checkout from ${name}?`, description: <WhatChanges name={name} {...changesFor(person, me.cashierRules, next.access)} />,
        confirmLabel: has ? "Use this list" : "Take Checkout", cancelLabel: "Keep today’s rules", destructive: !has,
      });
      if (!sure) return;
    } else if (had !== has) {
      const sure = await confirm(has
        ? { title: `Give ${name} Checkout?`, description: `${name} can then take payments and see bills and what customers owe.`, confirmLabel: "Give Checkout", cancelLabel: "Keep without Checkout" }
        : { title: `Take Checkout from ${name}?`, description: `${name} loses Checkout, orders and receipts now, on every device. What is on their list stays.`, confirmLabel: "Take Checkout", cancelLabel: "Keep Checkout", destructive: true });
      if (!sure) return;
    }
    const before = { access: person.access, villas: person.registrationPropertyIds };
    try {
      if (!await lists.save(person, { ...next, ...(has && !had ? { confirmTill: true } : {}) })) return;
      toast.show(done, { label: "Undo", run: async () => {
        try {
          await lists.save(person, { ...before, confirmTill: true });
        } catch (error) {
          throw new Error(failure(error), { cause: error });
        }
      } });
    } catch (error) {
      toast.fail(failure(error));
    }
  }
  const failure = (error: unknown) => refusalData(error)?.code === "STALE" ? "Someone changed this person a moment ago. Look at the switches again." : errorText(error, "Couldn’t save. Try again.");

  const flip = (person: Person, key: CustomerPermission, on: boolean) => {
    if (person.access === null) return setPanel({ kind: "person", id: person.grantId });
    // Guest registration opens nothing until villas are chosen, so their list opens with it.
    if (key === "ids" && on && !person.registrationPropertyIds.length) setPanel({ kind: "person", id: person.grantId });
    const label = CUSTOMER_PERMISSION_GROUPS.flatMap((group) => group.permissions).find((entry) => entry.key === key)!.label;
    void change(person, { access: cleanCustomerAccess(withSwitch(person.access, key, on)) }, `${nameOf(person)}: “${label}” is ${on ? "on" : "off"}.`);
  };
  const begin = (person: Person) => void change(person, { access: firstList(person, me.cashierRules) }, `${nameOf(person)} has their own list.`, true);
  async function reset(person: Person) {
    const name = nameOf(person);
    if (!isVisitTeam(person) && !await confirm({ title: `Put ${name} back on today’s rules?`, description: `${name} loses the customer pages, and what their role in Team opens comes back.`, confirmLabel: "Back to today’s rules", cancelLabel: "Keep their list" })) return;
    await change(person, { access: null }, `${name} is back on today’s rules.`);
  }

  if (loaded.status === "error") return <EmptyState action={<Button variant="outline" onClick={() => window.location.reload()}>Try again</Button>}>Couldn’t load who may do what.</EmptyState>;
  const copyFrom = staff.filter((person) => person.access !== null && person.grantId !== open?.grantId);
  const others = owners.filter((person) => person.email !== me.email);
  return (
    <div className="grid min-w-0 gap-4">
      <div className="flex flex-wrap items-start gap-3">
        <p className="min-w-0 flex-1 basis-64 text-sm leading-6 text-muted-foreground">Each person has their own list. Open a name to copy from someone else or to see the page as they do.</p>
        <Button size="sm" disabled={loaded.status === "pending"} onClick={() => setPanel({ kind: "invite" })}><UserPlus aria-hidden className="size-4" /> Invite</Button>
      </div>
      {staff.length >= MANY ? <SearchBox value={search} onChange={(value) => { setSearch(value); setFirst(0); }} label="Search people" /> : null}
      <div ref={ref} className="min-w-0">
        {loaded.status === "pending" ? <SkeletonRows label="Loading people" rows={6} />
          : staff.length === 0 ? <EmptyState>Nobody else has access yet. Invite a doctor, nurse or therapist here, and people who take payments in Settings › Team.</EmptyState>
          : found.length === 0 ? <EmptyState action={<Button variant="outline" onClick={() => setSearch("")}>Show everyone</Button>}>Nobody matches “{search.trim()}”.</EmptyState>
          : across >= 3 ? <>
            <PermissionTable people={page} onOpen={(person) => setPanel({ kind: "person", id: person.grantId })} onSwitch={flip} />
            {found.length > perPage ? (
              <nav aria-label="People across" className="flex items-center justify-end gap-2 pt-3">
                <span className="mr-auto text-xs text-muted-foreground" role="status">{`People ${start + 1}–${Math.min(start + perPage, found.length)} of ${found.length}`}</span>
                <Button variant="outline" size="sm" disabled={start === 0} onClick={() => setFirst(Math.max(0, start - perPage))}><ChevronLeft aria-hidden className="size-4" /> Previous</Button>
                <Button variant="outline" size="sm" disabled={start + perPage >= found.length} onClick={() => setFirst(start + perPage)}>Next <ChevronRight aria-hidden className="size-4" /></Button>
              </nav>
            ) : null}
          </> : (
            <ul aria-label="People" className="min-w-0 divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
              <li className="flex min-h-14 items-center gap-3 px-4 py-2 text-sm"><span className="min-w-0 flex-1 font-semibold">You</span><span className="text-xs text-muted-foreground">Everything</span></li>
              {found.map((person) => (
                <li key={person.grantId}>
                  <button type="button" className="flex min-h-14 w-full min-w-0 items-center gap-3 px-4 py-2 text-left text-sm hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring" onClick={() => setPanel({ kind: "person", id: person.grantId })}>
                    <span className="min-w-0 flex-1"><span className="block font-semibold [overflow-wrap:anywhere]">{nameOf(person)}</span><span className="block text-xs text-muted-foreground">{setupOf(person)}</span></span>
                    {person.access === null ? null : <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{countOf(person)}</span>}
                    <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                  </button>
                </li>
              ))}
            </ul>
          )}
      </div>
      {others.length ? <p className="text-xs text-muted-foreground">Owners always have every switch: {others.map(nameOf).join(", ")}.</p> : null}

      {panel?.kind === "person" && open ? (
        <PersonPanel person={open} branches={open.branchIds.flatMap((id) => branches.find((branch) => branch.id === id)?.name ?? []).join(", ")} copyFrom={copyFrom} first={changesFor(open, me.cashierRules, firstList(open, me.cashierRules))}
          onClose={() => setPanel(null)} onSwitch={(key, on) => flip(open, key, on)} onStart={() => begin(open)} onReset={() => void reset(open)} onSeeAs={() => setPanel({ kind: "seeAs", id: open.grantId })}
          onCopy={(from, permissions) => void change(open, { access: cleanCustomerAccess(permissions) }, `${nameOf(open)} now has the same list as ${nameOf(from)}.`)}
          onVillas={(villas) => void change(open, { access: open.access, villas }, `${nameOf(open)}: villas saved.`)}>
          <Toast {...toast} className="bottom-20" />
        </PersonPanel>
      ) : panel?.kind === "seeAs" && open ? <SeeAsPanel person={open} onClose={() => setPanel({ kind: "person", id: open.grantId })} />
        : panel?.kind === "invite" ? (
          <InvitePanel people={everyone} branches={branches} onClose={() => setPanel(null)}
            onInvited={(email) => { setPanel(null); toast.show(`Invited ${email}. Their list counts from the moment they accept.`, { label: "Copy sign-in link", run: () => navigator.clipboard.writeText(`${window.location.origin}/admin`) }); }} />
        ) : null}
      {panel?.kind === "person" && open ? null : <Toast {...toast} />}
    </div>
  );
}
