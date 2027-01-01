import { ArrowLeft, Phone, RotateCcw } from "lucide-react";
import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useStaffAccess } from "@/components/admin/staff-access";
import type { CustomerDetail, CustomerId } from "@/components/checkout/types";
import { useCheckoutActions } from "@/components/checkout/checkout-actions";
import { EditCustomer, MergeCustomer, MergeProgress, useCustomerWrite } from "@/components/checkout/CustomerDetails";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { MoreMenu } from "@/components/ui/more-menu";
import { StickyActionBar } from "@/components/ui/sticky-action-bar";
import { Toast, useToast } from "@/components/ui/toast";
import Link from "@/platform/link";
import { cn } from "@/lib/utils";
import { Failure } from "./customer-parts";
import { customerPath, type ProfileTab } from "./customer-ui";
import { OpenBills, OpenCheckout } from "./ProfileBills";
import { ErasedRecord, EraseCustomer } from "./EraseCustomer";
import { CreditAdjustForm, type LeaveCredit } from "./CreditAdjust";
import { ProfileAlerts } from "./ProfileAlerts";
import { ProfileHeader } from "./ProfileHeader";
import { ProfileStats } from "./ProfileStats";
import { ProfileTabs } from "./ProfileTabs";
import { useCustomerLens } from "./use-customer-lens";
import { useProfileData } from "./use-profile-data";

type Dialogs = "edit" | "notes" | "merge" | "bills" | "erase" | "credit" | null;
const DIALOG_COPY = {
  edit: { title: "Edit profile", description: "Issued receipts keep the details they were issued with." },
  notes: { title: "Notes", description: "For staff only. Issued receipts keep the details they were issued with." },
  merge: { title: "Merge into another profile", description: "Use this when the same person was saved twice." },
  bills: { title: "Choose open bill", description: "Open one of this customer's unpaid bills, or start a new one." },
  erase: { title: "Erase customer", description: "For a customer who asked to be deleted." },
  credit: { title: "Adjust credit", description: "" },
  archivedBills: { title: "Choose open bill", description: "Open one of this customer's unpaid bills." },
} as const;

/**
 * One customer: header, numbers, alert lines and tabs (Customers redesign PR 5). The full page and the
 * quick view both render this, so they can never drift: `mode="drawer"` only narrows the layout and drops
 * the phone action bar. Everything the lens removes is left out, and the writes (edit, notes, merge,
 * archive, checkout) are the profile's own.
 */
