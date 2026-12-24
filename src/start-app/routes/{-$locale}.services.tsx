import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { RouteMessages } from "@/components/global/RouteMessages";
import { ServicesView } from "@/components/services/ServicesView";
import { servicesQuery } from "@/lib/services-query";
import { guestHead, guestLocaleContext, guestSearch, validateStartServicesInput } from "../guest/guest-route";
import { SHARED_ANSWER_HEADER } from "../shared-pages";

export const loadStartServicesServerFn = createServerFn({ method: "GET" })
  .validator(validateStartServicesInput)
  .handler(async ({ data }) => {
    // Each read resolves to null on failure or timeout; the view shows the unavailable state.
    const [{ getServiceCatalog }, { getRouteScopedMessages }, { setResponseHeader }] = await Promise.all([
      import("@/lib/server/services"),
      import("@/lib/i18n/messages-loader"),
      import("@tanstack/react-start/server"),
    ]);
    const [directory, result] = await getServiceCatalog(data);
    // Typed searches are too varied to share.
    if (directory && result && !data.query) setResponseHeader(SHARED_ANSWER_HEADER, "services");
    return { directory, result, messages: getRouteScopedMessages(data.locale, "services") };
  });

export const Route = createFileRoute("/{-$locale}/services")({
  validateSearch: guestSearch,
  beforeLoad: guestLocaleContext,
  loaderDeps: ({ search }) => servicesQuery(search),
  loader: ({ context, deps }) => loadStartServicesServerFn({ data: { locale: context.guestLocale, ...deps } }),
  head: ({ matches }) => guestHead(matches, (messages) => ({
    title: messages.ServiceCatalog?.title,
    description: messages.ServiceCatalog?.intro,
  })),
  component: StartServices,
});

function StartServices() {
  const { directory, result, messages } = Route.useLoaderData();
  const { guestLocale } = Route.useRouteContext();
  return (
    <RouteMessages messages={messages}>
      <ServicesView
        locale={guestLocale}
        t={messages.ServiceCatalog}
        query={Route.useLoaderDeps()}
        directory={directory}
        result={result}
      />
    </RouteMessages>
  );
}
