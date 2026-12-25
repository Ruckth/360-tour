import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { useToast } from "@/components/ui/toast";
import { errorText } from "@/shared/format/errors";
import type { CustomerFile } from "./use-files";

/** Into the bin, with Undo. */
export function useDeleteFiles(toast: ReturnType<typeof useToast>) {
  const remove = useMutation(api.visits.files.remove);
  const restore = useMutation(api.visits.files.restore);
  return async (files: readonly CustomerFile[]) => {
    const removed: { fileId: CustomerFile["id"]; expectedRevision: number }[] = [];
    try {
      for (const file of files) {
        const { revision } = await remove({ fileId: file.id, expectedRevision: file.revision });
        removed.push({ fileId: file.id, expectedRevision: revision });
      }
    } catch (error) {
      toast.fail(errorText(error, "Couldn't delete every file."));
    }
    if (removed.length) {
      toast.show(removed.length === 1 ? "Moved to the bin for 30 days" : `${removed.length} files moved to the bin`, {
        label: "Undo", run: async () => { for (const entry of removed) await restore(entry); },
      });
    }
  };
}
