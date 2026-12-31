import { SignInButton, SignOutButton, useUser } from "@clerk/tanstack-react-start";
import { useMutation, useQuery, useConvexAuth } from "convex/react";
import { api } from "convex/_generated/api";
import { Shield } from "lucide-react";
import { usePagePathname, usePageSearchParams, usePathname, useRouter, useSearchParams } from "@/platform/navigation";
import { Fragment, lazy, Suspense, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import { MarketingInvitation } from "@/components/admin/marketing/MarketingAccess";
import { AdminApprovalsProvider, AdminApprovalsQueue } from "@/components/admin/AdminApprovals";
import { AskEarly } from "@/components/admin/early/AskEarly";
import { AdminMain, SkipToContent } from "@/components/admin/AdminMain";
import { CashierAccountMenu } from "@/components/admin/CashierAccountMenu";
import { AdminRail, AdminTabBar } from "@/components/admin/AdminNav";
import { AdminSidebar } from "@/components/admin/AdminSidebar";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { UnsavedChangesBlocker } from "@/hooks/use-unsaved-guard";
import { adminAccessRedirect, adminNoAccess, adminTillOnly, type StaffAccessView } from "@/components/admin/admin-access";
import { AdminBranchProvider, useAdminBranch } from "@/components/admin/branch/branch-context";
import { BranchChooser, BranchLinkRefusedBanner, BranchReturnBanner, BranchRevokedBanner, GateCard, NoAccessCard } from "@/components/admin/branch/BranchScreens";
import { ADMIN_MARKETING_PAGES, adminNavItem } from "@/components/admin/admin-routes";
import { ROLE_LABELS, StaffAccessProvider, useStaffAccess } from "@/components/admin/staff-access";
import { Button, ButtonLink } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { SidebarProvider } from "@/components/ui/sidebar";
import { useIsMobile } from "@/hooks/use-mobile";
import { useHandOver } from "@/components/admin/customer-visit/steps/hand-over/lock";
import { releaseSession, useHoldSession, useSignedOut } from "@/lib/react/held-session";
import { KeptQueriesProvider } from "@/shared/convex/kept-queries";
import { useResortBusinessDate } from "@/shared/format/dates";
import { errorText } from "@/shared/format/errors";
import { cn } from "@/lib/utils";

/** Auth gates and navigation for every `/admin/*` page. Pages render only once the admin is connected. */
export function AdminShell({ children }: { children: ReactNode }) {
  const { isLoaded, isSignedIn, user } = useUser();
  const { signedOut, signingIn, replaced } = useSignedOut();
  const handedOver = useHandOver();
  // Who the page belongs to, kept while their sign-in is gone.
  const [last, setLast] = useState<{ id: string; email?: string }>();
  const email = user?.primaryEmailAddress?.emailAddress;
  if (user && !replaced && (last?.id !== user.id || last?.email !== email)) setLast({ id: user.id, email });
  // Someone else signed in over it. A reload is the one way to be sure nothing of the first person is left, or sent.
  useEffect(() => { if (replaced) window.location.reload(); }, [replaced]);

  // Never over the form a customer is filling in; it comes once the device is back.
  const covered = signedOut && !handedOver;
  // Before anything is drawn, and without waiting for the window's own code: app.css hides everything but the window.
  useLayoutEffect(() => {
    document.documentElement.toggleAttribute("data-signed-out", covered);
    return () => document.documentElement.removeAttribute("data-signed-out");
  }, [covered]);
  // A sign-in often ends days after the page was opened, when a newer version is out and this file is gone.
  useEffect(() => { if (isSignedIn) void loadSignedOutWindow().catch(() => undefined); }, [isSignedIn]);

  if (!isLoaded && !signedOut || replaced) {
    return (
      <div className="grid min-h-dvh place-items-center">
        <Spinner label="Loading admin" className="size-6" />
      </div>
    );
  }

  if (signedOut && last) {
    return <>
      <AdminAccessGate key={last.id} userEmail={last.email}>{children}</AdminAccessGate>
      {covered ? <Suspense fallback={null}><SignedOutWindow email={last.email} signingIn={signingIn} /></Suspense> : null}
    </>;
  }

  if (!isSignedIn) {
    return (
      <div className="grid min-h-dvh place-items-center bg-[linear-gradient(135deg,var(--background),var(--secondary))] px-5">
        <section className="w-full max-w-md border border-border bg-card p-6 shadow-xl">
          <Shield aria-hidden="true" className="mb-5 h-8 w-8 text-gold-text" />
          <h1 className="font-serif text-4xl font-semibold text-foreground">Sign in to work</h1>
          <SignInButton mode="modal">
            <Button className="mt-6 w-full">Sign in</Button>
          </SignInButton>
        </section>
      </div>
    );
  }

  // Keyed: a session that changes without signing out starts the next person from nothing.
  return <><AdminAccessGate key={user.id} userEmail={email}>{children}</AdminAccessGate>{null}</>;
}

/**
 * Waits for the server to confirm the sign-in. The access question is asked here already, so it goes out with
 * the sign-in token instead of after it: Convex holds every question back until the token is there. Its answer
 * is read only by `AdminAccess`, which starts after the confirmation. Until then this one may still hold the
 * answer for nobody, or for the person signed in before.
 */
function AdminAccessGate({ userEmail, children }: { userEmail?: string; children: ReactNode }) {
  const convexAuth = useConvexAuth();
  useQuery(api.auth.staffAccess.myAccess, {});

  if (convexAuth.isLoading) {
    return (
      <div className="grid min-h-dvh place-items-center">
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner label="Connecting" className="size-5" />
          Connecting
        </div>
      </div>
    );
  }

  if (!convexAuth.isAuthenticated) {
    return (
      <GateCard title="Sign-in didn’t finish">
        <p>Check your connection and try again. If it keeps happening, sign out and in again.</p>
        <Button className="w-full" onClick={() => window.location.reload()}>Try again</Button>
        <SignOutButton redirectUrl="/admin"><Button variant="ghost" onClick={releaseSession}>Sign out</Button></SignOutButton>
      </GateCard>
    );
  }

  return <AdminAccess userEmail={userEmail}>{children}</AdminAccess>;
}

/**
 * Loads the person's staff access (live), lets an invited person activate it, then shows the
 * admin. A person with no admin access, including one whose access is removed mid-session, gets
 * "No access" with Sign out instead of the frame.
 */
function AdminAccess({ userEmail, children }: { userEmail?: string; children: ReactNode }) {
  const pathname = usePathname();
  const access = useQuery(api.auth.staffAccess.myAccess, {});
  const syncName = useMutation(api.auth.staffAccess.syncMyDisplayName);
  useEffect(() => {
    if (access?.needsNameSync) void syncName({}).catch(error => console.warn("Could not sync staff display name", error));
  }, [access?.needsNameSync, syncName]);
  const allowed = access !== undefined && !adminNoAccess(access);
  // Whether this session has had access, so losing it reads as a change rather than a refusal.
  const [hadAccess, setHadAccess] = useState(false);
  if (allowed && !hadAccess) setHadAccess(true);
  if (access === undefined) {
    return (
      <div className="grid min-h-dvh place-items-center">
        <Spinner label="Checking access" className="size-6" />
      </div>
    );
  }
  if (access.pendingInvitation) return <ClaimInvitation access={access} />;
  if (access.marketingInvitation && (!allowed || adminNavItem(pathname)?.href.startsWith("/admin/marketing"))) {
    return <MarketingInvitation email={access.email} role={access.marketingInvitation.role} />;
  }
  if (!allowed) return <NoAccessCard email={access.email ?? userEmail ?? null} changed={hadAccess} expired={access.invitationExpired === true} />;
  return (
    <StaffAccessProvider access={access}>
      <AdminFrame userEmail={userEmail}>{children}</AdminFrame>
    </StaffAccessProvider>
  );
}

const loadSignedOutWindow = () => import("@/components/admin/SignedOutWindow").then((module) => ({ default: module.SignedOutWindow }));
const SignedOutWindow = lazy(loadSignedOutWindow);
const TodayStockLine = lazy(() => import("@/components/admin/TodayStockLine").then((module) => ({ default: module.TodayStockLine })));
function TillStockLine() {
  const today = useResortBusinessDate();
  return <div className="shrink-0 px-4 pt-2 empty:hidden sm:px-6"><Suspense fallback={null}><TodayStockLine today={today} /></Suspense></div>;
}

/** As Marketing invitations: the invited account activates its own access, explicitly. */
function ClaimInvitation({ access }: { access: StaffAccessView }) {
  const claim = useMutation(api.auth.staffAccess.claimInvite);
  const [claiming, setClaiming] = useState(false);
  const [error, setError] = useState("");
  const invited = access.pendingInvitation;
  // Without Checkout they are no cashier, whatever is stored.
  const as = !invited ? "" : "visitTeam" in invited && invited.visitTeam ? " without Checkout" : ` as ${ROLE_LABELS[invited.role]}`;
  return (
    <GateCard title="Activate your access">
      <p>{access.email} is invited{as}{access.pendingInvitation?.branches.length
        ? ` at ${access.pendingInvitation.branches.map(branch => branch.name).join(", ")}`
        : ""}.</p>
      {access.pendingInvitation?.role === "owner" ? <p>Activating company owner access replaces your previous desk and Marketing grants for this account.</p> : null}
      {error ? <p role="alert" className="text-destructive">{error}</p> : null}
      <Button
        className="w-full"
        disabled={claiming}
        onClick={async () => {
          setClaiming(true);
          setError("");
          try {
            await claim({});
          } catch (cause) {
            setError(errorText(cause, "Couldn’t activate the invitation. Try again."));
          } finally {
            setClaiming(false);
          }
        }}
      >
        {claiming ? "Activating…" : "Activate access"}
      </Button>
      <SignOutButton redirectUrl="/admin"><Button variant="ghost" onClick={releaseSession}>Sign out</Button></SignOutButton>
    </GateCard>
  );
}

/**
 * Pages left in the last two minutes stay ready, for this person with these rights at this branch: a change in any of
 * them drops all of it at once.
 */
function PagesReady({ children }: { children: ReactNode }) {
  const access = useStaffAccess(), branchId = useAdminBranch().current?.id;
  const scope = useMemo(() => JSON.stringify([access, branchId]), [access, branchId]);
  return <KeptQueriesProvider off={access.ownList === true} scope={scope}>{children}</KeptQueriesProvider>;
}

/**
 * The admin's frame for the signed-in person: navigation and the page, with no top bar. Cashiers
 * get the till alone, with their account in its bar. Approvers get Approvals in the navigation on
 * every page.
 */
export function AdminFrame(props: { userEmail?: string; children: ReactNode }) {
  useHoldSession();
  // Above the sidebar and header too, so the branch switcher can ask before discarding changes.
  // The one unsaved-changes blocker for every admin page, so nested editors ask once per navigation.
  return (
    <ConfirmProvider>
      <UnsavedChangesBlocker />
      <AdminBranchProvider>
        <PagesReady>
          <AskEarly />
          <AdminApprovalsProvider>
            <AdminFrameBody {...props} />
          </AdminApprovalsProvider>
        </PagesReady>
      </AdminBranchProvider>
    </ConfirmProvider>
  );
}

const CUSTOMERS_MENU = "admin.customers.menu";
/** Whether the menu was left open there; given a value, keeps it. A browser that keeps nothing says no. */
function customersMenu(open?: boolean) {
  try {
    if (open === undefined) return localStorage.getItem(CUSTOMERS_MENU) === "open";
    localStorage.setItem(CUSTOMERS_MENU, open ? "open" : "closed");
  } catch { /* nothing kept */ }
  return false;
}

function AdminFrameBody({ userEmail, children }: { userEmail?: string; children: ReactNode }) {
  const pathname = usePathname();
  const branch = useAdminBranch();
  const tab = useSearchParams().get("tab");
  const router = useRouter();
  const access = useStaffAccess();
  const tillOnly = adminTillOnly(access);
  // A cashier on another admin page (or on /admin) goes to checkout; a manager on Team goes to Settings.
  // Read from where the router is heading, so they are sent on before that page loads.
  const redirect = adminAccessRedirect(pathname, tab, access);
  // Access wins over unsaved work: the page is no longer theirs to edit. The replace also closes an
  // open leave question, so a late Discard can't carry them back to that page. It is dropped once the
  // router has moved on from the page it was worked out for (staff clicked elsewhere meanwhile).
  // Access comes from a Convex query, which a route's beforeLoad can't wait for.
  useEffect(() => {
    if (redirect) router.replace(redirect, { ignoreBlocker: true, onlyWhileOn: pathname });
  }, [pathname, redirect, router]);
  // The page on screen, which stays (in its own layout and branch scope) while the next one loads.
  const page = usePagePathname();
  // It also stays while a redirect lands (the screen never goes blank). A page this person may not see
  // is never shown: opened directly, it waits behind a spinner until the redirect lands.
  const pageBlocked = adminAccessRedirect(page, usePageSearchParams().get("tab"), access) !== null;
  // The chat inbox and checkout fill the viewport and scroll their panes; other views scroll the page.
  const checkout = pathname.startsWith("/admin/checkout");
  const fitsViewport = /^\/admin\/(chats|checkout)(\/|$)/.test(page);
  const [, , section, report] = pathname.split("/");
  const reportLabel = section === "marketing" && (report === "dashboard" || report === "profitability")
    ? ADMIN_MARKETING_PAGES.find(page => page.id === report)?.label
    : undefined;
  // Checkout opens with the sidebar as an icon rail, leaving room for the catalog and order. Opening
  // it there (trigger, ⌘B, search) is kept while on checkout and its receipts, so paying doesn't
  // expand the rail; other pages keep their own state.
  const checkoutFlow = checkout || /^\/admin\/receipt(\/|$)/.test(pathname);
  const [open, setOpen] = useState(true);
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  // Customer pages with the visit page have today's list beside them. Until there is room for both, the menu
  // starts as its rail there; opening it is remembered on this device, for these pages only.
  const under1280 = useIsMobile(1280), under1536 = useIsMobile(1536);
  const customersRail = !!access.customerSwitches?.visit && /^\/admin\/customers(\/|$)/.test(pathname) && under1536 && !under1280;
  const [customersOpen, setCustomersOpen] = useState(() => customersMenu());
  const openCustomers = (value: boolean) => { setCustomersOpen(value); customersMenu(value); };

  // What covers the top of an admin page: the notch's safe area and, without a connection, the line that says so. The admin has no top bar.
  // Set on <html>, since sheets and toasts are portaled outside the frame.
  useEffect(() => {
    const root = document.documentElement.style;
    root.setProperty("--admin-top", "calc(env(safe-area-inset-top) + var(--strip))");
    return () => {
      root.removeProperty("--admin-top");
    };
  }, []);

  // Stock renders its branch chooser in the workspace so a bookmarked task can resume in place. Guides belong to no branch.
  if (branch.needsChoice && !redirect && !/^\/admin\/(stock|how-to)(\/|$)/.test(page)) return <BranchChooser email={access.email ?? userEmail ?? null} />;

  return (
    <SidebarProvider
      open={checkoutFlow ? checkoutOpen : customersRail ? customersOpen : open}
      onOpenChange={checkoutFlow ? setCheckoutOpen : customersRail ? openCustomers : setOpen}
      className={cn(
        // --admin-tab-bar: the phone tab bar's height, so bars pinned to the bottom sit above it;
        // 3.5rem more while the approvals bell floats above it (phones only, AdminTabBar).
        "bg-background pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]",
        tillOnly
          ? "[--admin-tab-bar:0px]"
          : "[--admin-tab-bar:calc(3.8125rem+max(0.25rem,env(safe-area-inset-bottom)))] md:[--admin-tab-bar:0px] max-md:has-[[data-approvals-float]]:[--admin-tab-bar:calc(7.3125rem+max(0.25rem,env(safe-area-inset-bottom)))]",
        fitsViewport ? "h-dvh min-h-0 overflow-hidden" : "min-h-dvh",
      )}
    >
      {/* Navigation changes form with the window but never disappears: the sidebar from 1280px
          (a drawer below, opened from Menu), an icon rail on iPads, a tab bar on phones. A
          cashier has only the till, so they get none: their account is in the till's own bar. */}
      {tillOnly ? null : <SkipToContent />}
      {tillOnly ? null : <AdminSidebar userEmail={userEmail} />}
      {tillOnly ? null : <AdminRail />}
      <AdminMain className="min-h-0 min-w-0 pt-(--admin-top)">
        {/* No top bar: the page heading is for screen readers, and focus moves to it after opening
            another page (AdminMain). Navigation shows where staff are. */}
        <h1 tabIndex={-1} className="sr-only">
          {adminNavItem(pathname)?.label ?? (pathname.startsWith("/admin/how-to") ? "How-to guides" : "Admin")}
          {reportLabel && <span> · {reportLabel}</span>}
        </h1>
        {/* Page tools render here (checkout ?timing=1), above the page rather than over it. */}
        <div data-admin-page-tools="" className="flex shrink-0 justify-end gap-2 px-4 pt-2 empty:hidden sm:px-6" />
        {/* A cashier's account is in the till's bar. Without it (receipts, a page loading or
            failing), it shows here. */}
        {tillOnly ? (
          <div className="flex shrink-0 justify-end px-4 pt-2 sm:px-6 [main:has([data-till-account])_&]:hidden">
            <CashierAccountMenu />
          </div>
        ) : null}
        <BranchRevokedBanner />
        <BranchReturnBanner />
        <BranchLinkRefusedBanner />
        {access.marketingInvitation ? (
          <div className="flex items-center gap-2 px-4 py-2 text-sm">
            <span>You have a Marketing invitation.</span>
            <ButtonLink href="/admin/marketing" variant="outline" size="sm">Review invitation</ButtonLink>
          </div>
        ) : null}
        {/* A cashier who keeps stock starts at the till, so what waits in Stock shows above it. */}
        {access.role === "cashier" && access.capabilities.stock && page === "/admin/checkout" ? <TillStockLine /> : null}
        {pageBlocked ? (
          <div className="grid flex-1 place-items-center p-10">
            <Spinner label="Loading" className="size-6" />
          </div>
        ) : (
          <Fragment key={branch.scopeKey}>{children}</Fragment>
        )}
        {tillOnly ? null : <AdminTabBar />}
      </AdminMain>
      {/* One approvals queue and panel; the sidebar, rail or phone menu shows its button. */}
      {access.capabilities.approve ? <AdminApprovalsQueue /> : null}
    </SidebarProvider>
  );
}
