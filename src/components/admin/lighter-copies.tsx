import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { lighterCopies } from "@/lib/pictures/shrink";
import { platformMediaHost } from "@/platform/image-config";
import { errorText } from "@/shared/format/errors";
import type { usePropertyMediaUpload } from "./use-property-media-upload";

type Job = { roomId: Id<"tourScenes">; name: string; of: string; source?: Blob };

/** A picture someone uploaded here, in either store. Bundled and linked pictures are left alone. */
export const isUploadedPicture = (url: string) =>
  /^https?:\/\/[^/]+\/api\/storage\//.test(url) || url.startsWith(`https://${platformMediaHost()}/`);

async function download(url: string, name: string, signal: AbortSignal) {
  // `reload`: a copy of the picture the browser kept from showing it may not be readable here.
  const response = await fetch(url, { signal, cache: "reload" });
  if (!response.ok) throw new Error(`${name}: the picture could not be downloaded.`);
  return await response.blob();
}

/**
 * Makes the lighter copies in this browser, one picture at a time, and only when asked: after an upload, or with
 * the button. Stop forgets the rest; asking again starts with what is still missing. The original is only read.
 */
export function useLighterCopies(upload: ReturnType<typeof usePropertyMediaUpload>) {
  const save = useMutation(api.catalog.adminProperties.setLighterCopies);
  const [working, setWorking] = useState<{ at: number; total: number; name: string }>();
  const [problem, setProblem] = useState("");
  const queue = useRef<Job[]>([]);
  // Copies that went up while the next one failed: asking again uses them, so no file is left without a room.
  const sent = useRef(new Map<string, Awaited<ReturnType<typeof upload>>>());
  const running = useRef<AbortController>(null);
  useEffect(() => () => running.current?.abort(), []);

  async function copy({ roomId, name, of, source }: Job, signal: AbortSignal) {
    const picture: Blob = source ?? await download(of, name, signal);
    const { width, copies } = await lighterCopies(picture, name);
    // Once something is uploaded it is saved, so no file is left without a room.
    signal.throwIfAborted();
    const stored: { at2048?: Awaited<ReturnType<typeof upload>>; at4096?: Awaited<ReturnType<typeof upload>> } = {};
    for (const made of copies) {
      const key = `${roomId} ${of} ${made.width}`;
      const file = sent.current.get(key) ?? await upload(made.file, "panorama");
      sent.current.set(key, file);
      stored[`at${made.width}`] = file;
    }
    // Whatever the server says, these files are used up: a second try makes new ones.
    for (const made of copies) sent.current.delete(`${roomId} ${of} ${made.width}`);
    await save({ roomId, of, width, ...stored });
  }

  async function run() {
    if (running.current) return;
    const { signal } = running.current = new AbortController();
    setProblem("");
    for (let at = 1; queue.current.length && !signal.aborted; at++) {
      const job = queue.current.shift()!;
      setWorking({ at, total: at + queue.current.length, name: job.name });
      try {
        await copy(job, signal);
      } catch (error) {
        if (!signal.aborted) setProblem(errorText(error, `Could not make the copies of ${job.name}.`));
      }
    }
    // After Stop, a later start owns the state.
    if (signal.aborted) return;
    running.current = null;
    setWorking(undefined);
  }

  return {
    working,
    problem,
    add(jobs: Job[]) {
      queue.current.push(...jobs);
      void run();
    },
    stop() {
      running.current?.abort();
      running.current = null;
      queue.current = [];
      setWorking(undefined);
    },
  };
}

export type LighterCopies = ReturnType<typeof useLighterCopies>;

export function LighterCopiesBar({ copies, waiting }: { copies: LighterCopies; waiting: Job[] }) {
  if (!copies.working && !waiting.length && !copies.problem) return null;
  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-x-3 text-sm">
      <p role="status" className="min-w-0 text-muted-foreground">
        {copies.working
          ? `Making lighter copies ${copies.working.at} of ${copies.working.total}: ${copies.working.name}. Stay on this page.`
          : waiting.length
            ? `${waiting.length === 1 ? "1 room picture loads" : `${waiting.length} room pictures load`} slowly on phones.`
            : ""}
      </p>
      {copies.working ? (
        <Button type="button" variant="ghost" className="-mx-3 h-11 px-3" onClick={copies.stop}>
          <Spinner className="text-current" />
          Stop
        </Button>
      ) : waiting.length ? (
        <Button type="button" variant="ghost" className="-mx-3 h-11 px-3" onClick={() => copies.add(waiting)}>Make lighter copies</Button>
      ) : null}
      {copies.problem ? <p role="alert" className="basis-full text-destructive">{copies.problem}</p> : null}
    </div>
  );
}
