"use client";

import { useEffect, useRef, useState } from "react";
import { ScanLine } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  captureFrame,
  readPhoto,
  watchSteadyFrame,
} from "@/lib/intake/capture-document";
import type { DocumentKind, DocumentRead } from "@/lib/intake/document-fields";

interface Props {
  guestKey: string;
  documents: readonly string[];
  fields: readonly { key: string; label: string }[];
  values: Readonly<Record<string, string | number | boolean>>;
  onApply: (values: Record<string, string>) => void;
}

const names: Record<DocumentKind, string> = {
  thaiId: "Thai national ID",
  passport: "Passport",
};

export default function GuestDocumentScan(props: Props) {
  const [open, setOpen] = useState(false);
  const allowed = props.documents.filter(
    (doc): doc is DocumentKind => doc === "thaiId" || doc === "passport",
  );
  if (!allowed.length) return null;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline">
          <ScanLine aria-hidden="true" />
          Scan ID or passport
        </Button>
      </DialogTrigger>
      {open && (
        <ScanSession
          key={props.guestKey}
          {...props}
          allowed={allowed}
          close={() => setOpen(false)}
        />
      )}
    </Dialog>
  );
}

function ScanSession({
  allowed,
  fields,
  values,
  onApply,
  close,
}: Props & { allowed: DocumentKind[]; close: () => void }) {
  const [kind, setKind] = useState(allowed[0]);
  const [busy, setBusy] = useState(false),
    [requesting, setRequesting] = useState(false);
  const [stream, setStream] = useState<MediaStream | null>(null),
    [result, setResult] = useState<DocumentRead | null>(null);
  const [message, setMessage] = useState("");
  const [auto, setAuto] = useState(false);
  const video = useRef<HTMLVideoElement>(null),
    fileInput = useRef<HTMLInputElement>(null);
  const activeStream = useRef<MediaStream | null>(null),
    attempt = useRef<AbortController | null>(null),
    cameraRequest = useRef(0);
  const original = useRef(values);
  const enabledFields = fields.filter((f) =>
    [
      "legalName",
      "documentType",
      "documentNumber",
      "nationality",
      "dateOfBirth",
    ].includes(f.key),
  );
  function stopCamera() {
    cameraRequest.current++;
    activeStream.current?.getTracks().forEach((track) => track.stop());
    activeStream.current = null;
    setStream(null);
    setRequesting(false);
  }
  useEffect(
    () => () => {
      cameraRequest.current++;
      activeStream.current?.getTracks().forEach((track) => track.stop());
      attempt.current?.abort();
    },
    [],
  );
  useEffect(() => {
    if (video.current && stream) video.current.srcObject = stream;
  }, [stream]);
  async function startCamera() {
    stopCamera();
    setResult(null);
    setMessage("");
    setRequesting(true);
    const request = cameraRequest.current;
    try {
      const media = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 } },
        audio: false,
      });
      if (request !== cameraRequest.current) {
        media.getTracks().forEach((track) => track.stop());
        return;
      }
      activeStream.current = media;
      setStream(media);
    } catch {
      if (request === cameraRequest.current)
        setMessage(
          "Camera unavailable. Choose a photo or enter the guest details manually.",
        );
    } finally {
      if (request === cameraRequest.current) setRequesting(false);
    }
  }
  async function read(source: File | HTMLCanvasElement) {
    attempt.current?.abort();
    const controller = new AbortController();
    attempt.current = controller;
    stopCamera();
    setBusy(true);
    setResult(null);
    setMessage("Reading on this device…");
    const timeout = window.setTimeout(() => {
      controller.abort();
      if (attempt.current === controller) {
        setBusy(false);
        setMessage(
          "Reading timed out. Retake the photo or enter the details manually.",
        );
      }
    }, 30000);
    let image: HTMLCanvasElement | undefined;
    try {
      image =
        source instanceof File
          ? await readPhoto(source, kind, controller.signal)
          : source;
      const { readGuestDocument } =
        await import("@/lib/intake/document-reader");
      const next = await readGuestDocument(
        image,
        kind,
        enabledFields.map((f) => f.key),
        controller.signal,
      );
      if (controller.signal.aborted) return;
      if (!Object.keys(next.values).some((k) => k !== "documentType")) {
        setMessage(
          next.warnings[0] ??
            "No approved fields could be read. Retake the photo or enter the details manually.",
        );
        return;
      }
      for (const f of enabledFields)
        if (
          original.current[f.key] !== undefined &&
          original.current[f.key] !== ""
        )
          next.values[f.key] = String(original.current[f.key]);
      setResult(next);
      setMessage(
        "Review the suggestions against the original document. Existing entries have been kept.",
      );
    } catch {
      if (!controller.signal.aborted)
        setMessage(
          "Couldn’t read this photo. Use a clear JPEG, PNG or WebP under 10 MB, or enter the details manually.",
        );
    } finally {
      window.clearTimeout(timeout);
      if (image) {
        image.width = 0;
        image.height = 0;
      }
      if (attempt.current === controller && !controller.signal.aborted)
        setBusy(false);
    }
  }
  function capture() {
    const frame = video.current;
    if (!frame?.videoWidth) return;
    try {
      void read(
        captureFrame(frame, frame.videoWidth, frame.videoHeight, kind, true),
      );
    } catch {
      setMessage(
        "Capture failed. Choose a photo or enter the details manually.",
      );
    }
  }
  const captureRef = useRef(capture);
  useEffect(() => {
    captureRef.current = capture;
  });
  useEffect(() => {
    if (auto && stream && video.current)
      return watchSteadyFrame(video.current, () => captureRef.current());
  }, [auto, stream]);
  return (
    <DialogContent
      onPaste={(e) => {
        const file = e.clipboardData.files[0];
        if (file && !busy) {
          e.preventDefault();
          void read(file);
        }
      }}
    >
      <DialogHeader>
        <DialogTitle>Scan guest document</DialogTitle>
        <DialogDescription>
          Read a document on this device and review its details before applying
          them to the selected guest.
        </DialogDescription>
      </DialogHeader>
      <label className="grid gap-1 text-sm">
        Document type
        <select
          className="rounded-md border bg-background p-2"
          value={kind}
          disabled={busy}
          onChange={(e) => {
            stopCamera();
            setKind(e.target.value as DocumentKind);
            setResult(null);
            setMessage("");
          }}
        >
          {allowed.map((doc) => (
            <option key={doc} value={doc}>
              {names[doc]}
            </option>
          ))}
        </select>
      </label>
      {stream && (
        <div className="grid gap-2">
          <div className="relative overflow-hidden rounded-lg bg-black">
            <video
              ref={video}
              autoPlay
              muted
              playsInline
              className="block w-full"
              aria-label="Live document camera"
            />
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 flex items-center justify-center"
            >
              <div
                className="rounded-lg border-2 border-white"
                style={{
                  aspectRatio: kind === "passport" ? 1.42 : 1.586,
                  width: "88%",
                  maxHeight: "88%",
                  maxWidth: "88%",
                  objectFit: "contain",
                }}
              />
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            Centre the complete document inside the frame and avoid glare.
          </p>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={auto}
              onChange={(e) => setAuto(e.target.checked)}
            />
            Capture when held steady
          </label>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={busy || requesting}
          onClick={stream ? capture : () => void startCamera()}
        >
          {stream
            ? "Capture photo"
            : requesting
              ? "Opening camera…"
              : "Use camera"}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={() => fileInput.current?.click()}
        >
          Choose photo
        </Button>
        <input
          hidden
          ref={fileInput}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void read(file);
          }}
        />
      </div>
      <p role="status" className="text-sm text-muted-foreground">
        {message || "You can also paste a photo here."}
      </p>
      {result && (
        <div className="grid gap-2">
          {result.warnings.map((w) => (
            <p key={w} className="text-sm font-medium">
              {w}
            </p>
          ))}
          {enabledFields
            .filter((f) => f.key in result.values)
            .map((f) => (
              <label key={f.key} className="grid gap-1 text-sm">
                {f.label}
                {f.key === "documentType" ? (
                  <span>
                    {names[result.values[f.key] as DocumentKind] ??
                      result.values[f.key]}
                  </span>
                ) : (
                  <Input
                    type={f.key === "dateOfBirth" ? "date" : "text"}
                    value={result.values[f.key]}
                    autoComplete="off"
                    onChange={(e) =>
                      setResult({
                        ...result,
                        values: { ...result.values, [f.key]: e.target.value },
                      })
                    }
                  />
                )}
              </label>
            ))}
        </div>
      )}
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline">
            Cancel
          </Button>
        </DialogClose>
        <Button
          type="button"
          disabled={busy || !result}
          onClick={() => {
            if (result) {
              onApply({ ...result.values });
              close();
            }
          }}
        >
          Use details for this guest
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
