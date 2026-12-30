import { Check, CircleAlert, CircleCheck, Copy, Info, MoreHorizontal, TriangleAlert, type LucideIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FormEvent, type InputHTMLAttributes, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import { Toast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import { useConfirm, type ConfirmOptions } from "../ConfirmDialog";
import { ConflictNotice, showClash } from "../ConflictNotice";
import { useLiveDraft } from "../use-live-draft";
import { TONES } from "../status-tones";
import { errorText } from "@/shared/format/errors";

// Small building blocks shared by the marketing screens.
export { CouponChip } from "./CouponChip";

let keySeq = 0;
/** A fresh key for remounting an editor with new starting values. */
export const nextEditorKey = () => ++keySeq;

/** "/f1" in a mono chip, the link's identity in lists. */
export function SlugChip({ path, large = false }: { path: string; large?: boolean }) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-md border border-border bg-muted/60 px-2 font-mono font-semibold text-foreground",
        large ? "h-10 min-w-12 text-sm" : "h-8 min-w-11 text-xs",
      )}
    >
      {path}
    </span>
  );
}

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** Copies a link and confirms it in place (icon swaps to a tick, screen readers hear "Copied"). */
export function CopyButton({
  text,
  label,
  showLabel = false,
  className,
  variant = "ghost",
  size,
  status,
}: {
  text: string;
  /** Accessible name, e.g. "Copy book.auralis.example/f1". */
  label: string;
  showLabel?: boolean;
  className?: string;
  variant?: "ghost" | "outline";
  size?: "sm" | "default" | "icon";
  /** What screen readers hear after a copy, for a translated page; the Marketing screens' own words by default. */
  status?: { copied: string; failed: string };
}) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  async function copy() {
    const ok = await copyText(text);
    setState(ok ? "copied" : "failed");
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState("idle"), 2000);
  }

  const Icon = state === "copied" ? Check : Copy;
  return (
    <>
      <Button
        type="button"
        variant={variant}
        size={size ?? (showLabel ? "default" : "icon")}
        aria-label={showLabel ? undefined : label}
        title={showLabel ? undefined : label}
        onClick={() => void copy()}
        className={cn(!showLabel && "text-muted-foreground hover:text-foreground", className)}
      >
        <Icon aria-hidden className="size-4" />
        {showLabel ? (state === "copied" ? "Copied" : "Copy") : null}
      </Button>
      <span role="status" className="sr-only">
        {state === "copied" ? (status?.copied ?? "Link copied") : state === "failed" ? (status?.failed ?? "Couldn’t copy. Select the link and copy it by hand.") : ""}
      </span>
    </>
  );
}

type CalloutTone = "info" | "warning" | "success" | "danger";
const CALLOUT_ICONS: Record<CalloutTone, LucideIcon> = { info: Info, warning: TriangleAlert, success: CircleCheck, danger: CircleAlert };

/** Inline message box with an icon, in the status tones. */
export function Callout({
  tone = "info",
  title,
  children,
  action,
  className,
  role,
}: {
  tone?: CalloutTone;
  title?: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  className?: string;
  role?: "alert" | "status";
}) {
  const Icon = CALLOUT_ICONS[tone];
  const tones = tone === "info" ? null : TONES[tone];
  return (
    <div
      role={role}
      className={cn(
        "flex flex-wrap items-start gap-x-3 gap-y-2 rounded-lg border px-3 py-2.5 text-sm",
        tones ? cn(tones.bg, tones.border) : "border-border bg-muted/50",
        className,
      )}
    >
      <Icon aria-hidden className={cn("mt-0.5 size-4 shrink-0", tones ? tones.text : "text-muted-foreground")} />
      <div className="min-w-0 flex-1 basis-48">
        {title ? <p className="font-medium text-foreground">{title}</p> : null}
        {children ? <div className={cn(tones ? tones.text : title ? "text-muted-foreground" : "text-foreground")}>{children}</div> : null}
      </div>
      {action}
    </div>
  );
}

export type Notice = { tone: "success" | "danger"; text: string; id?: number };

