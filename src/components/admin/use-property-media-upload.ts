import { useAction } from "convex/react";
import { ConvexError } from "convex/values";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { uploadProblem, type UploadKind } from "convex/shared/imageUploads";
import { useRef } from "react";
import { useImageUpload, type Uploaded } from "./property-form";

async function putImage(url: string, file: File) {
  // Both responses can be lost even when the first write committed. Finalization checks R2.
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await fetch(url, {
      method: "PUT", headers: { "Content-Type": file.type, "If-None-Match": "*" }, body: file,
    }).catch(() => undefined);
    if (!response || response.status >= 500) continue;
    if (response.ok || response.status === 412 || response.status === 403) return;
    throw new Error(`${file.name}: upload failed. Please retry.`);
  }
}

type Receipt = { receiptId: Id<"propertyMediaUploads">; uploadUrl: string };
type Pending = { receipt: Receipt; propertyId: Id<"properties">; kind: UploadKind };

export function usePropertyMediaUpload(propertyId: Id<"properties">, enabled: boolean) {
  const legacyUpload = useImageUpload();
  const start = useAction(api.catalog.propertyMediaActions.start);
  const finish = useAction(api.catalog.propertyMediaActions.finish);
  const pending = useRef(new WeakMap<File, Pending>());
  return async (file: File, kind: UploadKind): Promise<Uploaded> => {
    const previous = pending.current.get(file);
    let receipt = previous?.propertyId === propertyId && previous.kind === kind ? previous.receipt : null;
    if (!receipt && !enabled) return legacyUpload(file, kind);
    const problem = uploadProblem(kind, file.type, file.size);
    if (problem) throw new Error(`${file.name}: ${problem}`);

    for (let attempt = 0; ; attempt++) {
      receipt ??= await start({ propertyId, kind, contentType: file.type, size: file.size });
      if (!receipt) return legacyUpload(file, kind);
      pending.current.set(file, { receipt, propertyId, kind });
      await putImage(receipt.uploadUrl, file);
      const args = { receiptId: receipt.receiptId };
      try {
        const url = await finish(args).catch(error => {
          if (error instanceof ConvexError) throw error;
          return finish(args);
        });
        pending.current.delete(file);
        return { url };
      } catch (error) {
        if (!(error instanceof ConvexError) || error.data?.code !== "UPLOAD_EXPIRED") throw error;
        pending.current.delete(file);
        if (attempt > 0) throw new Error("Upload expired. Select the image again.");
        receipt = null;
      }
    }
  };
}
