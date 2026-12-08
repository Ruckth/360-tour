import { createFileRoute } from "@tanstack/react-router";
import { ExperiencesView } from "@/components/experiences/ExperiencesView";
import { RouteMessages } from "@/components/global/RouteMessages";
import type { Locale } from "@/i18n/routing";
import { experiencesSeo } from "@/lib/data/experiences";
import { usePublicMessages } from "@/lib/i18n/use-public-messages";
import { guestHead, guestLocaleContext } from "../guest/guest-route";
import { loadRouteMessagesServerFn } from "../guest/route-messages";

export const Route = createFileRoute("/{-$locale}/experiences")({
  beforeLoad: guestLocaleContext,
  loader: ({ context }) =>
    loadRouteMessagesServerFn({ data: { locale: context.guestLocale, group: "experiences" } }),
  head: ({ matches }) => guestHead(matches, (messages) => {
    const seo = experiencesSeo(messages);
    return {
      title: seo.title,
      description: seo.description,
      social: { title: seo.ogTitle, description: seo.description, image: seo.image },
    };
  }),
  component: StartExperiences,
});

function StartExperiencesContent({ locale }: { locale: Locale }) {
  return <ExperiencesView locale={locale} publicMessages={usePublicMessages()} />;
}

function StartExperiences() {
  const { messages } = Route.useLoaderData();
  const { guestLocale } = Route.useRouteContext();
  return (
    <RouteMessages messages={messages}>
      <StartExperiencesContent locale={guestLocale} />
    </RouteMessages>
  );
}
