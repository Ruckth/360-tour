import { api } from "convex/_generated/api";
import { ChevronLeft } from "lucide-react";
import { useContext, useEffect, useState } from "react";
import { EmptyState, SkeletonRows } from "@/components/admin/admin-bulk";
import { useStaffAccess } from "@/components/admin/staff-access";
import type { CustomerId } from "@/components/checkout/types";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { ButtonLink } from "@/components/ui/button";
import Link from "@/platform/link";
import { useResortBusinessDate } from "@/shared/format/dates";
import { refusalData } from "@/shared/format/errors";
import { cn } from "@/lib/utils";
import { Failure } from "./customer-parts";
import { ErasingNotice } from "./EraseCustomer";
import { customerPath, directoryPath, readDirectoryState, readOrigin, TOUCH, viewPath, type ProfileTab } from "./customer-ui";
import { ProfileView } from "./ProfileView";
import { useCustomerLens } from "./use-customer-lens";
import { useForToday } from "./use-for-today";
import { ProfileTabsOnly } from "./use-profile-data";
import { useAskProfile } from "./ask-profile";
import { useKeptQuery } from "@/shared/convex/kept-queries";
import { firstName, TabTitle } from "@/lib/react/use-tab-title";

const NOTICE = "grid content-start gap-3 rounded-xl border border-border bg-card p-4 outline-none sm:p-6";

/** Old links to a section of the page (`#packages`) open the tab that now holds it. */
const HASH_TAB: Record<string, ProfileTab> = { "#packages": "balances", "#unpaid": "balances", "#chase": "activity", "#activity": "activity", "#consent": "details", "#stays": "details", "#value": "details" };

/**
 * A customer's page: who they are, their numbers, what needs doing and four tabs (Transactions,
 * Balances, Activity, Details). `tab` and `onTab` keep the tab in the URL (`?tab=`); without them the
 * page keeps its own tab, as the quick view does.
 */
export function CustomerProfile({ customerId, tab, onTab }: { customerId: string; tab?: ProfileTab; onTab?: (tab: ProfileTab) => void }) {
  const today = useResortBusinessDate();
  return (
    <div className="mx-auto grid w-full max-w-6xl gap-4 px-4 pt-4 sm:px-6 sm:pb-6">
      <InlineErrorBoundary
        message="Couldn't load this customer."
        // Refused yesterday may open today, and the other way round.
        resetKey={`${customerId} ${today}`}
        renderFallback={(retry, error) => <><Breadcrumb customerId={customerId} />{refusalData(error)?.code === "customer_unavailable" ? <NotOpen customerId={customerId} /> : <Failure className={NOTICE} message="Couldn't load this customer. Check the link, then try again." retry={retry} />}</>}
      >
        <ProfileLoader customerId={customerId as CustomerId} tab={tab} onTab={onTab} />
      </InlineErrorBoundary>
    </div>
  );
}

/** Someone whose list reaches today's customers only, on the page of a customer without a visit today. It names nobody. */
const NotOpen = ({ customerId }: { customerId: string }) => (
  <EmptyState action={<BackLink customerId={customerId} />}>This customer isn’t open to you today. You can open customers who have a visit today.</EmptyState>
);

function ProfileLoader({ customerId, tab, onTab }: { customerId: CustomerId; tab?: ProfileTab; onTab?: (tab: ProfileTab) => void }) {
  const profile = useKeptQuery(api.pos.customers.getCustomer, useForToday({ customerId }));
  const [own, setOwn] = useState<ProfileTab | undefined>(undefined);
  useAskProfile(customerId, profile === undefined, tab);
  // An old `#packages` link also scrolls to the ledger once Balances has drawn.
  const [scrollTo] = useState<"packages" | undefined>(() => (typeof window !== "undefined" && window.location.hash === "#packages" ? "packages" : undefined));
  // A link made before the tabs (`#packages`) lands on the tab that holds that section.
  useEffect(() => {
    const wanted = HASH_TAB[window.location.hash];
    if (wanted && !tab) (onTab ?? setOwn)(wanted);
    // Once, on arrival.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (profile === undefined) return <><Breadcrumb customerId={customerId} /><SkeletonRows label="Loading customer" rows={5} /></>;
  if (profile === null) {
    const missing = <EmptyState action={<BackLink customerId={customerId} />}>Customer not found. Check the link, or find them in Customers.</EmptyState>;
    return <><Breadcrumb customerId={customerId} /><ErasingNotice customerId={customerId} back={<BackLink customerId={customerId} />}>{missing}</ErasingNotice></>;
  }
  return (
    <>
      <Breadcrumb customerId={profile._id} name={profile.name} />
      <TabTitle record={firstName(profile.name)} />
      <ProfileView profile={profile} mode="page" tab={tab ?? own} onTab={onTab ?? setOwn} scrollTo={scrollTo} />
    </>
  );
}

/**
 * Back to the list this person came from in this tab, for this account and resort date: the queue,
 * view, filter and search it was (To chase · Balances, page two), else the directory view last used.
 */
function useBackTo(customerId: string) {
  const owner = useStaffAccess().email ?? "";
  const today = useResortBusinessDate();
  const origin = readOrigin(owner, today);
  const state = readDirectoryState(owner, today);
  const back = origin?.row && (origin.target ?? customerPath(origin.row)) === customerPath(customerId)
    ? { href: origin.href, label: origin.label }
    : { href: state?.archived ? directoryPath(true) : viewPath(state?.view ?? "all", state?.sort), label: "Customers" };
  const vip = back.href === viewPath("vip");
  const { lens } = useCustomerLens();
  return vip && !lens?.finance
    ? { href: directoryPath(false), label: "Customers" } : back;
}

function BackLink({ customerId }: { customerId: string }) {
  const back = useBackTo(customerId);
  return <ButtonLink href={back.href} variant="outline">{back.label === "Customers" ? "Back to customers" : `Back to ${back.label}`}</ButtonLink>;
}

const CRUMB = cn("inline-flex items-center gap-1 rounded-md hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring", TOUCH);

function Breadcrumb({ customerId, name }: { customerId: string; name?: string }) {
  const back = useBackTo(customerId);
  // A work queue or other view gets its own crumb; on a phone it is the one way back shown.
  const fromList = back.label !== "Customers";
  // The customer visit page names them above its tabs.
  const named = useContext(ProfileTabsOnly) !== null;
  return (
    <nav aria-label="Breadcrumb">
      <ol className="flex min-w-0 flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
        <li className={cn(fromList && "max-sm:hidden")}>
          <Link href={fromList ? directoryPath(false) : back.href} className={CRUMB}><ChevronLeft aria-hidden className="size-4 sm:hidden" /> Customers</Link>
        </li>
        {fromList ? <>
          <li aria-hidden className="max-sm:hidden">/</li>
          <li className="min-w-0"><Link href={back.href} className={cn(CRUMB, "[overflow-wrap:anywhere]")}><ChevronLeft aria-hidden className="size-4 shrink-0 sm:hidden" /> {back.label}</Link></li>
        </> : null}
        {name && !named ? <><li aria-hidden className="max-sm:hidden">/</li><li aria-current="page" title={name} className="max-w-[40ch] truncate text-foreground max-sm:hidden">{name}</li></> : null}
      </ol>
    </nav>
  );
}
