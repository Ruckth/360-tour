import { useAuth } from "@clerk/tanstack-react-start";
import { useMutation } from "convex/react";
import { useCallback, useRef } from "react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { MAX_FILE_BYTES, MAX_THUMB_BYTES, type FileKindName, type FileSensitivity } from "convex/shared/customerFiles";
import { readRefusalMessage, refusalData } from "@/shared/format/errors";
import { movedTo, useBookingMoved } from "../page/booking-moved";
import { canvasBlob } from "./canvas-blob";

/**
 * Sending a photo or paper. The device shrinks and re-encodes pictures first (which turns them the right
 * way up and drops where they were taken), then makes the thumbnail. The bytes go to the site's own
 * /api/customer-file with the person's token and a single-use ticket.
 *
 * Another part that stores one file (a signature, a lab paper) calls useUploadCustomerFile and passes the
 * id it answers to its own mutation, which checks it with requireAttachedFile (visits/model).
 */

export type FilePurpose = {
  kind: FileKindName;
  /** The activity it belongs to. */
  area: string;
  sensitivity?: FileSensitivity;
  angle?: "front" | "back" | "left" | "right" | "close";
  visit?: string;
  /** With `visit`: its `booking`, as the page showed it. */
  booking?: string;
  name?: string;
};
export type Prepared = { file: Blob; thumb: Blob | null };

/** A file that can never be sent: say why and drop it. `data` is the server's refusal, when it was one. */
class UnusableFile extends Error {
  constructor(message: string, readonly data?: Record<string, unknown> | null) { super(message); }
}
/** No answer: keep the file and send it again. */
export class NotSent extends Error {}

const SIDE = 2048;
const THUMB_SIDE = 360;

async function jpeg(source: CanvasImageSource, width: number, height: number, side: number, quality: number): Promise<Blob> {
  const scale = Math.min(1, side / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext("2d")!;
  // JPEG has no transparency.
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  const blob = await canvasBlob(canvas, "image/jpeg", quality);
  if (!blob) throw new UnusableFile("This photo could not be read.");
  return blob;
}

/** A picture, re-encoded with its thumbnail. Also used for a frame taken from the camera. */
export async function preparePicture(source: CanvasImageSource, width: number, height: number): Promise<Prepared> {
  let file = await jpeg(source, width, height, SIDE, 0.85);
  if (file.size > MAX_FILE_BYTES) file = await jpeg(source, width, height, SIDE, 0.6);
  let thumb = await jpeg(source, width, height, THUMB_SIDE, 0.75);
  if (thumb.size > MAX_THUMB_BYTES) thumb = await jpeg(source, width, height, THUMB_SIDE, 0.4);
  return { file, thumb };
}

export async function prepareUpload(source: Blob): Promise<Prepared> {
  if (source.type === "application/pdf") {
    if (source.size > MAX_FILE_BYTES) throw new UnusableFile("This PDF is over 4 MB. Send a smaller one.");
    return { file: source, thumb: null };
  }
  let bitmap: ImageBitmap;
  try {
    // Turns a phone photo the right way up.
    bitmap = await createImageBitmap(source, { imageOrientation: "from-image" });
  } catch {
    throw new UnusableFile("This photo could not be read. Try a JPEG or PNG.");
  }
  try {
    return await preparePicture(bitmap, bitmap.width, bitmap.height);
  } finally {
    bitmap.close();
  }
}

const PROBLEMS: Record<string, string> = {
  type: "This kind of file can’t be added.",
  location: "This picture still says where it was taken. Take it again with the camera here.",
  damaged: "This file is damaged.",
  size: "This file is too large.",
  active: "This PDF holds scripts or attached files. Save it again as a plain PDF.",
};

export type UploadJob = { customerId: Id<"customers">; purpose: FilePurpose; takenAt: number; prepared: Prepared; ticket?: string; /** Set for a file that may wait: nobody else may send it. */ takenBy?: string };
export type UploadDeps = {
  getToken: () => Promise<string | null>;
  begin: (args: { customerId: Id<"customers">; purpose: FilePurpose & { sensitivity: FileSensitivity }; takenAt: number; takenBy?: string }) => Promise<{ ticket: string }>;
};

/** Sends one prepared file. `job.ticket` is kept, so sending again never makes a second copy. */
export async function sendFile(job: UploadJob, deps: UploadDeps): Promise<Id<"customerFiles">> {
  for (let attempt = 0; ; attempt += 1) {
    let response: Response;
    try {
      job.ticket ??= (await deps.begin({ customerId: job.customerId, purpose: { ...job.purpose, sensitivity: job.purpose.sensitivity ?? "plain" }, takenAt: job.takenAt, ...(job.takenBy ? { takenBy: job.takenBy } : {}) })).ticket;
      const token = await deps.getToken();
      response = await fetch("/api/customer-file/upload", {
        method: "POST",
        headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), "x-upload-ticket": job.ticket, "x-file-size": String(job.prepared.file.size) },
        body: new Blob([job.prepared.file, ...(job.prepared.thumb ? [job.prepared.thumb] : [])], { type: "application/octet-stream" }),
      });
    } catch (error) {
      // Only a refusal with a reason ends it. Anything else may pass, so the photo is kept to send again.
      const refusal = readRefusalMessage(error);
      // Moved to another day meanwhile: sending it again is the person's answer to that.
      const booking = movedTo(error);
      if (booking !== undefined) job.purpose = { ...job.purpose, booking };
      if (refusal) throw new UnusableFile(refusal, refusalData(error));
      throw new NotSent("Not sent. Check the connection.");
    }
    if (response.ok) return (await response.json() as { fileId: Id<"customerFiles"> }).fileId;
    if (response.status >= 500) throw new NotSent("Not sent. Try again in a moment.");
    // An old ticket is refused like anything else: ask for a new one once.
    if (response.status === 404 && attempt === 0) { job.ticket = undefined; continue; }
    const { error } = await response.json().catch(() => ({ error: "" })) as { error?: string };
    job.ticket = undefined;
    throw new UnusableFile(PROBLEMS[error ?? ""] ?? "This file could not be saved.");
  }
}

export function useUploadDeps(): UploadDeps {
  const { getToken } = useAuth();
  const begin = useMutation(api.visits.files.beginUpload);
  const moved = useBookingMoved();
  return {
    getToken: useCallback(() => getToken({ template: "convex" }), [getToken]),
    begin: (args) => begin(args).catch((failure: unknown) => { moved(failure); throw failure; }),
  };
}

/**
 * For another part: prepare, send and answer the new file's id. Throws with a sentence to show. Give the
 * same `source` again to send it again: it is stored once, even when the first answer was lost.
 */
export function useUploadCustomerFile() {
  const deps = useUploadDeps();
  const jobs = useRef(new WeakMap<Blob, UploadJob>());
  return async ({ customerId, purpose, source, takenAt = Date.now() }: { customerId: Id<"customers">; purpose: FilePurpose; source: Blob; takenAt?: number }) => {
    let job = jobs.current.get(source);
    if (!job || job.customerId !== customerId) jobs.current.set(source, job = { customerId, purpose, takenAt, prepared: await prepareUpload(source) });
    job.purpose = purpose;
    return sendFile(job, deps);
  };
}
