import Image from "@/platform/image";
import { useMemo, useState } from "react";
import { cn } from "@/lib/utils";

export function PropertyImage({
  src,
  images,
  fallbackImages = [],
  alt,
  name = alt,
  className,
  imgClassName,
  priority,
  fetchPriority,
  occluded,
  sizes = "100vw",
}: {
  src?: string;
  images?: string[];
  fallbackImages?: string[];
  alt: string;
  /** Whose picture it is, written on the card that stands in when there is none. */
  name?: string;
  className?: string;
  imgClassName?: string;
  priority?: boolean;
  fetchPriority?: "auto" | "high" | "low";
  /** Covered by an overlay at first paint (a direct `?tour=1` open): keep the priority image's exact URL and
   * quality, but drop its high-priority preload so the overlay's own assets go first. */
  occluded?: boolean;
  sizes?: string;
}) {
  const candidates = useMemo(
    () => Array.from(new Set([src, ...(images ?? []), ...fallbackImages].filter(Boolean) as string[])),
    [fallbackImages, images, src],
  );
  const candidateKey = candidates.join("\u0000");
  // Failed images are skipped; a new candidate list starts again from its first image.
  const [failed, setFailed] = useState({ candidateKey, index: 0 });
  const index = failed.candidateKey === candidateKey ? failed.index : 0;
  const currentSrc = candidates[index];

  return (
    <div className={cn("relative h-full w-full overflow-hidden bg-muted", className)}>
      {currentSrc ? (
        <Image
          src={currentSrc}
          alt={alt}
          fill
          priority={priority && !occluded}
          quality={priority ? 82 : 72}
          loading={priority ? "eager" : undefined}
          fetchPriority={priority && occluded ? "low" : fetchPriority}
          sizes={sizes}
          className={cn(
            "object-cover",
            imgClassName,
          )}
          onError={() =>
            setFailed((current) => ({
              candidateKey,
              index: Math.min((current.candidateKey === candidateKey ? current.index : 0) + 1, candidates.length),
            }))
          }
        />
      ) : (
        // No photo: a calm card with the resort's mark and whose it is. Small boxes keep the mark only.
        <div className="@container flex h-full w-full flex-col items-center justify-center gap-2 bg-muted p-2 text-center">
          <Image src="/favicon.svg" alt="" width={40} height={40} className="size-10 shrink-0 rounded-lg @max-[5rem]:size-8" />
          {name ? <span className="line-clamp-2 font-serif text-base font-medium text-foreground @max-[7rem]:sr-only">{name}</span> : null}
        </div>
      )}
    </div>
  );
}
