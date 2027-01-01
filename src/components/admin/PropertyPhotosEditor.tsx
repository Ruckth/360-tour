import { usePropertyMediaUpload } from "./use-property-media-upload";

import { useMutation } from "convex/react";
import { api } from "convex/_generated/api";
import type { Doc } from "convex/_generated/dataModel";
import { ArrowDown, ArrowUp, Trash2, Upload } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { useConfirm } from "./ConfirmDialog";
import { IMAGE_ACCEPT, SaveStatus, Section, Thumb, useSaver } from "./property-form";
import { shrinkPhoto } from "@/lib/pictures/shrink";
import { errorText } from "@/shared/format/errors";

/** Villa photo gallery: upload or link photos, reorder them, remove them. The first photo is the cover. */
export function PropertyPhotosEditor({ property, r2Uploads = false }: { property: Doc<"properties">; r2Uploads?: boolean }) {
  const update = useMutation(api.catalog.properties.update);
  const upload = usePropertyMediaUpload(property._id, r2Uploads);
  const appendPhotos = useMutation(api.catalog.properties.appendUploadedPhotos);
  const confirm = useConfirm();
  const save = useSaver();
  const fileInput = useRef<HTMLInputElement>(null);
  const [url, setUrl] = useState("");
  const [uploading, setUploading] = useState("");
  const [pendingPhotos, setPendingPhotos] = useState<string[]>([]);
  const [retryFiles, setRetryFiles] = useState<File[]>([]);
  const [fullSize, setFullSize] = useState<string[]>([]);
  const images = property.images;

  const saveImages = (next: string[]) => save.run(() => update({ propertyId: property._id, images: next, expectedRevision: property.revision ?? 0 }));

  function move(index: number, by: -1 | 1) {
    const next = [...images];
    [next[index], next[index + by]] = [next[index + by], next[index]];
    void saveImages(next);
  }

  function makeCover(index: number) {
    if (index <= 0 || index >= images.length) return;
    const next = [images[index], ...images.slice(0, index), ...images.slice(index + 1)];
    void saveImages(next);
  }

  async function remove(index: number) {
    if (!(await confirm({ title: "Remove this photo?", confirmLabel: "Remove", destructive: true }))) return;
    void saveImages(images.filter((_, i) => i !== index));
  }

  async function appendBatch(urls: string[]) {
    setPendingPhotos(urls);
    await appendPhotos({ propertyId: property._id, urls });
    setPendingPhotos([]);
  }

  // The smaller file made from each picked one, so trying again finishes the same upload.
  const smaller = useRef(new WeakMap<File, File>());
  const decoding = useRef<Promise<unknown>>(Promise.resolve());

  async function send(file: File) {
    let ready = smaller.current.get(file);
    if (!ready) {
      // One picture is opened at a time: a phone can't hold several camera pictures at once.
      const next = decoding.current.then(() => shrinkPhoto(file, () => setFullSize((names) => [...names, file.name])));
      decoding.current = next.catch(() => undefined);
      smaller.current.set(file, ready = await next);
    }
    return (await upload(ready, "photo")).url;
  }

  async function uploadFiles(files: File[]) {
    if (!files.length) return;
    await save.run(async () => {
      if (files.length + images.length > 30) throw new Error("A gallery can contain at most 30 photos.");
      setRetryFiles([]);
      setFullSize([]);
      const urls: (string | undefined)[] = [];
      const failed: { index: number; error: unknown }[] = [];
      let next = 0, finished = 0;
      const progress = () => setUploading(`Uploading ${Math.min(finished + 1, files.length)} of ${files.length}…`);
      // Three at a time; one that fails doesn't stop the others.
      async function worker() {
        for (let index = next++; index < files.length; index = next++) {
          try {
            urls[index] = await send(files[index]);
          } catch (error) {
            failed.push({ index, error });
          }
          finished++;
          progress();
        }
      }
      progress();
      await Promise.all([worker(), worker(), worker()]);
      setUploading("");
      failed.sort((a, b) => a.index - b.index);
      setRetryFiles(failed.map(({ index }) => files[index]));
      // Keep whatever finished, in the order picked.
      const done = urls.filter((url) => url !== undefined);
      if (done.length) await appendBatch(done);
      if (!failed.length) return;
      if (files.length === 1) throw failed[0].error;
      throw new Error(`${failed.length} of ${files.length} photos didn’t upload. ${errorText(failed[0].error, "Could not upload.")}`);
    });
  }

  function addUrl(event: FormEvent) {
    event.preventDefault();
    void saveImages([...images, url.trim()]).then((ok) => ok && setUrl(""));
  }

  return (
    <Section
      title="Photos"
      description="JPEG, PNG or WebP. Large photos are made smaller before they go up. The first photo is the cover on the villa card and page."
      actions={
        <>
          <input
            ref={fileInput}
            type="file"
            accept={IMAGE_ACCEPT}
            multiple
            hidden
            onChange={(event) => {
              void uploadFiles(Array.from(event.target.files ?? []));
              event.target.value = "";
            }}
          />
          {pendingPhotos.length > 0 && !save.saving && (
            <>
              <Button size="sm" onClick={() => void save.run(() => appendBatch(pendingPhotos))}>Retry saving photos</Button>
              <Button size="sm" variant="ghost" onClick={() => setPendingPhotos([])}>Discard pending photos</Button>
            </>
          )}
          {retryFiles.length > 0 && !save.saving && !pendingPhotos.length && (
            <Button size="sm" onClick={() => void uploadFiles(retryFiles)}>Retry upload</Button>
          )}
          <Button size="sm" disabled={save.saving || pendingPhotos.length > 0} onClick={() => fileInput.current?.click()}>
            {uploading ? <Spinner className="text-current" /> : <Upload aria-hidden className="size-4" />}
            {uploading || "Upload photos"}
          </Button>
        </>
      }
    >
      <div className="grid gap-4">
        {images.length ? (
          <ol className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {images.map((image, index) => (
              <li key={`${image}-${index}`} className="overflow-hidden rounded-lg border border-border">
                <div className="relative">
                  <Thumb src={image} className="aspect-[3/2] w-full rounded-none" />
                  {index === 0 ? <Badge variant="gold" className="absolute left-2 top-2">Cover</Badge> : null}
                </div>
                <div className="flex flex-wrap items-center gap-1 p-2">
                  <p className="min-w-0 flex-1 truncate text-xs text-muted-foreground" title={image}>
                    {index + 1}. {image.split("/").pop()}
                  </p>
                  {index > 0 ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="min-h-11 px-2 text-xs sm:min-h-8"
                      disabled={save.saving}
                      onClick={() => makeCover(index)}
                      aria-label={`Make photo ${index + 1} cover`}
                    >
                      Make cover
                    </Button>
                  ) : null}
                  <Button size="icon" variant="ghost" className="size-9" disabled={save.saving || index === 0} onClick={() => move(index, -1)} aria-label={`Move photo ${index + 1} earlier`}>
                    <ArrowUp aria-hidden className="size-4" />
                  </Button>
                  <Button size="icon" variant="ghost" className="size-9" disabled={save.saving || index === images.length - 1} onClick={() => move(index, 1)} aria-label={`Move photo ${index + 1} later`}>
                    <ArrowDown aria-hidden className="size-4" />
                  </Button>
                  <Button size="icon" variant="ghost" className="size-9" disabled={save.saving} onClick={() => void remove(index)} aria-label={`Remove photo ${index + 1}`}>
                    <Trash2 aria-hidden className="size-4" />
                  </Button>
                </div>
              </li>
            ))}
          </ol>
        ) : (
          <div className="grid justify-items-start gap-3">
            <p className="text-sm text-muted-foreground">No photos yet. Upload some or add one by URL below.</p>
            <Button size="sm" variant="ghost" className="min-h-11" disabled={save.saving || pendingPhotos.length > 0} onClick={() => fileInput.current?.click()}>
              <Upload aria-hidden className="size-4" />
              Upload photos
            </Button>
          </div>
        )}
        <form onSubmit={addUrl} className="flex flex-wrap items-center gap-2 border-t border-border pt-4">
          <Input
            aria-label="Photo URL"
            placeholder="https://… or /public-path.webp"
            value={url}
            onChange={(event) => setUrl(event.target.value)}
            className="min-w-60 flex-1"
            required
          />
          <Button type="submit" variant="ghost" className="min-h-11 sm:min-h-9" disabled={save.saving}>
            Add by URL
          </Button>
        </form>
        {fullSize.length > 0 && !save.saving ? (
          <p role="status" className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
            This browser can’t make {fullSize.join(", ")} smaller. Pages with {fullSize.length === 1 ? "it" : "them"} load more slowly.
          </p>
        ) : null}
        <div className="flex justify-end">
          <SaveStatus save={save} />
        </div>
      </div>
    </Section>
  );
}