/** One-line result of the last action ("Link paused"), cleared after a few seconds. */
export function useNotice() {
  const [notice, setNotice] = useState<Notice | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const seq = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const show = useCallback((text: string, tone: Notice["tone"] = "success") => {
    setNotice({ text, tone, id: ++seq.current });
    window.clearTimeout(timer.current);
    if (tone === "success") timer.current = window.setTimeout(() => setNotice(null), 4000);
  }, []);
  return { notice, show, clear: () => setNotice(null) };
}

/**
 * Confirms, runs one change (a status change) and reports it in the notice bar.
 * `pending` is the id being changed, so its buttons can be disabled meanwhile.
 */
export function useConfirmedChange<K>(show: ReturnType<typeof useNotice>["show"]) {
  const confirm = useConfirm();
  const [pending, setPending] = useState<K | null>(null);
  async function run<T>(id: K, options: ConfirmOptions, change: () => Promise<T>, done: string | null, failed: string) {
    if (!(await confirm(options))) return;
    setPending(id);
    try {
      const result = await change();
      if (done) show(done);
      return result;
    } catch (error) {
      show(errorText(error, failed), "danger");
    } finally {
      setPending(null);
    }
  }
  return { pending, run };
}

/** Status-filter tabs with a count after each label (no count while it's unknown). */
export function countTabs<T extends string>(tabs: readonly { value: T; label: string; n?: number }[]) {
  return tabs.map(({ value, label, n }) => ({
    value,
    label: (
      <>
        {label}
        {n === undefined ? null : <span className="rounded-full bg-muted px-1.5 text-xs tabular-nums text-muted-foreground">{n}</span>}
      </>
    ),
  }));
}

/**
 * Open/close state for an editor sheet. Each open gets a fresh key (so the editor remounts with its
 * starting values); closing asks first while the editor reports unsaved edits through `setDirty`.
 */
export function useEditorSheet<T extends object>() {
  const [editing, setEditing] = useState<(T & { key: number }) | null>(null);
  const [dirty, setDirty] = useState(false);
  // The one guard: X, Escape and Back ask here, and a link elsewhere asks before it leaves.
  const { confirmDiscard } = useUnsavedGuard(dirty);
  function done() {
    // Committed at once, so a page change made right after a save is not asked about.
    flushSync(() => {
      setDirty(false);
      setEditing(null);
    });
  }
  return {
    editing,
    setDirty,
    open: (value: T) => setEditing({ ...value, key: nextEditorKey() }),
    /** After a save: closes without asking. */
    done,
    /** False when the person chose to keep editing. */
    async close() {
      if (!(await confirmDiscard())) return false;
      done();
      return true;
    },
  };
}

/** Right-hand sheet for marketing and stock editors. */
export function EditorSheet({
  open,
  onClose,
  wide = false,
  closeLabel,
  header,
  children,
  onOpenAutoFocus,
  onCloseAutoFocus,
}: {
  open: boolean;
  onClose: () => void;
  wide?: boolean;
  /** The × button's words for a screen reader (default "Close"). */
  closeLabel?: string;
  header: ReactNode;
  children: ReactNode;
  onOpenAutoFocus?: (event: Event) => void;
  onCloseAutoFocus?: (event: Event) => void;
}) {
  return (
    <Sheet open={open} onOpenChange={(next) => !next && onClose()}>
      <SheetContent
        side="right"
        header={header}
        closeLabel={closeLabel}
        headerClassName="border-b border-border px-5 pb-4 pt-[max(1rem,env(safe-area-inset-top))] sm:px-6"
        onOpenAutoFocus={onOpenAutoFocus}
        onCloseAutoFocus={onCloseAutoFocus}
        className={cn("w-full max-w-none gap-0 p-0 pt-0 pb-0", wide ? "sm:max-w-2xl" : "sm:max-w-xl")}
      >
        {children}
      </SheetContent>
    </Sheet>
  );
}

/** How a field compares: spaces at the ends don't count, nor the order of ticked choices. */
const sameValue = (_: unknown, value: unknown) => Array.isArray(value) ? [...value].sort().join() : String(value).trim();

