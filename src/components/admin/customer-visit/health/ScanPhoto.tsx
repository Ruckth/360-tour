import { Camera } from "lucide-react";
import { metricByKey } from "convex/shared/healthResults";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { ScanRead } from "./scan-parse";
import { loadPart } from "../load/load-part";

/**
 * A photo of the printout, read on this device, with each number marked where it was found. The reader
 * is loaded only when a photo is chosen.
 */
export default function ScanPhoto({ onRead }: { onRead: (read: ScanRead, photo: Blob | null) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<"idle" | "reading" | "done">("idle");
  const [error, setError] = useState("");
  const [photo, setPhoto] = useState<{ url: string; width: number; height: number; found: ScanRead["found"] } | null>(null);
  const running = useRef<AbortController | null>(null);
  useEffect(() => () => running.current?.abort(), []);
  useEffect(() => () => { if (photo) URL.revokeObjectURL(photo.url); }, [photo]);

  async function choose(file: File) {
    running.current?.abort();
    const abort = new AbortController();
    running.current = abort;
    setState("reading");
    setError("");
    setPhoto(null);
    try {
      const { preparePhoto, readScan } = await loadPart(() => import("./scan-reader"));
      const image = await preparePhoto(file);
      const copy = await new Promise<Blob | null>((resolve) => image.toBlob(resolve, "image/jpeg", 0.85));
      const read = await readScan(image, abort.signal);
      if (abort.signal.aborted) return;
      setPhoto({ url: URL.createObjectURL(copy ?? file), width: image.width, height: image.height, found: read.found });
      onRead(read, copy);
      setState("done");
    } catch (failure) {
      if (abort.signal.aborted) return;
      setError(failure instanceof Error && /^(Choose|Take)/.test(failure.message) ? failure.message : "The photo couldn’t be read. Take it again, or type the numbers.");
      setState("idle");
    }
  }

  return (
    <div className="grid min-w-0 gap-2">
      <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" capture="environment" className="sr-only" tabIndex={-1} aria-label="Photo of the printout"
        onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void choose(file); }} />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" disabled={state === "reading"} onClick={() => input.current?.click()}>
          <Camera aria-hidden className="size-4" />
          {photo ? "Read another photo" : "Read numbers from the printout"}
        </Button>
        <span role="status" className="text-sm text-muted-foreground">
          {state === "reading" ? "Reading on this device…" : state === "done" && photo ? `${Object.keys(photo.found).length} numbers read. Check each one.` : ""}
        </span>
      </div>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      {photo ? (
        <div className="relative w-full max-w-md">
          {/* eslint-disable-next-line react-app/no-raw-img -- a photo held in this browser only; no image service may see it. */}
          <img src={photo.url} alt="The printout, with the numbers read from it marked" className="block w-full rounded-lg border border-border" />
          {Object.entries(photo.found).map(([key, { value, box }]) => (
            <span key={key} aria-label={`${metricByKey(key)?.label}: ${value}`} className="absolute border-2 border-primary" style={{
              left: `${(box.x0 / photo.width) * 100}%`, top: `${(box.y0 / photo.height) * 100}%`,
              width: `${((box.x1 - box.x0) / photo.width) * 100}%`, height: `${((box.y1 - box.y0) / photo.height) * 100}%`,
            }}>
              <span className="absolute -top-4 left-0 whitespace-nowrap rounded bg-primary px-1 text-[10px] leading-4 text-primary-foreground">{metricByKey(key)?.label}: {value}</span>
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}
