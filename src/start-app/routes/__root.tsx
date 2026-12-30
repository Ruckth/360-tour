import { LINK_CARD } from "@/lib/link-preview";
import { ClerkProvider } from "@clerk/tanstack-react-start";
import {
  createRootRoute,
  HeadContent,
  lazyRouteComponent,
  Outlet,
  Scripts,
  useRouter,
  useRouterState,
  type ErrorComponentProps,
} from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { Suspense, useState, useSyncExternalStore, type ReactNode } from "react";
import { IntlProvider } from "use-intl";
import { Providers } from "@/components/global/Providers";
import { isStaffRoute } from "@/components/admin/customer-visit/steps/hand-over/staff-routes";
import { localizeHref } from "@/i18n/routing";
import { themeInitScript } from "@/lib/theme";
import { isServerFnRpcRequest } from "../guest/room-route";
import { isSecretPath } from "../guest/secret-route";
import {
  loadShellData,
  markShellAnswer,
  shellRequestForPath,
  validateShellInput,
} from "../guest/shell-data";
import { GLOBAL_NOT_FOUND_MESSAGE, withRootNotFoundHead } from "../not-found";
import { preconnectLinks } from "../preconnect";
import { documentLang, pathLocale } from "../request-locale";
import cssUrl from "../start.css?url";

// Its own chunk: guest pages never load it.
const HandOverGate = lazyRouteComponent(() => import("@/components/admin/customer-visit/steps/hand-over/HandOverGate").catch(() => ({ default: NoGate })));
// If the gate can't be fetched, staff pages stay usable, and none shows while this browser is handed to a customer
// (the key is steps/hand-over/lock's). Kept here and small: every page carries it.
const lookAgain = (changed: () => void) => clearInterval.bind(null, setInterval(changed, 500));
const handedOver = () => localStorage.getItem("visitHandOver") !== null;
function NoGate({ children }: { children: ReactNode }) {
  return useSyncExternalStore(lookAgain, handedOver, () => true)
    ? <button type="button" className="min-h-11 p-4" onClick={() => location.reload()}>Reload to continue</button>
    : children;
}
const LazyPublicSiteShell = lazyRouteComponent(() => import("@/components/global/SiteShell"), "PublicSiteShell");
// Guest pages: start fetching the shell chunk as soon as the entry runs, not when React first renders it,
// so the header, footer and chat button hydrate as early as they did when the shell was in the entry chunk.
// Staff pages: the same for the gate in front of them.
if (typeof window !== "undefined") void readyFrame(window.location.pathname);

/** Fetches what the root draws around the page at this address. */
function readyFrame(pathname: string) {
  const shell = shellRequestForPath(pathname);
  if (shell.guest || shell.auth) return LazyPublicSiteShell.preload?.();
  return isStaffRoute(pathname) ? HandOverGate.preload?.() : undefined;
}

const loadShell = createServerFn({ method: "GET" })
  .validator(validateShellInput)
  .handler(async ({ data }) => {
    if (!data.guest && !data.auth) {
      return loadShellData(data, {
        getCookie: () => undefined,
        getSharedGuestMessages: () => ({}),
        getResortName: () => "",
        siteUrl: () => "",
      });
    }
    const [content, { siteUrl }, { getCookie, getRequest, setResponseHeader }, { contact, current }] = await Promise.all([
      import("@/lib/i18n/server-content"),
      import("@/lib/site-url"),
      import("@tanstack/react-start/server"),
      import("@/lib/server/contact-facts").then((facts) => facts.getContactFacts()),
    ]);
    // Only sign-in pages read the visitor's cookie. In a document the page's own loader decides (shared-pages.ts).
    // Without current contact details the answer is not kept.
    markShellAnswer(data, current, isServerFnRpcRequest(getRequest()), setResponseHeader);
    return {
      ...loadShellData(data, {
        getCookie,
        getSharedGuestMessages: content.getSharedGuestMessages,
        getResortName: (locale) => content.getLocalizedResort(locale).name,
        siteUrl,
      }),
      contact,
    };
  });

export const Route = createRootRoute({
  loader: async ({ location }) => {
    const shell = shellRequestForPath(location.pathname);
    // Ready before the first render. Otherwise a server's first page is sent as an empty frame with its
    // content after it and no hero preload, and that weaker copy could be the one kept (shared-pages.ts).
    const [data] = await Promise.all([loadShell({ data: shell }), readyFrame(location.pathname)]);
    return data;
  },
  head: ({ loaderData, match }) => {
    const seo = loaderData?.messages.SEO;
    const photo = loaderData?.site ? new URL(LINK_CARD, loaderData.site).href : undefined;
    return {
      meta: withRootNotFoundHead([
        { charSet: "utf-8" }, { name: "viewport", content: "width=device-width, initial-scale=1" },
        ...(seo ? [
          { title: seo.rootTitle }, { name: "description", content: seo.rootDescription },
          { property: "og:type", content: "website" }, { property: "og:site_name", content: loaderData?.resort },
          { property: "og:title", content: seo.rootOgTitle }, { property: "og:description", content: seo.rootDescription },
          { property: "og:image", content: photo }, { name: "twitter:card", content: "summary_large_image" },
          { name: "twitter:title", content: seo.rootOgTitle }, { name: "twitter:description", content: seo.rootDescription },
          { name: "twitter:image", content: photo },
        ] : []),
      ], match),
      links: [
        ...preconnectLinks({ convexUrl: import.meta.env.VITE_CONVEX_URL, clerkKey: import.meta.env.VITE_CLERK_PUBLISHABLE_KEY }),
        { rel: "stylesheet", href: cssUrl },
        { rel: "icon", href: "/favicon.ico", sizes: "256x256" },
        { rel: "icon", href: "/icon.png", type: "image/png", sizes: "512x512" },
      ],
    };
  },
  component: Site,
  shellComponent: Document,
  notFoundComponent: GlobalNotFound,
  errorComponent: RootError,
});

