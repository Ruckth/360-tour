import type { ReactNode } from "react";
import { Disclosure } from "@/components/ui/disclosure";

/** Server names and raw reasons, for the person who looks after the website. Closed; the words above it say what is wrong. */
export function TechnicalDetails({ children }: { children: ReactNode }) {
  return (
    <Disclosure label={<span className="text-xs font-normal text-muted-foreground">Technical details</span>}>
      <div className="break-words text-xs text-muted-foreground [overflow-wrap:anywhere]">{children}</div>
    </Disclosure>
  );
}
