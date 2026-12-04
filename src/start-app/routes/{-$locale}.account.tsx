import { Outlet, createFileRoute } from "@tanstack/react-router";
import { AccountShell } from "@/components/account/AccountShell";
import { guestHead, guestLocaleContext, guestSearch } from "../guest/guest-route";

/**
 * The signed-in guest account. Private data loads only in the browser through the guest's own
 * Clerk session, so these documents carry no guest details and are never indexed.
 */
export const Route = createFileRoute("/{-$locale}/account")({
  validateSearch: guestSearch,
  beforeLoad: guestLocaleContext,
  head: ({ matches }) => {
    const head = guestHead(matches, (messages) => ({ title: messages.Account.metaTitle }));
    return { meta: [...head.meta, { name: "robots", content: "noindex, nofollow" }] };
  },
  component: () => (
    <AccountShell>
      <Outlet />
    </AccountShell>
  ),
});