/**
 * Form state for a sheet editor: the values, unsaved-edit reporting, and a submit that shows field
 * errors (focusing the first) or saves, keeping a failed save's message for the footer.
 *
 * With `saved` the form edits a record colleagues can change (`useLiveDraft`): `initial` reads it as it is
 * now, fields nobody typed in follow it, `clash` lists those a colleague also changed, and `version` is what
 * the save must send.
 */
export function useEditorForm<F extends object>(initial: () => F, onDirtyChange?: (dirty: boolean) => void, saved?: { version: number }) {
  const [start] = useState(initial);
  const live = saved ? initial() : start;
  const fields = useLiveDraft<F>(live, saved?.version ?? 0, sameValue);
  const form = fields.draft;
  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const dirty = fields.mine.length > 0;
  useEffect(() => {
    onDirtyChange?.(dirty);
    return () => onDirtyChange?.(false);
  }, [dirty, onDirtyChange]);

  async function submit(event: FormEvent, invalidFieldId: string | undefined, save: () => Promise<void>, fallback: string) {
    event.preventDefault();
    setSubmitted(true);
    setSaveError("");
    if (invalidFieldId) {
      document.getElementById(invalidFieldId)?.focus();
      return;
    }
    setSaving(true);
    try {
      await save();
    } catch (error) {
      setSaveError(errorText(error, fallback));
      setSaving(false);
      showClash();
    }
  }
  return {
    form, set: fields.set, submitted, saving, saveError, submit, live, version: fields.revision,
    // While saving, what arrives is this save itself.
    clash: saving ? [] : fields.clash,
    keepMine: () => { setSaveError(""); fields.keepMine(); },
    takeTheirs: () => { setSaveError(""); fields.takeTheirs(); },
  };
}

/** The fields a colleague changed too, with both values: staff choose which stay. */
export function EditorClash<F extends object>({ editor, labels, say = (key, values) => String(values[key]) }: {
  editor: { clash: (keyof F)[]; live: F; form: F; keepMine: () => void; takeTheirs: () => void };
  labels: Partial<Record<keyof F, string>>;
  say?: (key: keyof F, values: F) => string;
}) {
  if (!editor.clash.length) return null;
  return (
    <ConflictNotice onReload={editor.keepMine} onTakeTheirs={editor.takeTheirs}
      differences={editor.clash.map((key) => ({ label: labels[key] ?? String(key), theirs: say(key, editor.live), mine: say(key, editor.form) }))}>
      Someone else changed this while you were editing. Choose which to keep.
    </ConflictNotice>
  );
}

// On a phone the two share the row, but neither gets narrower than its words (a touch screen's 44 px minimum would let
// it): they stack instead, and a label longer than the row wraps.
const FOOTER_BUTTON = "flex-1 max-sm:h-auto max-sm:min-h-11 max-sm:min-w-fit! max-sm:whitespace-normal sm:flex-none";

