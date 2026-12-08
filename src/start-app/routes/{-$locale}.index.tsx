import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { RouteMessages } from "@/components/global/RouteMessages";
import { HomeView } from "@/components/home/HomeView";
import { HomeLoading } from "@/components/loading/RouteLoading";
import type { Locale } from "@/i18n/routing";
import { usePublicMessages } from "@/lib/i18n/use-public-messages";
import type { PublicVilla } from "@/lib/villas";
import { guestLocaleContext, loadStartHomeData, validateGuestLocaleInput } from "../guest/guest-route";

export const loadStartHomeServerFn = createServerFn({ method: "GET" })
  .validator(validateGuestLocaleInput)
  .handler(async ({ data }) => {
    // Dynamic imports keep Convex reads, response helpers and locale dictionaries on the server.
    const [villas, { setResponseHeader, setResponseStatus }, { getRouteScopedMessages }] = await Promise.all([
      import("../villas.server"),
      import("@tanstack/react-start/server"),
      import("@/lib/i18n/messages-loader"),
    ]);
    const result = await loadStartHomeData(data.locale, {
      getCatalog: villas.getStartVillaCatalog,
      isVillaUnavailableError: (error): error is InstanceType<typeof villas.VillaUnavailableError> =>
        error instanceof villas.VillaUnavailableError,
      setResponseHeader,
      setResponseStatus,
    });
    if (result.status !== "ok") return result;
    return {
      status: "ok" as const,
      data: { ...result.data, messages: getRouteScopedMessages(data.locale, "home") },
    };
  });

export const Route = createFileRoute("/{-$locale}/")({
  beforeLoad: guestLocaleContext,
  loader: async ({ context }) => {
    const result = await loadStartHomeServerFn({ data: { locale: context.guestLocale } });
    // The root error boundary renders the retry page; the server already set 503/500.
    if (result.status !== "ok") throw new Error("Villa catalog unavailable.");
    return result.data;
  },
  pendingComponent: HomeLoading,
  component: StartHome,
});

function StartHomeContent({ locale, villas }: { locale: Locale; villas: PublicVilla[] }) {
  return <HomeView locale={locale} messages={usePublicMessages()} villas={villas} />;
}

function StartHome() {
  const { villas, messages } = Route.useLoaderData();
  const { guestLocale } = Route.useRouteContext();
  return (
    <RouteMessages messages={messages}>
      <StartHomeContent locale={guestLocale} villas={villas} />
    </RouteMessages>
  );
}
