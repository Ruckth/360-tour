import { ChevronDown, ChevronUp } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { StickyActionBar } from "@/components/ui/sticky-action-bar";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";

/** The small pieces the Activities and Forms tabs share. */

/** A compact dropdown inside a row. */
export const selectClass = "w-auto max-w-full pointer-coarse:min-h-11";

export default function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <Card role="group" aria-label={title} className="grid min-w-0 content-start gap-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-base font-semibold">{title}</h3>
        {action}
      </div>
      {children}
    </Card>
  );
}

export function SwitchRow({ label, note, checked, onChange }: {
  label: string; note?: string; checked: boolean; onChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="min-w-0 text-sm">
        {label}
        {note && <span className="block text-xs text-muted-foreground">{note}</span>}
      </span>
      <Switch aria-label={label} checked={checked} onCheckedChange={onChange} />
    </div>
  );
}

/** Small buttons that are on or off, e.g. the services of an activity. */
export function Chips<T extends string>({ label, options, selected, onToggle }: {
  label: string; options: readonly { value: T; label: string; note?: string; disabled?: boolean }[]; selected: readonly T[]; onToggle: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-2">
      {options.map(option => {
        const on = selected.includes(option.value);
        return (
          <Button key={option.value} type="button" size="sm" variant={on ? "default" : "outline"} aria-pressed={on} disabled={option.disabled}
            onClick={() => onToggle(option.value)} className="h-auto min-h-9 whitespace-normal">
            {option.label}{option.note && <span className="font-normal opacity-70">{option.note}</span>}
          </Button>
        );
      })}
    </div>
  );
}

export function MoveButtons({ name, first, last, onMove }: { name: string; first: boolean; last: boolean; onMove: (by: -1 | 1) => void }) {
  return (
    <>
      <Button type="button" size="icon" variant="ghost" disabled={first} aria-label={`Move ${name} up`} onClick={() => onMove(-1)}><ChevronUp aria-hidden className="size-4" /></Button>
      <Button type="button" size="icon" variant="ghost" disabled={last} aria-label={`Move ${name} down`} onClick={() => onMove(1)}><ChevronDown aria-hidden className="size-4" /></Button>
    </>
  );
}

export function moved<T>(list: readonly T[], index: number, by: -1 | 1): T[] {
  const next = [...list];
  const [item] = next.splice(index, 1);
  next.splice(index + by, 0, item);
  return next;
}

/** The list beside the editor: a row of buttons on a phone, a column from large screens. */
export function ItemList({ label, items, selected, onSelect, children }: {
  label: string; items: readonly { key: string; name: string; note: string }[]; selected: string | null; onSelect: (key: string) => void; children?: ReactNode;
}) {
  return (
    <div className="grid content-start gap-2">
      <div role="group" aria-label={label} className="flex flex-wrap gap-2 lg:flex-col">
        {items.map(item => (
          <button key={item.key} type="button" aria-pressed={item.key === selected} onClick={() => onSelect(item.key)}
            className={cn("grid min-h-11 min-w-0 gap-0.5 rounded-lg border px-3 py-1.5 text-left focus-visible:outline-2 focus-visible:outline-ring lg:w-full",
              item.key === selected ? "border-foreground bg-muted" : "border-border hover:bg-muted")}>
            <span className="text-sm font-semibold [overflow-wrap:anywhere]">{item.name}</span>
            <span className="text-xs text-muted-foreground">{item.note}</span>
          </button>
        ))}
      </div>
      {children}
    </div>
  );
}

/**
 * The editor's own copy of a saved item. It follows the server while nothing was changed; after that it
 * keeps what was typed, and saving an older copy is refused.
 */
export function useDraft<T>(server: T, revision: number) {
  const [state, setState] = useState({ revision, base: server, draft: server });
  const dirty = JSON.stringify(state.base) !== JSON.stringify(state.draft);
  if (revision !== state.revision && !dirty) setState({ revision, base: server, draft: server });
  return {
    draft: state.draft,
    /** What `draft` is compared with: the copy last saved or read. */
    base: state.base,
    revision: state.revision,
    dirty,
    set: (change: (draft: T) => T) => setState(current => ({ ...current, draft: change(current.draft) })),
    /** After a save: the typed copy is what is stored; take the server's next version. */
    saved: () => setState(current => ({ ...current, base: current.draft })),
    reset: () => setState({ revision, base: server, draft: server }),
    stale: revision !== state.revision && dirty,
  };
}

export function SaveBar({ dirty, saving, error, stale, onSave, onReset }: {
  dirty: boolean; saving: boolean; error: string; stale: boolean; onSave: () => void; onReset: () => void;
}) {
  if (!dirty && !error) return null;
  return (
    <StickyActionBar className="justify-end">
      <p role="alert" className="mr-auto min-w-0 text-sm text-destructive">{error || (stale ? "Someone else saved this. Discard and make your change again." : "")}</p>
      <Button type="button" variant="ghost" onClick={onReset}>Discard changes</Button>
      <Button type="button" disabled={!dirty || saving || stale} onClick={onSave}>{saving ? "Saving…" : "Save changes"}</Button>
    </StickyActionBar>
  );
}
