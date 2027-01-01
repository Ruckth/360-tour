import { DEFAULT_CASHIER_RULES, staffCapabilities, type StaffRole } from "convex/shared/staffTypes";
import { roleDesk, type DeskSwitches } from "convex/shared/customerPermissions";
import { marketingCapabilities, type MarketingRole } from "convex/shared/marketingAccess";
import { adminNavFor, adminTabBarFor, adminTillOnly, type StaffAccessView } from "./admin-access";

/** What the invitee's sign-in would hold, worked out as auth/staffAccess.myAccess works it out for a new grant. */
export function inviteAccess({ role, desk, marketing, stockRoles, branches }: {
  role: StaffRole;
  desk?: DeskSwitches;
  marketing: MarketingRole | null;
  stockRoles: readonly string[];
  branches: StaffAccessView["branches"];
}): StaffAccessView {
  const can = staffCapabilities(role, undefined, desk ?? roleDesk(role));
  const sales = marketingCapabilities(marketing);
  const stock = can.checkout && stockRoles.length > 0;
  return {
    email: null, role, companyScope: false, branches, pendingInvitation: null, marketingInvitation: null, marketingRole: marketing,
    cashierRules: DEFAULT_CASHIER_RULES,
    capabilities: {
      ...can, marketing: sales.view, ...(sales.spend ? { marketingSpend: true } : {}),
      ...(stock ? { stock } : {}), ...(stock && stockRoles.some((one) => one === "buyer" || one === "lead") ? { stockCosts: true } : {}), staffPay: false,
    },
    ...(desk?.noTill ? { noTill: true } : {}),
  };
}

/** A small phone with that person's own menu, from the rule the app builds it with. */
export function InvitePhone({ access }: { access: StaffAccessView }) {
  const till = adminTillOnly(access);
  const nav = till ? [] : adminNavFor(access);
  const tabs = nav.length ? adminTabBarFor(nav) : [];
  const note = till ? "Checkout only. The till is all they get."
    : nav.length ? null
      : access.noTill ? "My services only: their own appointments."
        : "Nothing opens with these choices.";
  return (
    <figure aria-label="What they will see" className="mx-auto grid w-48 max-w-full grid-cols-[minmax(0,1fr)] gap-1 rounded-3xl border-2 border-border bg-background p-3 text-xs">
      <figcaption className="text-center font-medium text-muted-foreground">Their menu</figcaption>
      {note ? <p className="py-2 text-center wrap-anywhere">{note}</p> : (
        <>
          <ul className="grid gap-1">
            {nav.map(({ href, label, icon: Icon }) => (
              <li key={href} className="flex min-w-0 items-center gap-2"><Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" /><span className="min-w-0 wrap-anywhere">{label}</span></li>
            ))}
          </ul>
          <p aria-label="Tab bar" className="flex flex-wrap justify-around gap-x-1 border-t border-border pt-1 text-[0.625rem] text-muted-foreground">
            {[...tabs.map((item) => item.shortLabel ?? item.label), "Menu"].map((label) => <span key={label}>{label}</span>)}
          </p>
        </>
      )}
    </figure>
  );
}