export function ProfileView({ profile, mode, tab, onTab, headingId, scrollTo, onPane }: {
  profile: CustomerDetail; mode: "page" | "drawer"; tab: ProfileTab | undefined; onTab: (tab: ProfileTab) => void;
  /** The id the dialog uses to name itself by this profile's heading (the quick view). */
  headingId?: string;
  /** A section an old link asked for (`#packages`), scrolled to once its tab has drawn. */
  scrollTo?: "packages";
  /** The quick view: Erase and Adjust credit take its place, with Back. It is told the way back while one is open: false when it stays. */
  onPane?: (back: (() => Promise<boolean>) | null) => void;
}) {
  const actions = useCheckoutActions();
  const contactId = useId();
  const toast = useToast();
  const { pending, error, setError, write } = useCustomerWrite();
  const [dialog, setDialog] = useState<Dialogs>(null);
  const [revealed, setRevealed] = useState(false);
  const focusContact = useRef(false);
  const keptLink = useRef<HTMLAnchorElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  // Dialogs opened from the ⋯ menu, and Undo, hand focus back to ⋯ (the menu item is gone by then).
  const moreButton = useRef<HTMLButtonElement>(null);
  const fromMenu = useRef(false);
  const [justMerged, setJustMerged] = useState(false);
  const merged = Boolean(profile.mergedInto);
  const archived = Boolean(profile.archivedAt) && !merged;
  const drawer = mode === "drawer";
  // Adjusting credit is a manager's decision. Until the lens loads, or if it fails, the signed-in access
  // decides as it did before, so owners see no flash.
  const staffAccess = useStaffAccess();
  const { lens, status: lensStatus } = useCustomerLens();
  const canAdjustCredit = lens ? lens.adjustCredit : staffAccess.companyScope && staffAccess.capabilities.approve;
  const data = useProfileData(profile._id, lens, !merged);
  const hasContact = Boolean(profile.phone || profile.email);

  useEffect(() => {
    if (!revealed || !focusContact.current) return;
    focusContact.current = false;
    document.getElementById(contactId)?.querySelector<HTMLAnchorElement>("a")?.focus();
  }, [revealed, contactId]);
  useEffect(() => { if (justMerged && merged) keptLink.current?.focus(); }, [justMerged, merged]);

  /** Runs one write; success closes the dialog and shows a toast, failure stays where it happened. */
  const run = async (task: () => Promise<unknown>, success: string) => {
    const done = await write(task, success);
    if (done) { setDialog(null); toast.show(success); }
    return done;
  };
  const openDialog = (next: Exclude<Dialogs, null>) => { setError(""); setDialog(next); };
  const openFromMenu = (next: "edit" | "notes" | "merge" | "erase") => { fromMenu.current = true; openDialog(next); };
  /** Archive offers Undo in its toast; Restore moves focus to the name, since the Restore button goes away. */
  async function setArchived(value: boolean, revision = profile.revision) {
    const done = await write(() => actions.setCustomerArchived({ customerId: profile._id, expectedRevision: revision, archived: value }), "");
    if (!done) return;
    if (value) toast.show("Customer archived.", { label: "Undo", run: async () => {
      await actions.setCustomerArchived({ customerId: profile._id, expectedRevision: revision + 1, archived: false });
      moreButton.current?.focus();
    } });
    else { toast.show("Customer restored."); heading.current?.focus(); }
  }
  function contact() {
    if (revealed) return document.getElementById(contactId)?.querySelector<HTMLAnchorElement>("a")?.focus();
    focusContact.current = true;
    setRevealed(true);
  }
  const closeDialog = () => { setError(""); setDialog(null); };
  // In the quick view these two are its own content, not a window over it.
  const pane = drawer && (dialog === "erase" || dialog === "credit") ? dialog : null;
  const opener = useRef<HTMLElement | null>(null);
  const paneTitle = useRef<HTMLHeadingElement>(null);
  const leaveCredit: LeaveCredit = useRef(null);
  const [crediting, setCrediting] = useState(false);
  const leavePane = useCallback(async () => {
    if (leaveCredit.current && !await leaveCredit.current()) return false;
    setError("");
    setDialog(null);
    return true;
  }, [setError]);
  const inPane = useRef(false);
  useEffect(() => {
    onPane?.(pane ? leavePane : null);
    // Its title, so it is read out what this is now.
    if (pane) { inPane.current = true; paneTitle.current?.focus({ preventScroll: true }); return () => onPane?.(null); }
    if (!inPane.current) return;
    // Back where it was opened from: the button, or ⋯ for a choice from the menu.
    inPane.current = false;
    (fromMenu.current ? moreButton.current : opener.current)?.focus();
    fromMenu.current = false;
  }, [pane, onPane, leavePane]);
  const credit = () => { opener.current = document.activeElement as HTMLElement | null; openDialog("credit"); };
  const copy = dialog ? DIALOG_COPY[dialog === "bills" && archived ? "archivedBills" : dialog] : null;
  const restore = <Button disabled={pending} onClick={() => void setArchived(false)}><RotateCcw aria-hidden className="size-4" /> Restore customer</Button>;
  const checkout = staffAccess.capabilities.checkout ? <OpenCheckout customerId={profile._id} onChoose={() => openDialog("bills")} /> : null;
  // Nothing gated draws before the lens has loaded.
  const erased = "erased" in profile;
  const canEdit = Boolean(lens?.edit) && !erased;
  // The owner's own. The server says whether it is offered (its switch, and the customer page or records
  // of it); asked only once the owner opens the menu.
  const erasable = !erased && !merged && staffAccess.capabilities.manageTeam === true;
  const [menuOpened, setMenuOpened] = useState(false);
  const offered = useQuery(api.visits.erasure.available, erasable && menuOpened ? { customerId: profile._id as Id<"customers"> } : "skip");
  const canErase = erasable && offered === true;

  const headerActions = merged ? null : <>
    {erased ? null : archived ? <span className={cn(!drawer && "max-sm:hidden")}>{restore}</span> : <span className={cn(!drawer && "max-sm:hidden")}>{checkout}</span>}
    <MoreMenu
      buttonRef={moreButton}
      label="More customer actions"
      onOpen={() => setMenuOpened(true)}
      disabled={pending}
      items={[
        { label: "Edit profile", hidden: !canEdit, onSelect: () => openFromMenu("edit") },
        { label: "Notes…", hidden: !canEdit, onSelect: () => openFromMenu("notes") },
        { label: "Merge into another profile", hidden: !lens?.merge, onSelect: () => openFromMenu("merge") },
        { label: archived ? "Restore customer" : "Archive customer", destructive: !archived, hidden: !canEdit, onSelect: () => void setArchived(!archived) },
        { label: "Erase customer…", destructive: true, hidden: !canErase, onSelect: () => openFromMenu("erase") },
      ]}
    />
  </>;
  const mergedNotice = profile.mergedInto ? (
    <section className="grid gap-3 border-y border-border py-4">
      <p className="text-sm">This profile was merged into another customer. Its details and history stay here.</p>
      <Link ref={keptLink} href={customerPath(profile.mergedInto)} className={cn(buttonVariants(), "justify-self-start")}>Open kept customer</Link>
    </section>
  ) : null;

  // On a phone the action bar sticks to the bottom (with the safe-area inset): a little room under the last content.
  const erase = <EraseCustomer customerId={profile._id} name={profile.name} onCancel={closeDialog} onStarted={closeDialog} />;
  return (<>
    {pane ? (
      <div className="grid min-w-0 content-start gap-4">
        <Button type="button" variant="ghost" className="-ml-2 h-11 justify-self-start px-2" disabled={crediting} onClick={() => void leavePane()}><ArrowLeft aria-hidden className="size-4" /> Back</Button>
        <div className="grid gap-1">
          <h2 ref={paneTitle} tabIndex={-1} className="text-lg font-semibold outline-none [overflow-wrap:anywhere]">{DIALOG_COPY[pane].title}</h2>
          <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{profile.name}{DIALOG_COPY[pane].description ? `. ${DIALOG_COPY[pane].description}` : ""}</p>
        </div>
        {pane === "erase" ? erase : <CreditAdjustForm inPane customerId={profile._id as Id<"customers">} leaveRef={leaveCredit} onSaving={setCrediting} onCancel={() => void leavePane()} onSaved={(message) => { closeDialog(); toast.show(message); }} />}
      </div>
    ) : null}
    {/* Hidden, not gone, so the tab and its pages are as they were left. */}
    <div hidden={Boolean(pane)} className={cn(!pane && "relative grid content-start gap-4", drawer ? "min-w-0" : !merged && "max-sm:pb-4")}>
      <ProfileHeader profile={profile} lens={lens} data={data} compact={drawer} merged={merged} archived={archived}
        contact={{ id: contactId, revealed, toggle: () => setRevealed(!revealed) }} headingRef={heading} headingId={headingId} toast={toast} busy={pending}
        actions={headerActions} />
      {error && !dialog ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <MergeProgress profile={profile} pending={pending} onResume={() => void run(async () => { const { stopped } = await actions.resumeCustomerMerge({ sourceId: profile._id }); if (stopped) throw new Error(stopped); }, "Merge progress refreshed.")} />
      {mergedNotice}
      {erased && !merged ? <ErasedRecord customerId={profile._id as CustomerId} /> : null}
      {lens ? <>
        {merged ? null : <>
          <InlineErrorBoundary resetKey={profile._id} message="Couldn't load the numbers." renderFallback={() => null}>
            <ProfileStats lens={lens} data={data} compact={drawer} />
          </InlineErrorBoundary>
          <ProfileAlerts lens={lens} data={data} onCollect={() => openDialog("bills")} onOpenFollowUp={() => onTab("activity")} />
        </>}
        <ProfileTabs profile={profile} lens={lens} data={data} tab={tab ?? "transactions"} onTab={onTab} scrollTo={scrollTo} merged={merged} archived={archived} wide={!drawer}
          toast={toast} pending={pending} canAdjustCredit={canAdjustCredit} onChoose={() => openDialog("bills")}
          onEdit={() => openDialog("notes")} onMerge={() => openDialog("merge")} onAdjustCredit={drawer ? credit : undefined} />
      </> : lensStatus === "error"
        ? <Failure message="Couldn't check what you can see here. Refresh to try again." retry={() => window.location.reload()} />
        : <div aria-hidden className="h-40 animate-pulse rounded-xl bg-muted" />}

      {!merged && !erased && !drawer && (archived ? canEdit : checkout || hasContact && lens?.contact) ? (
        <StickyActionBar className="flex-nowrap sm:hidden">
          {hasContact && lens?.contact ? <Button variant="ghost" size="icon" className="size-11 shrink-0" aria-label="Contact" onClick={contact}><Phone aria-hidden className="size-4" /></Button> : null}
          <span className="flex min-w-0 flex-1 [&>*]:min-h-11 [&>*]:flex-1">{archived ? restore : checkout}</span>
        </StickyActionBar>
      ) : null}

      <Dialog open={dialog !== null && !pane} onOpenChange={(open) => { if (!open && !pending) closeDialog(); }}>
        <DialogContent panel={dialog === "merge" || dialog === "erase"} onCloseAutoFocus={(event) => {
          if (!fromMenu.current) return;
          fromMenu.current = false;
          event.preventDefault();
          moreButton.current?.focus();
        }}>
          <DialogHeader>
            <DialogTitle>{copy?.title ?? ""}</DialogTitle>
            <DialogDescription>{copy?.description ?? ""}</DialogDescription>
          </DialogHeader>
          {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
          {dialog === "edit" || dialog === "notes" ? <EditCustomer profile={profile} pending={pending} focus={dialog === "notes" ? "notes" : undefined} onCancel={closeDialog} onSave={async (form, expectedRevision) => { await run(() => actions.updateCustomer({ customerId: profile._id, expectedRevision, ...form }), "Customer saved."); }} /> : null}
          {dialog === "merge" ? <MergeCustomer source={profile} pending={pending} onMerge={async (args) => { if (await run(() => actions.mergeCustomers(args), "Merge started.") && args.sourceId === profile._id) setJustMerged(true); }} /> : null}
          {dialog === "erase" && !pane ? erase : null}
          {dialog === "bills" ? (
            <InlineErrorBoundary resetKey={profile._id} message="Couldn't load this customer's open bills." >
              <OpenBills customerId={profile._id as CustomerId} canStart={!archived} />
            </InlineErrorBoundary>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
    <Toast {...toast} />
  </>);
}
