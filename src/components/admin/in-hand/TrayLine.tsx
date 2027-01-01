import type { ComponentProps } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export const LINE = "h-auto min-h-11 w-full justify-start rounded-lg border-0 px-2.5 py-1.5 text-start text-sm font-normal whitespace-normal";
/** One thing to do in an open tray, in plain words. */
export function TrayLine({ className, ...props }: ComponentProps<typeof Button>) {
  return <Button variant="ghost" className={cn(LINE, className)} {...props} />;
}
