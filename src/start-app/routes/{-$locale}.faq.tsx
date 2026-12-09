import { createFileRoute, notFound } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import type { GuestPolicy } from "convex/shared/guestPolicy";
import { FaqView } from "@/components/faq/FaqView";
import { RouteMessages } from "@/components/global/RouteMessages";
import { localizeHref, type Locale } from "@/i18n/routing";
import type { PublicPayMethod } from "@/lib/booking/guest-switches";
import type { ShellMessages } from "@/lib/i18n/route-messages";
import { guestHead, guestLocaleContext, validateGuestLocaleInput } from "../guest/guest-route";
import { isRouteNotFound, NOINDEX_META } from "../not-found";

export type StartFaqLoaderData = {
  locale: Locale;
  canonicalUrl: string;
  policy: GuestPolicy;
  allInRates: boolean;
  paymentMethods: readonly PublicPayMethod[];
  messages: ShellMessages;
};

export type StartFaqServerResult =
  | { status: "ok"; data: StartFaqLoaderData }
  | { status: "not_found" };

type FaqServerDeps = {
  getPublicProfile: () => Promise<{
    guestFaq: boolean;
    guestPolicy: GuestPolicy;
    allInRates: boolean;
  } | null>;
  getPublicSwitches: () => Promise<{
    paymentMethods: readonly PublicPayMethod[];
  } | null>;
  getFaqMessages: (locale: Locale) => ShellMessages;
  siteUrl: () => string;
  isRpcRequest: () => boolean;
  setResponseStatus: (status: number, statusText?: string) => void;
  setResponseHeader: (name: string, value: string) => void;
};

/**
 * Loads the localized FAQ route when the `guestFaq` switch is on.
 * Fails closed to 404 + `noindex` + `no-store` whenever `guestFaq` is off or Settings cannot be read,
 * so unpublished FAQ content is never publicly exposed.
 */
export async function loadStartFaqData(
  locale: Locale,
  deps: FaqServerDeps,
): Promise<StartFaqServerResult> {
  const profile = await deps.getPublicProfile().catch(() => null);
  if (!profile?.guestFaq) {
    deps.setResponseHeader("Cache-Control", "no-store");
    deps.setResponseHeader("X-Robots-Tag", "noindex");
    if (!deps.isRpcRequest()) {
      deps.setResponseStatus(404, "Not Found");
    }
    return { status: "not_found" };
  }

  const switches = await deps.getPublicSwitches().catch(() => null);
  const origin = deps.siteUrl().replace(/\/+$/, "");
  return {
    status: "ok",
    data: {
      locale,
      canonicalUrl: `${origin}${localizeHref("/faq", locale)}`,
      policy: profile.guestPolicy,
      allInRates: profile.allInRates,
      paymentMethods: switches?.paymentMethods ?? [],
      messages: deps.getFaqMessages(locale),
    },
  };
}

export const loadStartFaqServerFn = createServerFn({ method: "GET" })
  .validator(validateGuestLocaleInput)
  .handler(async ({ data }): Promise<StartFaqServerResult> => {
    const [
      { api },
      { readConvex },
      { getRouteScopedMessages },
      { siteUrl },
      { isServerFnRpcRequest },
      { getRequest, setResponseHeader, setResponseStatus },
    ] = await Promise.all([
      import("convex/_generated/api"),
      import("@/lib/server/convex-read"),
      import("@/lib/i18n/messages-loader"),
      import("@/lib/site-url"),
      import("../guest/room-route"),
      import("@tanstack/react-start/server"),
    ]);

    return loadStartFaqData(data.locale, {
      getPublicProfile: () =>
        readConvex((client) => client.query(api.settings.settings.publicProfile, {})),
      getPublicSwitches: () =>
        readConvex((client) => client.query(api.settings.guestPayments.publicSwitches, {})),
      getFaqMessages: (locale) => getRouteScopedMessages(locale, "faq"),
      siteUrl,
      isRpcRequest: () => isServerFnRpcRequest(getRequest()),
      setResponseStatus,
      setResponseHeader,
    });
  });

export const Route = createFileRoute("/{-$locale}/faq")({
  beforeLoad: guestLocaleContext,
  loader: async ({ context }) => {
    const result = await loadStartFaqServerFn({ data: { locale: context.guestLocale } });
    if (result.status !== "ok") {
      throw notFound();
    }
    return result.data;
  },
  head: ({ matches, loaderData, match }) => {
    if (isRouteNotFound(match) || !loaderData) {
      return { meta: [NOINDEX_META] };
    }
    const base = guestHead(matches, (messages) => ({
      title: messages.Faq?.pageTitle,
      description: messages.Faq?.metaDescription,
    }));
    return {
      ...base,
      links: [{ rel: "canonical" as const, href: loaderData.canonicalUrl }],
    };
  },
  component: StartFaq,
});

function StartFaq() {
  const { messages, policy, allInRates, paymentMethods } = Route.useLoaderData();
  return (
    <RouteMessages messages={messages}>
      <FaqView
        initialPolicy={policy}
        initialAllInRates={allInRates}
        initialPaymentMethods={paymentMethods}
      />
    </RouteMessages>
  );
}