/** A sheet editor's form: scrolling fields, then the save error and Cancel / submit footer. */
export function SheetForm({
  onSubmit,
  onCancel,
  saving,
  error,
  submitLabel,
  readOnly = false,
  compact = false,
  footerSummary,
  submitDisabled = false,
  cancelLabel,
  savingLabel = "Saving",
  children,
}: {
  onSubmit: (event: FormEvent) => void;
  onCancel: () => void;
  saving: boolean;
  error: string;
  submitLabel: string;
  readOnly?: boolean;
  compact?: boolean;
  footerSummary?: ReactNode;
  /** Keep the submit button disabled (e.g. until something changed). */
  submitDisabled?: boolean;
  /** The cancel button's words (default "Cancel", or "Close" when read-only), for a sheet in another language. */
  cancelLabel?: string;
  /** What the submit button's spinner says while saving. */
  savingLabel?: string;
  children: ReactNode;
}) {
  return (
    <form noValidate onSubmit={event => { if (readOnly) event.preventDefault(); else onSubmit(event); }} className="flex min-h-0 flex-1 flex-col">
      <div className={cn("min-h-0 flex-1 overflow-y-auto px-5 sm:px-6", compact ? "py-4" : "py-5")}>
        <div className={cn("grid", compact ? "gap-4" : "gap-6")}>{children}</div>
      </div>
      <div className="grid gap-2 border-t border-border px-5 pt-3.5 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-6">
        {error ? (
          <p role="alert" className="text-sm font-medium text-destructive">
            {error}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center justify-between gap-2">
          {footerSummary ? <div className="min-w-0 text-xs text-muted-foreground">{footerSummary}</div> : <span />}
          <div className={cn("flex flex-1 flex-wrap items-center justify-end gap-2 sm:flex-none", footerSummary && "max-sm:basis-full")}>
            <Button type="button" variant="outline" onClick={onCancel} className={FOOTER_BUTTON}>
              {cancelLabel ?? (readOnly ? "Close" : "Cancel")}
            </Button>
            {!readOnly ? <Button type="submit" disabled={saving || submitDisabled} className={FOOTER_BUTTON}>
              {saving ? <Spinner label={savingLabel} className="text-current" /> : null}
              {submitLabel}
            </Button> : null}
          </div>
        </div>
      </div>
    </form>
  );
}

/** A success goes to the shared toast and clears by itself (useNotice); an error stays here, inline, until Dismiss. */
export function NoticeBar({ notice, onClose }: { notice: Notice | null; onClose: () => void }) {
  const success = notice?.tone === "success" ? notice : null;
  return (
    <>
      {notice?.tone === "danger" ? (
        <div role="alert" className="flex items-center gap-2 border-b border-border px-4 py-2.5 text-sm font-medium text-destructive">
          <CircleAlert aria-hidden className="size-4 shrink-0" />
          <span className="min-w-0 flex-1">{notice.text}</span>
          <Button type="button" variant="ghost" size="sm" onClick={onClose} className="-my-1 h-8">
            Dismiss
          </Button>
        </div>
      ) : null}
      <Toast current={success ? { id: success.id ?? 0, message: success.text } : null} dismiss={onClose} />
    </>
  );
}

export function FieldError({ id, children }: { id: string; children?: ReactNode }) {
  if (!children) return null;
  return (
    <p id={id} role="alert" className="text-xs font-medium text-destructive">
      {children}
    </p>
  );
}

export function FieldHint({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <p id={id} className="text-xs text-muted-foreground">
      {children}
    </p>
  );
}

/** Whole-number field with an optional "฿" prefix or "%" suffix. Value is the raw text. */
export function NumberField({
  prefix,
  suffix,
  className,
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, "type"> & { prefix?: string; suffix?: string }) {
  return (
    <div className="relative">
      {prefix ? (
        <span aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">
          {prefix}
        </span>
      ) : null}
      <Input inputMode="numeric" autoComplete="off" className={cn("money", prefix && "pl-7", suffix && "pr-9", className)} {...props} />
      {suffix ? (
        <span aria-hidden className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">
          {suffix}
        </span>
      ) : null}
    </div>
  );
}

/** Usage against a limit; amber from 80 %, red when used up. */
export function UsageBar({ used, limit, label }: { used: number; limit?: number; label: string }) {
  if (!limit) return null;
  const ratio = Math.min(1, used / limit);
  return (
    <div
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={limit}
      aria-valuenow={used}
      className="h-1.5 overflow-hidden rounded-full bg-muted"
    >
      <div
        className={cn("h-full rounded-full", ratio >= 1 ? "bg-red-500" : ratio >= 0.8 ? "bg-amber-500" : "bg-primary")}
        style={{ width: `${ratio * 100}%` }}
      />
    </div>
  );
}

export type RowAction = { label: string; icon: LucideIcon; onSelect: () => void; destructive?: boolean; disabled?: boolean };

/** "More actions" popover for a list row. */
export function RowMenu({ label, actions, className }: { label: string; actions: RowAction[]; className?: string }) {
  const [open, setOpen] = useState(false);
  if (!actions.length) return null;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="ghost" size="icon" aria-label={label} title={label} className={cn("text-muted-foreground hover:text-foreground", className)}>
          <MoreHorizontal aria-hidden className="size-4" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-52 p-1" aria-label={label}>
        <ul className="grid">
          {actions.map(({ label: text, icon: Icon, onSelect, destructive, disabled }) => (
            <li key={text}>
              <button
                type="button"
                disabled={disabled}
                onClick={() => {
                  setOpen(false);
                  onSelect();
                }}
                className={cn(
                  "flex min-h-11 w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm transition hover:bg-muted focus-visible:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-9",
                  destructive ? "text-destructive" : "text-foreground",
                )}
              >
                <Icon aria-hidden className={cn("size-4 shrink-0", destructive ? "text-destructive" : "text-muted-foreground")} />
                {text}
              </button>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

/** Radio cards / segmented choice built on native radios, so arrow keys and labels work. */
export function ChoiceGroup<T extends string>({
  name,
  label,
  value,
  options,
  onChange,
  columns = "sm:grid-cols-2",
  describedBy,
}: {
  name: string;
  label: string;
  value: T;
  options: readonly { value: T; label: string; hint?: string; icon?: LucideIcon }[];
  onChange: (value: T) => void;
  columns?: string;
  describedBy?: string;
}) {
  return (
    <fieldset className="grid min-w-0 gap-2" aria-describedby={describedBy}>
      <legend className="mb-2 text-sm font-medium leading-none text-foreground">{label}</legend>
      <div className={cn("grid gap-2", columns)}>
        {options.map((option) => {
          const Icon = option.icon;
          return (
            <label
              key={option.value}
              className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border border-border bg-background px-3 py-2 text-sm transition hover:bg-muted has-[:checked]:border-foreground/50 has-[:checked]:bg-muted/60 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring"
            >
              <input
                type="radio"
                name={name}
                value={option.value}
                checked={value === option.value}
                onChange={() => onChange(option.value)}
                className="size-4 shrink-0 accent-foreground focus-visible:outline-none"
              />
              {Icon ? <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" /> : null}
              <span className="min-w-0 flex-1">
                <span className="block font-medium text-foreground">{option.label}</span>
                {option.hint ? <span className="block text-xs text-muted-foreground">{option.hint}</span> : null}
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

/** A list's first-run state: gold icon, title, what the thing is, then the actions to start. */
export function FirstRunEmpty({ icon: Icon, title, description, children }: { icon: LucideIcon; title: string; description: ReactNode; children: ReactNode }) {
  return (
    <div className="grid justify-items-center gap-3 px-4 py-14 text-center">
      <span className="grid size-12 place-items-center rounded-full bg-gold/15 text-gold-text">
        <Icon aria-hidden className="size-5" />
      </span>
      <p className="text-base font-semibold text-foreground">{title}</p>
      <p className="max-w-md text-sm leading-6 text-muted-foreground">{description}</p>
      {children}
    </div>
  );
}

/** A titled card in the coupon page's side column (status, test a quote, versions, links). */
export function SideCard({ id, title, description, children }: { id: string; title: string; description?: ReactNode; children: ReactNode }) {
  return (
    <Card role="region" aria-labelledby={id}>
      <header className="border-b border-border px-4 py-3">
        <h3 id={id} className="text-base font-semibold text-foreground">
          {title}
        </h3>
        {description ? <p className="text-xs text-muted-foreground">{description}</p> : null}
      </header>
      {children}
    </Card>
  );
}

/** Label/value rows for summaries and previews. */
export function FactList({ rows, className }: { rows: [ReactNode, ReactNode][]; className?: string }) {
  return (
    <dl className={cn("grid gap-2 text-sm", className)}>
      {rows.map(([term, detail], index) => (
        <div key={index} className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-3">
          <dt className="text-muted-foreground">{term}</dt>
          <dd className="min-w-0 break-words text-foreground">{detail}</dd>
        </div>
      ))}
    </dl>
  );
}
