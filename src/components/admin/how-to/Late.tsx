import { useEffect, useState, type ComponentType } from "react";
import { GUIDE_TEXT, useGuideLanguage } from "./guide-text";

/**
 * A window whose code comes when it is wanted. Code that can't load says so here, and leaves the page around it alone.
 * Not React's `lazy`: a Suspense that has shown its fallback holds the window back for 0.3 s, even with the code there.
 */
export function late<Props extends object>(load: () => Promise<{ default: ComponentType<Props> }>) {
  let Loaded: ComponentType<Props> | undefined;
  const get = () => load().then((module) => { Loaded = module.default; });
  function Late({ onFailed, ...props }: Props & { onFailed?: () => void }) {
    const [language] = useGuideLanguage(), [state, setState] = useState<"waits" | "here" | "failed">(Loaded ? "here" : "waits");
    useEffect(() => {
      if (state !== "waits") return;
      let open = true;
      get().then(() => { if (open) setState("here"); }, () => { if (open) { setState("failed"); onFailed?.(); } });
      return () => { open = false; };
    }, [state, onFailed]);
    if (Loaded) return <Loaded {...(props as unknown as Props)} />;
    return state === "failed" ? <p role="alert" lang={language} className="px-4 py-2 text-sm text-destructive">{GUIDE_TEXT.late[language]}</p> : null;
  }
  /** Fetches it before the press. */
  Late.warm = () => { void get().catch(() => undefined); };
  return Late;
}
