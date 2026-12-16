import { createFileRoute, Outlet, useRouter, useRouterState } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { useCallback } from "react";
import { IntlProvider } from "use-intl";
import { PartnerShell } from "@/components/partners/PartnerShell";
import type { PartnerLocale } from "@/components/partners/partner-locale";
import { isSecretPath } from "../guest/secret-route";

/**
 * The partner portal, outside the guest locales (Thai first, chosen by the partner). The
 * dictionary comes from the server like the admin's commerce copy. The join page (a secret link) only
 * hands its token to the portal, so it skips the shell.
 */
const loadPartnerLayout = createServerFn({ method: "GET" }).handler(async () => {
  const [{ getCookie, setResponseHeader }, { loadPartnerLayoutData }] = await Promise.all([
    import("@tanstack/react-start/server"),
    import("../partners/partner-layout.server"),
  ]);
  setResponseHeader("Cache-Control", "private, no-store");
  return loadPartnerLayoutData(getCookie);
});

export const Route = createFileRoute("/partners")({
  loader: () => loadPartnerLayout(),
  // The language changes only by the switch, which reloads it.
  staleTime: Infinity,
  head: ({ loaderData }) => ({
    meta: [{ title: loaderData?.messages.Partners.shell.pageTitle }, { name: "robots", content: "noindex, nofollow" }],
  }),
  component: PartnersLayout,
});

function PartnersLayout() {
  const { locale, lang, messages } = Route.useLoaderData();
  const router = useRouter();
  const joining = useRouterState({ select: (state) => isSecretPath(state.location.pathname) });
  const onLocaleChange = useCallback((next: PartnerLocale) => {
    if (next !== locale) void router.invalidate();
  }, [locale, router]);
  return (
    <IntlProvider locale={lang} messages={messages} timeZone="Asia/Bangkok">
      {joining ? <Outlet /> : <PartnerShell locale={locale} onLocaleChange={onLocaleChange}><Outlet /></PartnerShell>}
    </IntlProvider>
  );
}
