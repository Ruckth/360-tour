import { MoreHorizontal } from "lucide-react";
import { lazy, Suspense } from "react";
import { buttonVariants } from "@/components/ui/button";
import type { MoreMenuProps } from "../../components/ui/more-menu";
import { cn } from "@/lib/utils";

const Real = lazy(() => import("../../components/ui/more-menu").then((module) => ({ default: module.MoreMenu })));
/** The app's own ⋯ menu a moment after the first screen, its dots until then: the menu's code is a tenth of a guide. */
export function MoreMenu(props: MoreMenuProps) {
  const dots = props.items.every((item) => item.hidden) ? null
    : <span aria-hidden className={cn(buttonVariants({ variant: "ghost", size: "icon" }), "size-11", props.className)}><MoreHorizontal className="size-5" /></span>;
  return <Suspense fallback={dots}><Real {...props} /></Suspense>;
}
