import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useRef, useState } from "react";
import { TagChip } from "@/components/ui/tag-chip";
import type { useToast } from "@/components/ui/toast";
import { errorText } from "@/shared/format/errors";
import { cn } from "@/lib/utils";
import { TagPicker } from "./TagPicker";
import { useCustomerLens } from "./use-customer-lens";
import { useKeptQueryStatus } from "@/shared/convex/kept-queries";

/** Tags drawn before "+N"; the rest open from that chip. */
const SHOWN = 6;

/**
 * The profile header's tags: each one with × to remove (Undo in the toast), then "+ Tag". Shown to
 * viewers whose lens has tagsView; × and "+ Tag" need tagsEdit and a customer that isn't merged or
 * archived (`editable`). Archived tags still on the customer show muted, so staff can see and remove them.
 */
export function CustomerTagRow({ customerId, editable, toast, className }: {
  customerId: Id<"customers">;
  editable: boolean;
  toast: ReturnType<typeof useToast>;
  className?: string;
}) {
  const { lens } = useCustomerLens();
  const tagsView = Boolean(lens?.tagsView);
  const { data, status } = useKeptQueryStatus(api.pos.customerTags.customerTags, tagsView ? { customerId } : "skip");
  const addTag = useMutation(api.pos.customerTags.addTag);
  const removeTag = useMutation(api.pos.customerTags.removeTag);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [showAll, setShowAll] = useState(false);
  const row = useRef<HTMLDivElement>(null);
  if (!tagsView) return null;
  if (status === "error") return <p className={cn("text-xs text-muted-foreground", className)}>Couldn&apos;t load tags. Refresh to try again.</p>;
  if (!data) return <p className={cn("text-xs text-muted-foreground", className)}>Loading tags…</p>;
  const canEdit = editable && Boolean(lens?.tagsEdit);

  async function remove(tag: { _id: Id<"customerTags">; name: string; archived: boolean }) {
    setPending(true);
    setError("");
    try {
      await removeTag({ customerId, tagId: tag._id });
      // The × is gone with its tag: focus moves to "+ Tag", the row's next control.
      row.current?.querySelector<HTMLButtonElement>("[data-tag-add]")?.focus();
      // An archived tag can't be put back from here, so it gets no Undo.
      toast.show(`Removed tag ${tag.name}.`, tag.archived ? undefined : { label: "Undo", run: async () => { await addTag({ customerId, tagId: tag._id }); } });
    } catch (err) {
      setError(errorText(err, "Couldn't remove this tag. Try again."));
    } finally {
      setPending(false);
    }
  }

  return (
    <div ref={row} className={cn("grid gap-1", className)}>
      <div role="group" aria-label="Tags" className="flex flex-wrap items-center gap-1.5">
        {(showAll ? data.tags : data.tags.slice(0, SHOWN)).map((tag) => (
          <TagChip key={tag._id} name={tag.name} color={tag.color} archived={tag.archived} removeDisabled={pending} onRemove={canEdit ? () => void remove(tag) : undefined} />
        ))}
        {data.tags.length > SHOWN ? (
          <button type="button" aria-expanded={showAll} onClick={() => setShowAll(!showAll)}
            className="inline-flex min-h-6 items-center rounded-full border border-border px-2 text-xs font-semibold text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:min-h-11">
            {showAll ? "Show fewer" : `+${data.tags.length - SHOWN}`}
            {showAll ? null : <span className="sr-only"> more tags</span>}
          </button>
        ) : null}
        {canEdit ? (
          <TagPicker customerId={customerId} current={new Set(data.tags.map((tag) => tag._id))} full={data.full} canCreate={Boolean(lens?.tagsManage)} />
        ) : data.tags.length ? null : <span className="text-xs text-muted-foreground">No tags</span>}
      </div>
      {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
    </div>
  );
}
