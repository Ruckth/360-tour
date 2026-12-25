import { LayoutGrid } from "lucide-react";
import { useConvex } from "convex/react";
import type { Id } from "convex/_generated/dataModel";
import { Suspense, useCallback, useContext, useEffect, useState, type ComponentProps, type ReactNode } from "react";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { ProfileTabsOnly } from "@/components/admin/customers/use-profile-data";
import { useStaffAccess } from "@/components/admin/staff-access";
import { Button, ButtonLink } from "@/components/ui/button";
import Link from "@/platform/link";
import type { CustomerPermission } from "convex/shared/customerPermissions";
import { OpenVisitContext } from "../list/open-visit";
import { askAhead } from "../load/ask-ahead";
import { askMoney, askProfile } from "../load/ask-tabs";
import { useAskEarly } from "../load/use-ask-early";
import { whenIdle } from "../load/when-idle";
import { useMyPermissions } from "../use-my-permissions";
import { VISIT_PARTS } from "./parts";
import { BookingMovedContext } from "./booking-moved";
import { usePageData } from "./use-page-data";
import VisitHeader, { type Panel } from "./VisitHeader";
import VisitTab from "./VisitTab";
import WhileOpen from "./WhileOpen";
import { loadTabCode } from "./visit-code";
import { customerVisitPath, linkedTab, visitTabsFor } from "./visit-links";
import type { VisitSearch, VisitTab as Tab } from "./visit-url";

const PROFILE_TABS = ["activity", "details"] as const;

type Props = VisitSearch & {
  /** Null on `/admin/customers/visit/$key`, for a visit without a linked customer. */
  customerId: string | null;
  /** What this address showed before the visit page: for people it isn't open to, and the Profile tab. */
  children: ReactNode;
};

/**
 * Scrolls to the note's box once the step has drawn it, which takes a few frames while it loads. On a phone
 * it goes to the middle of the screen, clear of the bars at the foot.
 */
function showWhenDrawn(selector: string, frames = 180) {
  requestAnimationFrame(() => {
    const box = document.querySelector(selector);
    if (box) box.scrollIntoView({ block: window.matchMedia("(max-width: 767px)").matches ? "center" : "nearest" });
    else if (frames > 0) showWhenDrawn(selector, frames - 1);
  });
}

/**
 * The customer visit page, only drawn while CUSTOMER_VISIT_ENABLED is on. This is its shell: who gets it,
 * and the four tabs. The Visit tab is VisitTab.tsx.
 */
export default function VisitPage({ customerId, tab: asked, visit, doc, children }: Props) {
  const permissions = useMyPermissions();
  const opens = permissions.length > 0;
  const [hash] = useState(() => typeof window === "undefined" ? "" : window.location.hash);
  if (!opens) return children;
  const id = customerId as Id<"customers"> | null;
  return (
    <WhileOpen customerId={id} visit={visit} everyone={permissions.includes("openAll")}>
      <Pages id={id} asked={asked} visit={visit} doc={doc} hash={hash} permissions={permissions}>{children}</Pages>
    </WhileOpen>
  );
}

/** One of the page's tabs, which asks for what is in it as it is pressed. Files only once it is open: that goes on record. */
function TabLink({ id, tab, visit, activityKey, permissions, ...props }: Omit<ComponentProps<typeof Link>, "href"> & {
  id: Id<"customers">; tab: Tab; visit?: string; activityKey?: string; permissions: readonly CustomerPermission[];
}) {
  const client = useConvex(), access = useStaffAccess();
  const early = useAskEarly(() => {
    if (props["aria-current"]) return;
    if (tab === "visit") askAhead(client, permissions, { customerId: id, visit, activityKey });
    else if (tab === "money") askMoney(client, id, access);
    else if (tab === "profile") askProfile(client, id, permissions, access);
  });
  return <Link {...props} href={customerVisitPath(id, { tab, visit })} {...early} />;
}

