import { useState } from "react";
import { ScanLine } from "lucide-react";
import type { RefObject, SyntheticEvent } from "react";
import { documentAspect, guidePercent } from "@/lib/intake/capture-document";
import type { DocumentKind } from "@/lib/intake/document-fields";

interface Props {
  stream: MediaStream | null;
  video: RefObject<HTMLVideoElement | null>;
  kind: DocumentKind;
  requesting: boolean;
  onReady: () => void;
}

export function DocumentViewfinder({ stream, video, kind, requesting, onReady }: Props) {
  const [aspect, setAspect] = useState(4 / 3);
  const guide = documentAspect[kind];

  function updateFrame(event: SyntheticEvent<HTMLVideoElement>) {
    const player = event.currentTarget;
    if (!player.videoWidth || !player.videoHeight) return;
    setAspect(player.videoWidth / player.videoHeight);
    if (player.readyState >= 2) onReady();
  }

  return (
    <div
      className="relative grid w-full max-h-[50dvh] md:max-h-[min(40dvh,22rem)] place-items-center overflow-hidden rounded-xl bg-stone-950 text-stone-100"
      style={{ containerType: "size", aspectRatio: stream ? aspect : documentAspect[kind] }}
    >
      {stream ? (
        <div
          className="relative"
          style={{ aspectRatio: aspect, width: `min(100cqw, ${aspect * 100}cqh)` }}
        >
          <video
            ref={video}
            muted
            playsInline
            autoPlay
            aria-label="Live document camera"
            className="block size-full"
            onLoadedData={updateFrame}
            onResize={updateFrame}
            onCanPlay={updateFrame}
            onPlaying={updateFrame}
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 grid place-items-center"
            style={{ containerType: "size" }}
          >
            <div
              className="relative rounded-md border-2 border-lime-200 shadow-[0_0_0_100vmax_#0004]"
              style={{
                aspectRatio: guide,
                width: `min(${guidePercent}cqw, ${guidePercent * guide}cqh)`,
              }}
            />
          </div>
        </div>
      ) : (
        <div className="grid justify-items-center gap-2 text-sm text-stone-300">
          <ScanLine className="size-9 text-lime-200" aria-hidden="true" />
          {requesting ? "Opening camera…" : "Camera preview"}
        </div>
      )}
    </div>
  );
}
