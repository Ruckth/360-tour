"use client";

import type { ReactNode } from "react";
import { Card } from "@/components/ui/card";
import { InfoTip } from "@/components/ui/info-tip";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

export function PanelSpinner({ label }: { label: string }) {
  return (
    <div className="grid place-items-center py-10">
      <Spinner label={label} className="size-5" />
    </div>
  );
}

/** A settings panel. Its explanation sits behind the ⓘ beside the title. */
export function Panel({ title, description, children, grouped = false }: { title: string; description: string; children: ReactNode; grouped?: boolean }) {
  const Surface = grouped ? "section" : Card;
  return (
    <Surface role="region" className={cn("min-w-0", grouped && "grid grid-cols-[minmax(0,1fr)] gap-5")} aria-label={title}>
      <header className={cn("min-w-0", grouped ? "px-1 pt-1" : "border-b border-border px-5 py-4")}>
        <h2 className={cn("flex items-center gap-2 text-foreground", grouped ? "font-serif text-3xl" : "text-base font-semibold")}>
          {title}
          {!grouped ? <InfoTip label={`About ${title.toLowerCase()}`}>{description}</InfoTip> : null}
        </h2>
        {grouped ? <p className="mt-2 text-[13px] leading-5 text-muted-foreground">{description}</p> : null}
      </header>
      <div className={cn("min-w-0", !grouped && "p-5")}>{children}</div>
    </Surface>
  );
}
