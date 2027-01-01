import { useRef, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

/** How a new record is saved: live at once (published, started) or as a draft. */
export type CreateMode = "live" | "draft";

/**
 * A create sheet's form with two ways to save: the primary "Create & copy" / "Create & start"
 * (Enter in a field picks it) and "Save draft". Without `liveLabel` only the draft button shows,
 * for staff who can't publish. Same layout as SheetForm.
 */
export function CreateSheetForm({
  onSubmit,
  onCancel,
  saving,
  error,
  liveLabel,
  draftLabel = "Save draft",
  liveIcon,
  children,
}: {
  onSubmit: (event: FormEvent, mode: CreateMode) => void;
  onCancel: () => void;
  /** The button being saved with, or null. */
  saving: CreateMode | null;
  error: string;
  /** Left out when the role can only save drafts. */
  liveLabel?: string;
  draftLabel?: string;
  liveIcon?: ReactNode;
  children: ReactNode;
}) {
  const form = useRef<HTMLFormElement>(null);
  const mode = useRef<CreateMode>(liveLabel ? "live" : "draft");

  function submitDraft() {
    mode.current = "draft";
    form.current?.requestSubmit();
  }

  return (
    <form
      ref={form}
      noValidate
      onSubmit={(event) => {
        const chosen = liveLabel ? mode.current : "draft";
        mode.current = liveLabel ? "live" : "draft";
        onSubmit(event, chosen);
      }}
      className="flex min-h-0 flex-1 flex-col"
    >
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5 sm:px-6">
        <div className="grid gap-5">{children}</div>
      </div>
      <div className="grid gap-2 border-t border-border px-5 pt-3.5 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-6">
        {error ? (
          <p role="alert" className="text-sm font-medium text-destructive">
            {error}
          </p>
        ) : null}
        {/* Narrow: the main button takes the width, the others stand below and wrap with large text, so nothing is cut (86). */}
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(7rem,100%),1fr))] gap-2 sm:flex sm:flex-wrap sm:items-center sm:justify-end [&>button]:h-auto [&>button]:min-h-11 [&>button]:whitespace-normal">
          <Button type="button" variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          {liveLabel ? (
            <>
              <Button type="button" variant="outline" disabled={saving !== null} onClick={submitDraft}>
                {saving === "draft" ? <Spinner label="Saving" className="text-current" /> : null}
                {draftLabel}
              </Button>
              <Button type="submit" disabled={saving !== null} className="max-sm:order-first max-sm:col-span-full">
                {saving === "live" ? <Spinner label="Saving" className="text-current" /> : liveIcon}
                {liveLabel}
              </Button>
            </>
          ) : (
            <Button type="submit" disabled={saving !== null} className="max-sm:order-first max-sm:col-span-full">
              {saving === "draft" ? <Spinner label="Saving" className="text-current" /> : null}
              {draftLabel}
            </Button>
          )}
        </div>
      </div>
    </form>
  );
}
