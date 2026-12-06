import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { LegalPage } from "@/components/legal/LegalPage";
import { guestHead, guestLocaleContext } from "../guest/guest-route";

/** The guest facts (site mode, policy) for the first HTML, so the demo notice never waits for JavaScript. */
export const loadStartTermsServerFn = createServerFn({ method: "GET" }).handler(async () => {
  const { getGuestFacts } = await import("@/lib/server/guest-facts");
  return { facts: await getGuestFacts() };
});

export const Route = createFileRoute("/{-$locale}/terms")({
  beforeLoad: guestLocaleContext,
  loader: () => loadStartTermsServerFn(),
  head: ({ matches }) => guestHead(matches, (messages) => ({ title: messages.Legal.terms.title })),
  component: StartTerms,
});

function StartTerms() {
  const { facts } = Route.useLoaderData();
  return <LegalPage kind="terms" initialFacts={facts} />;
}
