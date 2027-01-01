import { useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import type { ChangeRow } from "@/lib/schedule-changes";
import { RESORT_ZONE_LABEL } from "@/shared/format/dates";
import { errorText } from "@/shared/format/errors";
import { cn } from "@/lib/utils";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";

/** On a touch screen every button and field here is a finger tall; a switch keeps its own shape. */
const TOUCH = "pointer-coarse:[&_button:not([role=switch])]:min-h-11 pointer-coarse:[&_input:not([type=checkbox])]:min-h-11";

/**
 * The one before → after confirmation for schedule changes. Nothing is saved until Confirm;
 * closing, Escape or the keep button guards a dirty draft before discarding the proposal.
 * Only rows that differ are listed (and those marked `keep`); with none there is no table.
 * Successful saves close directly. `onConfirm` returns false to stay open (for example to show
 * conflicts); a thrown error is shown and the dialog stays open.
 */
export function ChangeConfirmDialog({
  title,
  description,
  rows,
  children,
  footnote,
  confirmLabel,
  keepLabel = "Keep original",
  destructive = false,
  confirmDisabled = false,
  dirty = false,
  onConfirm,
  onClose,
}: {
  title: string;
  description?: ReactNode;
  rows: ChangeRow[];
  /** Form fields that shape the proposal, shown above the comparison. Empty `rows`: they show it themselves. */
  children?: ReactNode;
  footnote?: ReactNode;
  confirmLabel: string;
  /** The safe button ("Keep stay"); null leaves only the corner ✕, for dialogs that aren't a destructive confirm. */
  keepLabel?: string | null;
  destructive?: boolean;
  confirmDisabled?: boolean;
  /** Changes from this dialog's opening draft; successful saves bypass dismissal. */
  dirty?: boolean;
  onConfirm: () => Promise<boolean | void>;
  onClose: () => void;
}) {
  const submitting = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const { confirmDiscard } = useUnsavedGuard(dirty);
  const listed = rows.filter((row) => row.keep || row.before !== row.after);

  async function dismiss() {
    if (submitting.current || !(await confirmDiscard())) return;
    onClose();
  }

  async function confirm() {
    if (submitting.current || confirmDisabled) return;
    submitting.current = true;
    setPending(true);
    setError("");
    try {
      if ((await onConfirm()) !== false) onClose();
    } catch (err) {
      setError(errorText(err, "Could not save the change."));
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && void dismiss()}>
      <DialogContent className={cn("max-h-[90dvh] overflow-y-auto sm:max-w-lg", TOUCH)}>
        <DialogHeader>
          <DialogTitle className="pe-8">{title}</DialogTitle>
          <DialogDescription className={description ? undefined : "sr-only"}>
            {description ?? "Review the change before saving it."}
          </DialogDescription>
        </DialogHeader>
        {children ? <fieldset disabled={pending} className="grid gap-4">{children}</fieldset> : null}
        {listed.length ? <table className="w-full border-collapse text-sm">
          <caption className="sr-only">Before and after</caption>
          <thead>
            <tr className="border-b border-border text-start text-xs text-muted-foreground">
              <td className="py-1.5" />
              <th scope="col" className="py-1.5 text-start font-medium">From</th>
              <th scope="col" className="py-1.5 text-start font-medium">To</th>
            </tr>
          </thead>
          <tbody>
            {listed.map((row) => {
              const changed = row.before !== row.after;
              return (
                <tr key={row.label} className="border-b border-border align-top last:border-b-0">
                  <th scope="row" className="py-2 pe-3 text-start font-normal text-muted-foreground">{row.label}</th>
                  <td className={cn("py-2 pe-3", changed && "text-muted-foreground line-through decoration-muted-foreground/50")}>
                    {row.before}
                  </td>
                  <td className={cn("py-2", changed ? "font-semibold" : "text-muted-foreground")}>
                    {changed ? row.after : "No change"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table> : null}
        <div className="grid gap-1 text-xs text-muted-foreground">
          {rows.length ? <p className="font-medium">{RESORT_ZONE_LABEL}.</p> : null}
          {footnote}
        </div>
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
        <DialogFooter>
          {keepLabel === null ? null : (
            <Button type="button" variant="ghost" className="h-auto min-h-10 shrink whitespace-normal" onClick={() => void dismiss()} disabled={pending}>
              {keepLabel}
            </Button>
          )}
          <Button
            type="button"
            className="h-auto min-h-10 shrink whitespace-normal"
            variant={destructive ? "destructive" : "default"}
            onClick={confirm}
            disabled={pending || confirmDisabled}
          >
            {pending ? <Spinner className="text-current" /> : null}
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
