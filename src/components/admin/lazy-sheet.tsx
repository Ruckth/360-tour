import { useEffect, useRef, useState, type ComponentType, type ReactElement } from "react";
import { useTranslations } from "use-intl";
import { EditorSheet } from "@/components/admin/marketing/MarketingBits";
import { Button } from "@/components/ui/button";
import { SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";

type Closable = { onClose: () => void; onCloseAutoFocus?: (event: Event) => void };

export type LazySheet<P> = ((props: P) => ReactElement) & { preload: () => Promise<void> };

/**
 * A sheet whose code arrives when it is first wanted. Once fetched (the usual case: the page warms its sheets up, or
 * calls `preload` on hover, focus and touch) it renders in the same commit as the tap that opened it, so its own focus
 * rules work as before. Until then a sheet frame stands in at once, with the same ways out; a failed load says so and
 * offers Retry. The frame is open for as long as this is drawn: draw it only while the sheet should show.
 */
export function lazySheet<P extends Closable>(load: () => Promise<ComponentType<P>>): LazySheet<P> {
  let loaded: ComponentType<P> | null = null;
  let loading: Promise<ComponentType<P>> | null = null;
  const fetch = () => (loading ??= load().then(
    (component) => (loaded = component),
    (error: unknown) => {
      loading = null;
      throw error;
    },
  ));

  function Sheet(props: P) {
    const [ready, setReady] = useState<{ Component: ComponentType<P> } | null>(() => (loaded ? { Component: loaded } : null));
    const [attempt, setAttempt] = useState(0);
    const [failed, setFailed] = useState(false);
    // What opened the sheet, read before the frame takes focus. The loaded sheet's own focus return would point at the
    // frame, which is gone by then, so the frame case hands focus back itself.
    const [opener] = useState(() => (loaded || typeof document === "undefined" ? null : document.activeElement as HTMLElement | null));
    useEffect(() => {
      if (ready) return;
      let live = true;
      fetch().then(
        (Component) => { if (live) setReady({ Component }); },
        () => { if (live) setFailed(true); },
      );
      return () => { live = false; };
    }, [ready, attempt]);
    useEffect(() => () => {
      if (!opener) return;
      // After the sheet's own focus return: only when that left focus nowhere.
      setTimeout(() => {
        if (opener.isConnected && (!document.activeElement || document.activeElement === document.body)) opener.focus();
      }, 0);
    }, [opener]);
    if (ready) return <ready.Component {...props} />;
    return (
      <PendingSheet
        failed={failed}
        retried={attempt > 0}
        onRetry={() => { setFailed(false); setAttempt((n) => n + 1); }}
        onClose={props.onClose}
        onCloseAutoFocus={props.onCloseAutoFocus}
      />
    );
  }
  // Never rejects: a failed warm-up is tried again when the sheet opens.
  Sheet.preload = () => fetch().then(() => undefined, () => undefined);
  return Sheet;
}

function PendingSheet({ failed, retried, onRetry, onClose, onCloseAutoFocus }: Closable & { failed: boolean; retried: boolean; onRetry: () => void }) {
  const t = useTranslations("Commerce.stock.sheet");
  /** Closed by the person, not replaced by the loaded sheet. */
  const closed = useRef(false);
  return (
    <EditorSheet
      open
      onClose={() => { closed.current = true; onClose(); }}
      onCloseAutoFocus={(event) => {
        // Replaced, not closed: focus belongs to the sheet that just arrived.
        if (!closed.current) event.preventDefault();
        else onCloseAutoFocus?.(event);
      }}
      header={<><SheetTitle>{t(failed ? "failedTitle" : "loading")}</SheetTitle><SheetDescription className="sr-only">{t(failed ? "failed" : "loading")}</SheetDescription></>}
    >
      <div className="grid flex-1 content-center justify-items-center gap-3 p-6 text-center">
        {failed ? (
          <>
            <p role="alert" className="text-sm text-muted-foreground">{t("failed")}</p>
            <Button type="button" className="min-h-11" onClick={onRetry}>{t("retry")}</Button>
            {/* A browser may keep a failed download for the life of the page. */}
            {retried ? <Button type="button" variant="outline" className="min-h-11" onClick={() => window.location.reload()}>{t("reload")}</Button> : null}
          </>
        ) : <Spinner aria-hidden className="size-6" />}
      </div>
    </EditorSheet>
  );
}
