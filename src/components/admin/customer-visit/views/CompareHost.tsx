import { Maximize2 } from "lucide-react";
import { Suspense, useEffect, useEffectEvent } from "react";
import { Button } from "@/components/ui/button";
import type { CustomerPermission } from "convex/shared/customerPermissions";
import type { VisitCardProps } from "../types";
import { isLocked } from "../locked";
import { useCompareUrl } from "./compare-url";
import { lazyPart } from "../load/lazy-part";

const ComparePanel = lazyPart(() => import("./ComparePanel"));

const WORDS = { nums: "numbers", scan: "muscle", lab: "blood test", cmp: "photos", files: "form answers" } as const;

/** The switches that open at least one kind of comparison (ComparePanel says which). */
const COMPARES: readonly CustomerPermission[] = ["photoSee", "healthSee", "treat", "care", "forms"];

/**
 * The full-screen Compare of the Visit tab, mounted once by the tab: `?compare=` opens it and the C key does,
 * from anywhere on the page. A card only has the button.
 */
export function CompareHost(props: Pick<VisitCardProps, "visit" | "customerId" | "permissions">) {
  const { param, open, close } = useCompareUrl();
  const { customerId, permissions } = props;
  // "file" is the photo compare a file viewer opened; it draws itself.
  const shown = !!customerId && !!param && param !== "file";
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.repeat || event.ctrlKey || event.metaKey || event.altKey || event.key.toLowerCase() !== "c" || param || isLocked() || !customerId || !COMPARES.some((item) => permissions.includes(item))) return;
    if ((event.target as Element | null)?.closest("input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='dialog']")) return;
    event.preventDefault();
    open("all");
  });
  useEffect(() => {
    const listen = (event: KeyboardEvent) => onKey(event);
    document.addEventListener("keydown", listen);
    return () => document.removeEventListener("keydown", listen);
  }, []);
  return shown ? <Suspense fallback={null}><ComparePanel key={customerId} {...props} card={param} onClose={close} permissions={permissions} /></Suspense> : null;
}

export function CompareButton({ card }: { card: keyof typeof WORDS }) {
  const { open } = useCompareUrl();
  return (
    <Button type="button" size="sm" variant="ghost" data-compare={card} aria-label={`Full screen: ${WORDS[card]}`} onClick={() => open(card)}>
      <Maximize2 aria-hidden className="size-4" />Full screen
    </Button>
  );
}

export default CompareHost;
