import { MARKETING_ROLE_LABELS, useStaffAccess } from "../staff-access";
import { adminMarketingPath } from "../admin-routes";
import { SignInButton, SignOutButton } from "@clerk/tanstack-react-start";
import { useConvexAuth, useMutation, useQuery } from "convex/react";
import { makeFunctionReference } from "convex/server";
import { Component, createContext, useContext, useMemo, useState, type ReactNode } from "react";
import { Button, ButtonLink } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { releaseSession } from "@/lib/react/held-session";
import { errorText } from "@/shared/format/errors";

export type MarketingRole = "admin" | "manager" | "marketer" | "finance" | "viewer";
type MarketingCapabilities = Record<"view" | "sales" | "draft" | "publish" | "spend" | "partners" | "reviewCredits" | "manageAccess" | "programme" | "payouts", boolean>;
export type MarketingAccess = {
  email: string | null;
  role: MarketingRole | null;
  capabilities: MarketingCapabilities;
  /** false: their own staff list opens no guest or partner details (canReadMarketingPersonalData). */
  personal?: false;
  pendingInvitation: { role: Exclude<MarketingRole, "admin"> } | null;
};

// Production pages always receive the gate's server result. The fallback keeps existing isolated
// prop-driven fixtures usable without adding Convex or Clerk providers to those fixtures.
const fixtureAccess: MarketingAccess = {
  email: null, role: "admin", pendingInvitation: null,
  capabilities: { view: true, sales: true, draft: true, publish: true, spend: true, partners: true, reviewCredits: true, manageAccess: true, programme: true, payouts: true },
};
const Context = createContext<MarketingAccess | undefined>(undefined);
export function MarketingAccessProvider({ value, children }: { value: MarketingAccess; children?: ReactNode }) {
  return <Context.Provider value={value}>{children}</Context.Provider>;
}
export function useMarketingAccess(): MarketingAccess {
  return useContext(Context) ?? fixtureAccess;
}
/** A page of sales figures. Someone whose own staff list doesn't open money keeps Marketing without them, whatever their role there. */
export function SalesOnly({ children }: { children: ReactNode }) {
  if (useMarketingAccess().capabilities.sales) return children;
  return <AccessState title="Sales figures aren’t open to you"><p>Campaigns, links and coupons are. Ask the owner if you need this page.</p><ButtonLink href={adminMarketingPath("campaigns")} variant="outline" className="justify-self-start">Open campaigns</ButtonLink></AccessState>;
}
export function canEditMarketing(access: MarketingAccess, record?: { status: string }): boolean {
  return access.capabilities.draft && (access.capabilities.publish || record === undefined || record.status === "draft");
}

// Explicit typed references until the parent runs local codegen for the new module.
const current = makeFunctionReference<"query", Record<string, never>, MarketingAccess>("marketing/access:current");
const claimInvite = makeFunctionReference<"mutation", Record<string, never>, null>("marketing/access:claimInvite");

/** Profitability is for people whose Marketing role reads spend; someone on a direct link reads who can open it. */
export function FinanceOnly({ children }: { children: ReactNode }) {
  if (useMarketingAccess().capabilities.spend) return children;
  return <AccessState title="Profitability isn’t open to you"><p>Ask the owner if you need this page.</p><ButtonLink href={adminMarketingPath("campaigns")} variant="outline" className="justify-self-start">Open campaigns</ButtonLink></AccessState>;
}
function AccessState({ title, children }: { title: string; children: ReactNode }) {
  return <section className="mx-auto my-8 grid w-[calc(100%-2rem)] min-w-0 max-w-xl grid-cols-1 gap-3 border border-border bg-card p-6">
    <h2 className="text-xl font-semibold text-foreground">{title}</h2>
    <div className="grid grid-cols-1 gap-3 text-sm text-muted-foreground wrap-anywhere">{children}</div>
  </section>;
}

class AccessBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (this.state.failed) return <AccessState title="Marketing access didn’t load"><p>Reconnect and try again.</p><Button onClick={() => window.location.reload()}>Reload access</Button></AccessState>;
    return this.props.children;
  }
}

export function MarketingInvitation({ email, role }: { email: string | null; role: Exclude<MarketingRole, "admin"> }) {
  const claim = useMutation(claimInvite);
  const [claiming, setClaiming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return <AccessState title="Activate your Marketing invitation">
    <p>{email} has been invited as {MARKETING_ROLE_LABELS[role]}. Activate access for this signed-in account.</p>
    {error ? <p role="alert" className="text-destructive">{error}</p> : null}
    <Button disabled={claiming} onClick={async () => {
      setClaiming(true); setError(null);
      try { await claim({}); } catch (cause) { setError(errorText(cause, "Couldn’t activate the invitation. Try again.")); } finally { setClaiming(false); }
    }}>{claiming ? "Activating…" : "Activate Marketing access"}</Button>
    <SignOutButton redirectUrl="/admin"><Button variant="ghost" onClick={releaseSession}>Sign out</Button></SignOutButton>
  </AccessState>;
}

/** What the admin shell already knows of someone Marketing is open to (auth/staffAccess.myAccess), live as the shell's own. */
function useKnownAccess(): MarketingAccess | undefined {
  const { email, marketingRole: role, marketingCapabilities: capabilities } = useStaffAccess();
  return useMemo(() => (email && role && capabilities ? { email, role, capabilities, pendingInvitation: null } : undefined), [email, role, capabilities]);
}

function AccessGate({ children }: { children: ReactNode }) {
  const auth = useConvexAuth();
  const known = useKnownAccess();
  // Asked only for someone the shell can't tell about: without Marketing, invited, or by a server from before.
  const asked = useQuery(current, auth.isAuthenticated && !known ? {} : "skip");
  const access = known ?? asked;
  if (auth.isLoading || (auth.isAuthenticated && access === undefined)) return <AccessState title="Checking Marketing access"><Spinner label="Loading Marketing access" /></AccessState>;
  if (!auth.isAuthenticated || !access?.email) return <AccessState title="Sign in to Marketing"><p>Use the account invited to Marketing.</p><SignInButton mode="modal"><Button>Sign in</Button></SignInButton></AccessState>;
  if (access.capabilities.view) return <MarketingAccessProvider value={access}>{children}</MarketingAccessProvider>;
  if (access.pendingInvitation) return <MarketingInvitation email={access.email} role={access.pendingInvitation.role} />;
  return <AccessState title="Marketing isn’t open to you"><p>Ask the owner to give {access.email} Marketing access in Settings → Team.</p><SignOutButton redirectUrl="/admin"><Button variant="outline" onClick={releaseSession}>Sign out to switch accounts</Button></SignOutButton></AccessState>;
}

/** No page queries mount until Convex authentication and the Marketing grant are both ready. */
export function MarketingAccessGate({ children }: { children: ReactNode }) {
  return <AccessBoundary><AccessGate>{children}</AccessGate></AccessBoundary>;
}
