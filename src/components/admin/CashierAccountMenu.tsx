import { Menu } from "@base-ui/react/menu";
import { CalendarCheck, Landmark, LogOut, Wallet } from "lucide-react";
import { SignOutButton } from "@clerk/tanstack-react-start";
import { releaseSession } from "@/lib/react/held-session";
import Link from "@/platform/link";
import { MY_SERVICES } from "@/components/admin/admin-access";
import { useStaffAccess } from "@/components/admin/staff-access";
import { useWaitingTransfers } from "@/components/admin/waiting-transfers";
import { useMyPayAvailable } from "@/components/staff-pay/use-my-pay";
import { Badge } from "@/components/ui/badge";

const ITEM = "flex min-h-11 items-center gap-2 rounded-md px-3 text-sm outline-none data-highlighted:bg-muted";

const initials = (email: string) =>
  email.split("@")[0].split(/[.\s_-]+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join("").toUpperCase();

/**
 * A till-only cashier's account, in the till's own bar (the admin has no top bar and gives them no
 * navigation): who is signed in, as Cashier, with Guest transfers (a till task, W1a), My services (when
 * they are a therapist), My pay (when they have it) and Sign out.
 */
export function CashierAccountMenu() {
  const access = useStaffAccess(), email = access.email ?? "Staff", { therapist } = access;
  const myPay = useMyPayAvailable();
  const transfers = useWaitingTransfers(true);
  return (
    <Menu.Root>
      <Menu.Trigger aria-label={transfers?.count ? `Account menu, ${transfers.count} transfers to check` : "Account menu"} className="relative inline-flex size-11 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold hover:bg-muted/80 focus-visible:outline-2 focus-visible:outline-ring">
        <span aria-hidden>{initials(email)}</span>
        {transfers?.count ? <span aria-hidden className="absolute top-0 right-0 size-2.5 rounded-full bg-destructive ring-2 ring-background" /> : null}
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner align="end" sideOffset={6} className="z-50">
          <Menu.Popup className="min-w-48 max-w-[calc(100vw-1rem)] rounded-xl border bg-popover p-1 shadow-xl">
            <div className="grid gap-1 px-3 py-2">
              <span className="truncate text-sm font-medium">{email}</span>
              <Badge variant="outline" data-testid="cashier-badge" className="justify-self-start">Cashier</Badge>
            </div>
            <Menu.Separator className="mx-1 my-1 h-px bg-border" />
            {/* A router link, so unsaved work gets the app's question rather than the browser's. */}
            <Menu.Item render={<Link href="/admin/transfers" />} className={ITEM}>
              <Landmark aria-hidden className="size-4" /> Guest transfers
              {transfers?.count ? <span className="ml-auto rounded-full bg-destructive px-1.5 text-[11px] font-semibold leading-5 text-white">{transfers.count}<span className="sr-only"> to check</span></span> : null}
            </Menu.Item>
            {therapist ? (
              <Menu.Item render={<Link href={MY_SERVICES} />} className={ITEM}>
                <CalendarCheck aria-hidden className="size-4" /> My services
              </Menu.Item>
            ) : null}
            {myPay ? (
              <Menu.Item render={<Link href="/my-pay" />} className={ITEM}>
                <Wallet aria-hidden className="size-4" /> My pay
              </Menu.Item>
            ) : null}
            <SignOutButton redirectUrl="/admin">
              <Menu.Item className={ITEM} onClick={releaseSession}>
                <LogOut aria-hidden className="size-4" /> Sign out
              </Menu.Item>
            </SignOutButton>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