/** Next's default not-found copy (`404` / "This page could not be found."), plus recovery links. */
function GlobalNotFound() {
  const data = Route.useLoaderData();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const locale = data?.locale ?? pathLocale(pathname);
  const backHomeLabel = data?.messages?.Villa?.backHome ?? "Back to Home";
  const villasLabel = data?.messages?.Nav?.villas ?? "Villas";

  return (
    <main className="flex min-h-[60vh] flex-col items-center justify-center px-5 py-24 text-center">
      <div className="flex items-center">
        <h1 className="mr-5 border-r border-foreground/30 pr-6 text-2xl font-medium leading-[49px]">404</h1>
        <h2 className="text-sm font-normal leading-[49px]">{GLOBAL_NOT_FOUND_MESSAGE}</h2>
      </div>
      <div className="mt-6 flex flex-wrap items-center justify-center gap-4">
        <a
          href={localizeHref("/", locale)}
          className="inline-flex items-center justify-center rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition hover:bg-primary/90"
        >
          {backHomeLabel}
        </a>
        <a
          href={localizeHref("/#villas", locale)}
          className="text-sm font-medium text-primary hover:underline"
        >
          {villasLabel}
        </a>
      </div>
    </main>
  );
}

function RootError({ reset }: ErrorComponentProps) {
  const router = useRouter();
  const data = Route.useLoaderData();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const [retrying, setRetrying] = useState(false);
  const locale = data?.locale ?? pathLocale(pathname);
  const heading = data?.messages?.Villa?.pageUnavailableTitle ?? "Page temporarily unavailable";
  const detail = data?.messages?.Villa?.pageUnavailableDetail ?? "Please try again.";
  const retryLabel = data?.messages?.Villa?.tryAgain ?? "Try again";
  const backHomeLabel = data?.messages?.Villa?.backHome ?? "Back to Home";

  async function handleRetry() {
    if (retrying) return;
    setRetrying(true);
    try {
      reset();
      await router.invalidate();
    } finally {
      setRetrying(false);
    }
  }

  return (
    <main role="alert" className="flex min-h-[60vh] flex-col items-center justify-center px-5 py-24 text-center">
      <div className="max-w-md">
        <h1 className="text-2xl font-bold text-foreground">{heading}</h1>
        <p className="mt-3 text-sm leading-relaxed text-muted-foreground">{detail}</p>
        <div className="mt-6 flex flex-wrap items-center justify-center gap-4">
          <button
            type="button"
            disabled={retrying}
            onClick={() => void handleRetry()}
            className="inline-flex items-center justify-center rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition hover:bg-primary/90 disabled:opacity-60"
          >
            {retryLabel}
          </button>
          <a
            href={localizeHref("/", locale)}
            className="text-sm font-medium text-primary hover:underline"
          >
            {backHomeLabel}
          </a>
        </div>
      </div>
    </main>
  );
}

function Site() {
  const { locale, messages, publicShell, contact } = Route.useLoaderData();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const convexUrl = import.meta.env.VITE_CONVEX_URL;
  if (!convexUrl) throw new Error("VITE_CONVEX_URL is required");
  // By the matched route, so no spelling of an address gets past the lock.
  const staff = useRouterState({ select: (state) => state.matches.some((match) => isStaffRoute(match.routeId)) });
  const page = publicShell ? (
    <Suspense fallback={null}>
      <LazyPublicSiteShell contact={contact}><Outlet /></LazyPublicSiteShell>
    </Suspense>
  ) : pathname.startsWith("/admin") ? (
    <div className="min-h-dvh bg-background text-foreground"><Outlet /></div>
  ) : (
    <Outlet />
  );
  const content = staff ? <Suspense fallback={null}><HandOverGate>{page}</HandOverGate></Suspense> : page;
  return (
    <IntlProvider locale={locale} messages={messages} timeZone="Asia/Bangkok">
      <ClerkProvider publishableKey={import.meta.env.VITE_CLERK_PUBLISHABLE_KEY}>
        <Providers convexUrl={convexUrl}>
          {content}
        </Providers>
      </ClerkProvider>
    </IntlProvider>
  );
}

function Document({ children }: { children: ReactNode }) {
  const data = Route.useLoaderData();
  // The response headers cover a secret-link page loaded directly. These cover one reached by client
  // navigation: from the moment it renders, nothing it requests carries a referrer.
  const secret = useRouterState({ select: (state) => isSecretPath(state.location.pathname) });
  const lang = useRouterState({ select: (state) => documentLang(state.matches, data?.locale) });
  return (
    <html lang={lang} suppressHydrationWarning data-scroll-behavior="smooth">
      <head>
        {secret && <meta name="referrer" content="no-referrer" />}
        {secret && <meta name="robots" content="noindex, nofollow" />}
        {/* nosemgrep: raw-html-sink -- themeInitScript is a build-time constant */}
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
        {/* nosemgrep: raw-html-sink -- JSON with "<" escaped, so it cannot close the script */}
        {data?.site && data.resort && <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify({
          "@context": "https://schema.org", "@type": "WebSite", name: data.resort, url: data.site,
        }).replace(/</g, "\\u003c") }} />}
        <HeadContent />
      </head>
      <body>{children}<Scripts /></body>
    </html>
  );
}
