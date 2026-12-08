import { createFileRoute } from "@tanstack/react-router";
import { RouteMessages } from "@/components/global/RouteMessages";
import { LegalPage } from "@/components/legal/LegalPage";
import { guestHead, guestLocaleContext } from "../guest/guest-route";
import { loadRouteMessagesServerFn } from "../guest/route-messages";

export const Route = createFileRoute("/{-$locale}/privacy")({
  beforeLoad: guestLocaleContext,
  loader: ({ context }) =>
    loadRouteMessagesServerFn({ data: { locale: context.guestLocale, group: "legal" } }),
  head: ({ matches }) => guestHead(matches, (messages) => ({ title: messages.Legal?.privacy?.title })),
  component: StartPrivacy,
});

function StartPrivacy() {
  const { messages } = Route.useLoaderData();
  return (
    <RouteMessages messages={messages}>
      <LegalPage kind="privacy" />
    </RouteMessages>
  );
}
