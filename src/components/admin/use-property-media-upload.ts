"use client";

import { useAction } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { uploadProblem, type UploadKind } from "convex/shared/imageUploads";
import { useImageUpload } from "./property-form";

async function putImage(url: string, file: File) {
  // A lost response may mean the first PUT succeeded. The create-only retry then returns 412.
  const send = () => fetch(url, {
    method: "PUT", headers: { "Content-Type": file.type, "If-None-Match": "*" }, body: file,
  });
  let response = await send().catch(() => undefined);
  if (!response || response.status >= 500) response = await send();
  if (!response.ok && response.status !== 412) throw new Error(`${file.name}: upload failed. Please retry.`);
}

export function usePropertyMediaUpload(propertyId: Id<"properties">, enabled: boolean) {
  const legacyUpload = useImageUpload();
  const start = useAction(api.catalog.propertyMediaActions.start);
  const finish = useAction(api.catalog.propertyMediaActions.finish);
  return async (file: File, kind: UploadKind) => {
    if (!enabled) return legacyUpload(file, kind);
    const problem = uploadProblem(kind, file.type, file.size);
    if (problem) throw new Error(`${file.name}: ${problem}`);
    const upload = await start({ propertyId, kind, contentType: file.type, size: file.size });
    if (!upload) return legacyUpload(file, kind);
    await putImage(upload.uploadUrl, file);
    const finalize = () => finish({ receiptId: upload.receiptId });
    // Retry the same receipt if publishing succeeded but its acknowledgement was lost.
    return finalize().catch(() => finalize());
  };
}