/** The header, which is the same above every tab, the tabs, and the tab that is open. */
function Pages({ id, asked, visit, doc, hash, permissions, children }: Pick<VisitSearch, "visit" | "doc"> & {
  id: Id<"customers"> | null; asked: VisitSearch["tab"]; hash: string; permissions: readonly CustomerPermission[]; children: ReactNode;
}) {
  const tabs = visitTabsFor(permissions);
  // An address of a tab this person doesn't have opens the visit.
  const tab = tabs.find((item) => item.id === linkedTab(asked, doc, hash))?.id ?? "visit";
  // The other tabs' code, so a tap waits only for what is in them.
  const others = id ? tabs.map((item) => item.id).join() : "";
  useEffect(() => whenIdle(() => loadTabCode(others.split(","))), [others]);
  const page = usePageData(id, visit);
  const shown = page.data?.visit ?? null;
  const tellList = useContext(OpenVisitContext);
  useEffect(() => tellList(shown?.key), [shown?.key, tellList]);
  const away = !!id && !visit && !!shown && page.data!.visits.every((item) => !item.today);
  const person = shown ? `${shown.key}:${shown.customerId ?? ""}` : page.data?.customer?.id ?? "";
  const [dock, setDock] = useState<HTMLDivElement | null>(null);
  const [picked, setPicked] = useState<{ visit: string; step: string } | null>(null);
  // What is open over the page belongs to one visit of one person: it never follows to another.
  const [open, setOpen] = useState<{ person: string; panel: Panel } | null>(null);
  const setPanel = useCallback((panel: Panel | null, only?: Panel | null) => setOpen((now) => only && now?.panel !== only ? now : panel && { person, panel }), [person]);
  const note = shown?.steps.find((item) => item.kind === "note" && item.mine && item.state === "open");
  return (
    <BookingMovedContext.Provider value={page.acceptBooking}><div className="grid min-w-0 content-start gap-3">
      {page.data && (shown || page.data.customer) ? (
        <div className="mx-auto w-full min-w-0 max-w-6xl px-4 pt-4 sm:px-6">
          <InlineErrorBoundary message="Couldn’t show who this is." resetKey={person}>
            <VisitHeader key={person} customer={page.data.customer} visit={shown} warnings={page.data.warnings} permissions={permissions} away={away}
              panel={open?.person === person ? open.panel : null} onPanel={setPanel} dock={dock}
              // The note step, when this visit has one still to fill in; else the note opens over the page.
              onNoteStep={tab === "visit" && shown && note ? () => {
                setPicked({ visit: shown.key, step: note.id });
                showWhenDrawn(`section[aria-label="${note.label}"] textarea`);
              } : undefined} />
          </InlineErrorBoundary>
        </div>
      ) : null}
      {id ? (
        <div className="mx-auto w-full max-w-6xl px-4 sm:px-6"><div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 border-b border-border">
          <nav aria-label="Customer page" className="flex flex-wrap gap-x-5">
            {tabs.map((item) => (
              <TabLink key={item.id} id={id} tab={item.id} visit={visit} activityKey={shown?.activityKey} permissions={permissions} aria-current={item.id === tab ? "page" : undefined} className="inline-flex min-h-11 min-w-11 items-center justify-center border-b-2 border-transparent text-sm text-muted-foreground hover:text-foreground aria-[current=page]:border-foreground aria-[current=page]:font-semibold aria-[current=page]:text-foreground">
                {item.label}
              </TabLink>
            ))}
          </nav>
          {shown && tab === "visit" && permissions.includes("setup") && (
            <Link href={`/admin/customers/settings?tab=activities&activity=${encodeURIComponent(shown.activityKey)}`} className="inline-flex min-h-11 min-w-11 items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
              <LayoutGrid aria-hidden className="size-4" />Layout
            </Link>
          )}
        </div></div>
      ) : null}
      <Suspense fallback={<SkeletonRows label="Loading customer" rows={5} />}>
        {!id || tab === "visit" ? (
          <InlineErrorBoundary message="Couldn’t open this visit." resetKey={`${id ?? ""}:${visit ?? ""}`} renderFallback={(retry) => (
            // Closed, gone or not this person's to open: the way back is there, as on the Profile tab.
            <div role="alert" className="mx-auto grid w-full max-w-6xl justify-items-start gap-3 px-4 text-sm sm:px-6">
              <p className="text-destructive">Couldn&apos;t open this visit. It may belong to someone else now; you can open customers who have a visit today.</p>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" onClick={retry}>Try again</Button>
                <ButtonLink href="/admin/customers" variant="outline">Back to customers</ButtonLink>
              </div>
            </div>
          )}>
            <VisitTab customerId={id} visit={visit} permissions={permissions} page={page} away={away} picked={picked} onPick={setPicked} onForm={(formKey) => setPanel({ kind: "form", formKey })} onDock={setDock} />
          </InlineErrorBoundary>
        ) : tab === "files" ? <VISIT_PARTS.FilesTab customerId={id} permissions={permissions} />
          : tab === "money" ? <VISIT_PARTS.MoneyTab customerId={id} permissions={permissions} openDoc={doc} />
          : <ProfileTabsOnly.Provider value={PROFILE_TABS}>{children}</ProfileTabsOnly.Provider>}
      </Suspense>
    </div></BookingMovedContext.Provider>
  );
}
