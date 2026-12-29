import { ClientOnly, useHydrated } from "@tanstack/react-router";
import Link from "@/platform/link";
import { MessageCircle } from "lucide-react";
import { ChatContextProvider, useChatPageContext } from "@/components/chat/ChatContext";
import { SiteFooter } from "@/components/global/SiteFooter";
import { SiteHeader } from "@/components/global/SiteHeader";
import { ResortContactProvider, useResortContact } from "@/components/global/ResortContact";
import type { ContactSettings } from "@/lib/contact/resort-contact";
import { stripLocalePrefix } from "@/i18n/routing";
import { usesFloatingChatOnMobile } from "@/lib/chat/navigation";
import { loadAIChatWidget, preloadAIChatWidget } from "@/lib/chat/preload";
import { useChatHref } from "@/lib/chat/use-chat-href";
import { resort } from "@/lib/data/resort-config";
import { registerGuestBottomControl } from "@/lib/guest-bottom-inset";
import { rememberPageLocale } from "@/start-app/locale-memory";
import { useTranslations } from "use-intl";
import { usePathname } from "@/platform/navigation";
import { lazy, Suspense, useEffect, useId, useRef, useState, type ComponentProps, type ReactNode } from "react";

const LazyAIChatWidgetContent = lazy(() => loadAIChatWidget().then((component) => ({ default: component })));

function LazyAIChatWidget(props: ComponentProps<typeof LazyAIChatWidgetContent>) {
  return (
    <ClientOnly fallback={null}>
      <Suspense fallback={null}>
        <LazyAIChatWidgetContent {...props} />
      </Suspense>
    </ClientOnly>
  );
}


/**
 * Public chat entry point. The heavy chat widget loads ONLY on launcher intent:
 * - hover / focus / touch prefetches the chunk (no render);
 * - click / Enter / Space mounts the widget and opens it.
 *
 * Until then a real, keyboard-operable launcher is shown: a desktop <button> (opens the overlay)
 * and a mobile <a href> to the localized /chat page carrying property context — the <a> works
 * with no JS and before the widget loads. Programmatic opens from other components still work:
 * they dispatch `open-concierge-chat`, which mounts the widget with `initialOpen`.
 */
function IntentionalChatWidget() {
  const hydrated = useHydrated();
  const t = useTranslations("Chat");
  const pathname = usePathname();
  const chatContext = useChatPageContext();
  const propertySlug = chatContext?.context.propertySlug;
  const launcherDescriptionId = useId();
  const contact = useResortContact();

  const [activated, setActivated] = useState(false);
  const mobileLauncherRef = useRef<HTMLDivElement>(null);
  const desktopLauncherRef = useRef<HTMLButtonElement>(null);

  const chatHref = useChatHref(propertySlug);
  const showMobileTrigger = usesFloatingChatOnMobile(pathname);

  useEffect(() => {
    if (activated) return;
    const cleanups: (() => void)[] = [];
    if (mobileLauncherRef.current && showMobileTrigger) {
      cleanups.push(
        registerGuestBottomControl("chat-launcher-mobile", mobileLauncherRef.current, {
          fallbackPx: 88,
          checkHorizontalOverlap: true,
        }),
      );
    }
    if (desktopLauncherRef.current) {
      cleanups.push(
        registerGuestBottomControl("chat-launcher-desktop", desktopLauncherRef.current, {
          fallbackPx: 88,
          checkHorizontalOverlap: true,
        }),
      );
    }
    return () => {
      for (const cleanup of cleanups) cleanup();
    };
  }, [activated, showMobileTrigger]);

  function open() {
    setActivated(true);
  }

  // Programmatic opens from other components (villa pages, booking CTAs) activate the widget.
  useEffect(() => {
    if (activated) return;
    function onOpen() {
      setActivated(true);
    }
    window.addEventListener("open-concierge-chat", onOpen);
    return () => window.removeEventListener("open-concierge-chat", onOpen);
  }, [activated]);

  if (activated) {
    return (
      // The widget opens itself and moves focus into the overlay once mounted.
      <LazyAIChatWidget
        initialOpen
        contactEmail={contact.email}
        whatsappNumber={contact.whatsapp}
        lineId={contact.lineId}
        lineUrl={contact.lineUrl}
        lineQrImage={contact.lineQrImage}
      />
    );
  }

  return (
    <>
      <span id={launcherDescriptionId} hidden>{resort.name}</span>
      {/* Use the in-page actions on home, room and booking pages. */}
      {showMobileTrigger ? (
        <div
          ref={mobileLauncherRef}
          className="fixed bottom-[calc(1.25rem+env(safe-area-inset-bottom,0px))] right-5 z-50 flex md:hidden"
        >
          <Link
            href={chatHref}
            data-testid="chat-launcher-link"
            className="flex h-14 w-14 items-center justify-center rounded-full bg-gold text-navy shadow-2xl shadow-black/20 transition hover:scale-105"
            aria-label={t("open")}
            aria-describedby={launcherDescriptionId}
          >
            <MessageCircle className="h-6 w-6" />
          </Link>
        </div>
      ) : null}
      {/* Desktop: a real button that loads + opens the overlay on activation. */}
      <button
        ref={desktopLauncherRef}
        type="button"
        data-testid="chat-launcher-button"
        disabled={!hydrated}
        onClick={open}
        onPointerEnter={preloadAIChatWidget}
        onFocus={preloadAIChatWidget}
        onTouchStart={preloadAIChatWidget}
        aria-label={t("open")}
        aria-describedby={launcherDescriptionId}
        aria-haspopup="dialog"
        className="fixed bottom-[calc(1.25rem+env(safe-area-inset-bottom,0px))] right-5 z-50 hidden h-14 w-14 items-center justify-center rounded-full bg-gold text-navy shadow-2xl shadow-black/20 transition hover:scale-105 md:flex"
      >
        <MessageCircle className="h-6 w-6" />
      </button>
    </>
  );
}

/**
 * Header, footer and chat launcher for public guest and auth pages.
 * Lazy-loaded from `__root.tsx` so admin and display routes never pull guest chrome into their entry chunk.
 */
export function PublicSiteShell({ children, contact }: { children: ReactNode; contact?: ContactSettings | null }) {
  const pathname = usePathname();
  const normalizedPath = stripLocalePrefix(pathname);
  useEffect(() => rememberPageLocale(pathname), [pathname]);

  const page = normalizedPath === "/chat" ? (
    <div className="min-h-[100dvh] overflow-hidden bg-background text-foreground">
      <main tabIndex={-1} className="min-h-[100dvh]">{children}</main>
    </div>
  ) : (
    <div className="flex min-h-screen flex-col bg-background text-foreground">
      <SiteHeader />
      <ChatContextProvider>
        <main tabIndex={-1} className="flex-1">{children}</main>
        <SiteFooter />
        <IntentionalChatWidget />
      </ChatContextProvider>
    </div>
  );
  return <ResortContactProvider initial={contact}>{page}</ResortContactProvider>;
}
