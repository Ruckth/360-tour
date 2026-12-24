import { CameraOff } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";
import { useTranslations } from "use-intl";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { scanProblem, type ScanProblem } from "@/lib/camera-problem";
import { createBarcodeReader } from "./camera-support";

/** Between looks at the picture. */
const LOOK_MS = 150;

function stopStream(stream: MediaStream | null) {
  for (const track of stream?.getTracks() ?? []) track.stop();
}

/** Loaded on the first tap. Owns the stream, so closing it also stops a camera still waiting for permission. */
export default function BarcodeScanDialog({ formats, onDecode, onClose, onClosed }: {
  formats: string[];
  onDecode: (code: string) => void;
  onClose: () => void;
  /** After the window is gone, so what the code opens can take the focus. */
  onClosed: (event: Event) => void;
}) {
  const t = useTranslations("Commerce.stock.scan.camera");
  // State, not a ref: the dialog portal mounts its content after this component's first render.
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  const [state, setState] = useState<"starting" | "scanning" | ScanProblem>("starting");
  const [attempt, setAttempt] = useState(0);
  const decode = useEffectEvent(onDecode);
  const close = useEffectEvent(onClose);

  useEffect(() => {
    if (!video) return;
    let stopped = false;
    let stream: MediaStream | null = null;
    let next = 0;
    const stop = () => {
      stopped = true;
      window.clearTimeout(next);
      stopStream(stream);
      stream = null;
      video.srcObject = null;
    };
    // Close when hidden, so a camera restart goes through our own error handling.
    const onVisibilityChange = () => {
      if (!document.hidden) return;
      stop();
      close();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    (async () => {
      const media = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: "environment" } } });
      if (stopped) return stopStream(media);
      stream = media;
      // eslint-disable-next-line react-hooks/immutability -- attaching the camera stream to the <video> DOM node is the external sync this effect owns
      video.srcObject = media;
      await video.play();
      if (stopped) return;
      const reader = createBarcodeReader(formats);
      setState("scanning");
      const look = async () => {
        // A frame that can't be read (the video is still starting) is simply looked at again.
        const found = await reader.detect(video).catch(() => []);
        if (stopped) return;
        const code = (found.find((item) => item.format !== "qr_code") ?? found[0])?.rawValue.trim();
        if (code) {
          stop();
          decode(code);
          return;
        }
        next = window.setTimeout(() => void look(), LOOK_MS);
      };
      await look();
    })().catch((error: unknown) => {
      if (stopped) return;
      stop();
      setState(scanProblem(error));
    });

    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      stop();
    };
  }, [video, attempt, formats]);

  const problem = state === "starting" || state === "scanning" ? null : state;

  return (
    <Dialog open onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent className="max-w-md" data-testid="barcode-scan-dialog" onCloseAutoFocus={onClosed}>
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>
        <div className="relative aspect-[4/3] w-full overflow-hidden rounded-lg bg-black">
          {/* Never `hidden`: Safari stops a hidden video's stream, so problems cover it instead. */}
          <video ref={setVideo} aria-label={t("view")} muted playsInline disablePictureInPicture className="size-full object-cover" />
          {state === "scanning" ? (
            <div aria-hidden className="pointer-events-none absolute inset-x-[8%] inset-y-[30%] rounded-xl border-2 border-gold shadow-[0_0_0_9999px_rgb(0_0_0/0.35)]" />
          ) : null}
          {state === "starting" ? (
            <div className="absolute inset-0 grid place-items-center text-white">
              <Spinner aria-hidden label={t("starting")} className="size-6 text-current" />
            </div>
          ) : null}
          {problem ? (
            <div className="absolute inset-0 grid place-items-center bg-muted p-4 text-muted-foreground">
              <CameraOff aria-hidden className="size-8" />
            </div>
          ) : null}
        </div>
        {problem ? (
          <p role="alert" data-testid="barcode-scan-problem" className="text-sm text-destructive [overflow-wrap:anywhere]">{t(problem)}</p>
        ) : (
          <p aria-live="polite" className="text-sm text-muted-foreground">{state === "scanning" ? t("scanning") : t("starting")}</p>
        )}
        <DialogFooter>
          {problem === "denied" || problem === "inUse" || problem === "failed" ? (
            <Button type="button" className="min-h-11" onClick={() => { setState("starting"); setAttempt((value) => value + 1); }}>{t("tryAgain")}</Button>
          ) : null}
          <Button type="button" variant="outline" className="min-h-11" onClick={onClose}>{t("cancel")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
