import { useEffect, useRef } from "react";

/** The row a link named (`?message=…`, `?stripe=…`) comes into view with the focus on it, once. */
export function useLinkedRow<T extends HTMLElement = HTMLLIElement>(param: "message" | "stripe", id: string) {
  const ref = useRef<T>(null);
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get(param) !== id) return;
    ref.current?.focus({ preventScroll: true });
    ref.current?.scrollIntoView?.({ block: "center" });
  }, [param, id]);
  return ref;
}
