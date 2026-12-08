import { Outlet, createFileRoute } from "@tanstack/react-router";
import { AccountShell } from "@/components/account/AccountShell";
import { RouteMessages } from "@/components/global/RouteMessages";
import { guestHead, guestLocaleContext, guestSearch } from "../guest/guest-route";
import { loadRouteMessagesServerFn } from "../guest/route-messages";

/**
 * The signed-in guest account. Private data loads only in the browser through the guest's own
 * Clerk session, so these documents carry no guest details and are never indexed.
 */
export const Route = createFileRoute("/{-$locale}/account")({
  validateSearch: guestSearch,
  beforeLoad: guestLocaleContext,
  loader: ({ context }) =>
    loadRouteMessagesServerFn({ data: { locale: context.guestLocale, group: "account" } }),
  head: ({ matches }) => {
    const head = guestHead(matches, (messages) => ({ title: messages.Account?.metaTitle }));
    return { meta: [...head.meta, { name: "robots", content: "noindex, nofollow" }] };
  },
  component: StartAccountLayout,
});

function StartAccountLayout() {
  const { messages } = Route.useLoaderData();
  return (
    <RouteMessages messages={messages}>
      <AccountShell>
        <Outlet />
      </AccountShell>
    </RouteMessages>
  );
}
