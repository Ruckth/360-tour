import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { RouteMessages } from "@/components/global/RouteMessages";
import { LegalPage } from "@/components/legal/LegalPage";
import { guestHead, guestLocaleContext, validateGuestLocaleInput } from "../guest/guest-route";

/** The guest facts (site mode, policy) for the first HTML, so the demo notice never waits for JavaScript. */
export const loadStartTermsServerFn = createServerFn({ method: "GET" })
  .validator(validateGuestLocaleInput)
  .handler(async ({ data }) => {
    const [{ getGuestFacts }, { getRouteScopedMessages }] = await Promise.all([
      import("@/lib/server/guest-facts"),
      import("@/lib/i18n/messages-loader"),
    ]);
    return {
      facts: await getGuestFacts(),
      messages: getRouteScopedMessages(data.locale, "legal"),
    };
  });

export const Route = createFileRoute("/{-$locale}/terms")({
  beforeLoad: guestLocaleContext,
  loader: ({ context }) => loadStartTermsServerFn({ data: { locale: context.guestLocale } }),
  head: ({ matches }) => guestHead(matches, (messages) => ({ title: messages.Legal?.terms?.title })),
  component: StartTerms,
});

function StartTerms() {
  const { facts, messages } = Route.useLoaderData();
  return (
    <RouteMessages messages={messages}>
      <LegalPage kind="terms" initialFacts={facts} />
    </RouteMessages>
  );
}
