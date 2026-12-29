import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { ExperiencesView } from "@/components/experiences/ExperiencesView";
import { RouteMessages } from "@/components/global/RouteMessages";
import type { Locale } from "@/i18n/routing";
import { experiencesSeo } from "@/lib/data/experiences";
import { EXPERIENCE_SERVICE_SLUGS, type ExperienceServicesMap } from "@/lib/data/experience-services";
import { usePublicMessages } from "@/lib/i18n/use-public-messages";
import { guestHead, guestLocaleContext, validateGuestLocaleInput } from "../guest/guest-route";
import { SHARED_ANSWER_HEADER } from "../shared-pages";

export const loadStartExperiencesServerFn = createServerFn({ method: "GET" })
  .validator(validateGuestLocaleInput)
  .handler(async ({ data }) => {
    // Dynamic imports keep server-only Convex reads and the all-locale loader out of browser bundles.
    const [{ readPublicService }, { getRouteScopedMessages }, { setResponseHeader }] = await Promise.all([
      import("@/lib/server/services"),
      import("@/lib/i18n/messages-loader"),
      import("@tanstack/react-start/server"),
    ]);
    const reads = await Promise.all(
      EXPERIENCE_SERVICE_SLUGS.map(async (slug) => ({ slug, read: await readPublicService(slug).catch(() => null) })),
    );
    if (reads.every(({ read }) => read)) setResponseHeader(SHARED_ANSWER_HEADER, "services");
    const services: ExperienceServicesMap = Object.fromEntries(reads.map(({ slug, read }) => [slug, read?.service ?? null]));
    return {
      services,
      messages: getRouteScopedMessages(data.locale, "experiences"),
    };
  });

export const Route = createFileRoute("/{-$locale}/experiences")({
  beforeLoad: guestLocaleContext,
  loader: ({ context }) => loadStartExperiencesServerFn({ data: { locale: context.guestLocale } }),
  head: ({ matches }) => guestHead(matches, (messages) => {
    const seo = experiencesSeo(messages);
    return {
      title: seo.title,
      description: seo.description,
      path: "/experiences",
      social: { title: seo.ogTitle, description: seo.description, image: seo.image },
    };
  }),
  component: StartExperiences,
});

function StartExperiencesContent({ locale, services }: { locale: Locale; services: ExperienceServicesMap }) {
  return <ExperiencesView locale={locale} publicMessages={usePublicMessages()} services={services} />;
}

function StartExperiences() {
  const { messages, services } = Route.useLoaderData();
  const { guestLocale } = Route.useRouteContext();
  return (
    <RouteMessages messages={messages}>
      <StartExperiencesContent locale={guestLocale} services={services} />
    </RouteMessages>
  );
}
