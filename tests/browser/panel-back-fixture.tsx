// Back closes the top panel: the real sheet, dialog and confirm question on the real TanStack router, guarded
// browser history and leave guard, under StrictMode. The staff pages are made up; the app's own need a backend.
import { StrictMode, useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { createRootRoute, createRoute, createRouter, Link, Outlet, RouterProvider, useRouterState } from "@tanstack/react-router";
import { ExperiencesView } from "@/components/experiences/ExperiencesView";
import { ConfirmProvider, useConfirm } from "@/components/admin/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Sidebar, SidebarContent, SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { DISCARD_CHANGES, useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import type { Href } from "@/platform/href";
import { closeAddressPanel } from "@/platform/address-panel";
import { parseUrlSearch, stringifyUrlSearch } from "@/platform/search";
// The real module, by path: "@/platform/navigation" is the fixtures' mock.
import { createGuardedHistory, pageSettled, useNavigationBlocker, usePageSearchParams, useRouter } from "../../src/platform/navigation";
import en from "../../messages/en.json";
import "@/app.css";

let dirty = false;
const listeners = new Set<() => void>();
const setDirty = (next: boolean) => {
  dirty = next;
  listeners.forEach((listener) => listener());
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
function Blocker() {
  const confirm = useConfirm();
  const unsaved = useSyncExternalStore(subscribe, () => dirty);
  useNavigationBlocker(unsaved, { blocks: ({ pathChanges }) => pathChanges, ask: (signal) => confirm({ ...DISCARD_CHANGES, signal }) });
  return null;
}

type Shown = "stay" | "form" | "saving" | "second" | "optOut" | null;
const paid: string[] = [];
(window as unknown as { paid: string[] }).paid = paid;
/** The made-up pages’ addresses. */
const href = (path: string) => path as Href;

function Desk() {
  const router = useRouter();
  const params = usePageSearchParams();
  const confirm = useConfirm();
  const [shown, setShown] = useState<Shown>(null);
  const [inner, setInner] = useState(false);
  const close = () => setShown(null);
  // A panel in the address, as a booking, Compare, the customer quick view and a paper.
  const compare = params.get("compare");
  const closeCompare = () => closeAddressPanel(router, href("/desk"));
  // A one-time flag in the address, as "New campaign" and "Receive": it opens a panel and is dropped at once.
  const flagged = params.get("new") === "1";
  if (flagged && shown !== "stay") setShown("stay");
  useEffect(() => {
    if (flagged) closeAddressPanel(router, href("/desk"));
  }, [flagged, router]);
  // What the page around the panels does: new data closes one, a shortcut opens one.
  useEffect(() => { Object.assign(window, { show: setShown }); }, []);
  return (
    <main className="grid gap-3 p-6">
      <h1>Desk</h1>
      <Button onClick={() => setShown("stay")}>Open stay</Button>
      <Button onClick={() => setShown("form")}>Open form</Button>
      <Button onClick={() => setShown("saving")}>Open saving</Button>
      <Button onClick={() => setShown("optOut")}>Open own Back</Button>
      <Button onClick={() => router.push(href("/desk?compare=1"), { scroll: false })}>Compare</Button>
      <Link to={"/desk?compare=1" as string}>Compare link</Link>
      <Link to={"/desk?new=1" as string}>New link</Link>
      <Link to={"/desk?edit=1" as string}>Edit link</Link>
      <Link to={"/slow" as string}>Slow page</Link>
      <Button onClick={() => void confirm({ title: "Refund the guest?", confirmLabel: "Refund", destructive: true }).then((yes) => paid.push(yes ? "refunded" : "kept"))}>Refund</Button>
      <Dialog>
        <DialogTrigger asChild><Button>Details</Button></DialogTrigger>
        <DialogContent><DialogTitle>Details</DialogTitle><DialogDescription>Opened by its own trigger.</DialogDescription></DialogContent>
      </Dialog>
      <div style={{ height: 1500 }} />
      <Button onClick={() => setShown("stay")}>Open stay below</Button>
      <div id="below" />

      <Sheet open={shown === "stay"} onOpenChange={(open) => { if (!open) close(); }}>
        <SheetContent>
          <SheetTitle>Stay</SheetTitle>
          <SheetDescription>A stay.</SheetDescription>
          <Button onClick={() => setInner(true)}>Take payment</Button>
          <Button onClick={() => setShown("second")}>Book spa</Button>
          <Button onClick={() => { close(); setTimeout(() => setShown("second"), 150); }}>Book spa later</Button>
          <Button onClick={() => { close(); router.push(href("/hotel")); }}>Save and go</Button>
          <Button onClick={() => router.replace(href("/desk?tab=spa"), { scroll: false })}>Spa tab</Button>
          <Button onClick={() => router.push(href("/desk?tab=money"), { scroll: false })}>Money tab</Button>
          <Link to={"/hotel" as string}>Hotel</Link>
          <Link to={"/slow" as string}>Slow page from stay</Link>
          <a href="#below">Further down</a>
          <Button onClick={() => { close(); window.location.assign("/elsewhere"); }}>Close and leave</Button>
          <Button onClick={() => { window.location.assign("/elsewhere"); setTimeout(close, 50); }}>Leave and close</Button>
          <Dialog open={inner} onOpenChange={setInner}>
            <DialogContent>
              <DialogTitle>Payment</DialogTitle>
              <DialogDescription>Over the stay.</DialogDescription>
              <Button onClick={() => { setInner(false); close(); }}>Close both</Button>
              <Button onClick={() => void confirm({ title: "Take ฿100?", confirmLabel: "Take" })}>Take</Button>
              <Link to={"/hotel" as string}>Hotel from payment</Link>
            </DialogContent>
          </Dialog>
        </SheetContent>
      </Sheet>
      {shown === "second" ? (
        <Dialog open onOpenChange={(open) => { if (!open) close(); }}>
          <DialogContent><DialogTitle>Book spa</DialogTitle><DialogDescription>Opened as the stay closed.</DialogDescription></DialogContent>
        </Dialog>
      ) : null}
      {shown === "form" ? <Form onClose={close} /> : null}
      <Dialog open={shown === "saving"} onOpenChange={() => undefined}>
        <DialogContent><DialogTitle>Saving</DialogTitle><DialogDescription>Won’t close yet.</DialogDescription><Button onClick={close}>Done</Button></DialogContent>
      </Dialog>
      <Dialog open={shown === "optOut"} onOpenChange={(open) => { if (!open) close(); }} backCloses={false}>
        <DialogContent><DialogTitle>Own Back</DialogTitle><DialogDescription>Leaves Back to the page.</DialogDescription></DialogContent>
      </Dialog>
      {compare ? (
        <Dialog open onOpenChange={(open) => { if (!open) closeCompare(); }}>
          <DialogContent><DialogTitle>Compare</DialogTitle><DialogDescription>In the address.</DialogDescription></DialogContent>
        </Dialog>
      ) : null}
      {params.get("edit") ? <Edit onSaved={() => closeAddressPanel(router, href("/desk"), { ignoreBlocker: true })} /> : null}
    </main>
  );
}

/** Its page asks before any move while it has typed work; the save closes it with that work still on screen. */
function Edit({ onSaved }: { onSaved: () => void }) {
  const [text, setText] = useState("");
  const confirm = useConfirm();
  useNavigationBlocker(text !== "", { blocks: () => true, ask: (signal) => confirm({ ...DISCARD_CHANGES, signal }) });
  return (
    <Dialog open onOpenChange={() => undefined}>
      <DialogContent>
        <DialogTitle>Edit</DialogTitle><DialogDescription>In the address.</DialogDescription>
        <input aria-label="Name" className="border" value={text} onChange={(event) => setText(event.target.value)} />
        <Button onClick={onSaved}>Save</Button>
      </DialogContent>
    </Dialog>
  );
}

function Form({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState("");
  const { confirmDiscard } = useUnsavedGuard(text !== "");
  useLayoutEffect(() => {
    setDirty(text !== "");
    return () => setDirty(false);
  }, [text]);
  return (
    <Sheet open onOpenChange={(open) => { if (!open) void confirmDiscard().then((agreed) => { if (agreed) onClose(); }); }}>
      <SheetContent>
        <SheetTitle>New booking</SheetTitle>
        <SheetDescription>Typed work.</SheetDescription>
        <textarea aria-label="Note" className="border p-2" value={text} onChange={(event) => setText(event.target.value)} />
        <SheetClose>Cancel</SheetClose>
        <Link to={"/hotel" as string}>Hotel from form</Link>
      </SheetContent>
    </Sheet>
  );
}

/** The admin's Menu: a drawer on phones. */
function Menu() {
  return (
    <SidebarProvider>
      <Sidebar><SidebarContent><input aria-label="Search pages" className="border" /><Link to={"/hotel" as string}>Hotel</Link></SidebarContent></Sidebar>
      <main className="p-6"><h1>Menu</h1><SidebarTrigger /></main>
    </SidebarProvider>
  );
}

function Page() {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  return <main className="p-6"><h1>{pathname.slice(1, 2).toUpperCase() + pathname.slice(2)}</h1></main>;
}
const root = createRootRoute({ component: () => <ConfirmProvider><Blocker /><Outlet /></ConfirmProvider> });
const routes = [
  createRoute({ getParentRoute: () => root, path: "/start", component: Page }),
  createRoute({ getParentRoute: () => root, path: "/hotel", component: Page }),
  createRoute({ getParentRoute: () => root, path: "/desk", component: Desk }),
  createRoute({ getParentRoute: () => root, path: "/slow", component: Page, loader: () => new Promise<null>((resolve) => setTimeout(() => resolve(null), 700)) }),
  createRoute({ getParentRoute: () => root, path: "/menu", component: Menu }),
  // The guest page itself: on a phone each experience opens its details in a popup.
  createRoute({ getParentRoute: () => root, path: "/experiences", component: () => <main><ExperiencesView locale="en" publicMessages={en} /></main> }),
];

// The app's paths, in this page's document: a spec serves this same document for them, so refresh works.
const router = createRouter({ routeTree: root.addChildren(routes), history: createGuardedHistory(), scrollRestoration: true, parseSearch: parseUrlSearch, stringifySearch: stringifyUrlSearch });
router.subscribe("onResolved", pageSettled);
(window as unknown as { app: unknown }).app = { router };
createRoot(document.getElementById("root")!).render(<StrictMode><RouterProvider router={router} /></StrictMode>);
