import { Minus, Plus } from "lucide-react";
import { useId } from "react";

/** What a person's first list gives and takes compared with today, read before it is saved. Spans, so it also fits in a question. */
export default function WhatChanges({ name, gains, loses }: { name: string; gains: readonly string[]; loses: readonly string[] }) {
  return (
    <span className="grid min-w-0 gap-3 text-sm">
      {gains.length ? <Lines title={`${name} gets`} icon={Plus} lines={gains} /> : null}
      {loses.length ? <Lines title={`${name} loses`} icon={Minus} lines={loses} /> : <span className="block font-medium text-foreground">{name} loses nothing they can do today.</span>}
    </span>
  );
}

function Lines({ title, icon: Icon, lines }: { title: string; icon: typeof Plus; lines: readonly string[] }) {
  const id = useId();
  return (
    <span className="grid min-w-0 gap-1">
      <span id={id} className="text-xs font-semibold text-foreground">{title}</span>
      <span role="list" aria-labelledby={id} className="grid min-w-0 gap-1">
        {lines.map((line) => <span key={line} role="listitem" className="flex min-w-0 items-start gap-2 text-muted-foreground"><Icon aria-hidden className="mt-0.5 size-4 shrink-0" /><span className="min-w-0 [overflow-wrap:anywhere]">{line}</span></span>)}
      </span>
    </span>
  );
}
