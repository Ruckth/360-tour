"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ScanLine } from "lucide-react";
import { scanLatencyBucket, type ScanCorrection, type ScanDevice, type ScanEvent, type ScanFallback, type ScanOutcome } from "convex/shared/guestDocumentScanMetrics";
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
  onMetric: (document: DocumentKind, device: ScanDevice, event: ScanEvent) => void;
}

const correctionFields: readonly ScanCorrection[] = ["legalName", "documentNumber", "nationality", "dateOfBirth"];

type ReviewedDocument = { kind: DocumentKind; number: string; legalName: string; edits: Record<string, string> };

function normalizedNumber(value: string | number | boolean | undefined) {
  return String(value ?? "").replace(/[ -]/g, "").toUpperCase();
}

function releaseCanvas(canvas: HTMLCanvasElement | null | undefined) {
  if (!canvas) return;
  canvas.width = 0;
  canvas.height = 0;
}

type ScanMeasurement = { document: DocumentKind; device: ScanDevice; started: number; elapsed?: number };

function deviceClass(): ScanDevice {
  return window.matchMedia("(pointer: coarse)").matches ? "touch" : "pointer";
}

function reportAttempt(measurement: ScanMeasurement, onMetric: Props["onMetric"], outcome: ScanOutcome, corrections: ScanCorrection[] = []) {
  onMetric(measurement.document, measurement.device, {
    type: "attempt", outcome, corrections,
    latency: scanLatencyBucket(measurement.elapsed ?? performance.now() - measurement.started),
  });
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
          key={props.guestKey + allowed.join(",")}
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
  onMetric,
  close,
}: Props & { allowed: DocumentKind[]; close: () => void }) {
  const [kind, setKind] = useState(allowed.find((doc) => doc === values.documentType) ?? allowed[0]);
  const guideAspect = kind === "passport" ? 1.42 : 1.586;
  const [busy, setBusy] = useState(false),
    [requesting, setRequesting] = useState(false);
  const [stream, setStream] = useState<MediaStream | null>(null),
    [result, setResult] = useState<DocumentRead | null>(null);
  const [message, setMessage] = useState("");
  const [auto, setAuto] = useState(false);
  const [fallback, setFallback] = useState<ScanFallback>("other");
  const video = useRef<HTMLVideoElement>(null),
    fileInput = useRef<HTMLInputElement>(null);
  const activeStream = useRef<MediaStream | null>(null),
    attempt = useRef<AbortController | null>(null),
    cameraRequest = useRef(0);
  const original = useRef(values);
  const preview = useRef<HTMLCanvasElement>(null);
  const activeImage = useRef<HTMLCanvasElement | null>(null);
  const readTimers = useRef<number[]>([]);
  const attachPreview = useCallback((canvas: HTMLCanvasElement | null) => {
    if (!canvas) releaseCanvas(preview.current);
    preview.current = canvas;
  }, []);
  const reviewed = useRef<ReviewedDocument | null>(null);
  const measurement = useRef<ScanMeasurement | null>(null);
  const metricSink = useRef(onMetric);
  const suggested = useRef<Record<string, string> | null>(null);
  const enabledFields = fields.filter((f) =>
    [
      "legalName",
      "documentType",
      "documentNumber",
      "nationality",
      "dateOfBirth",
    ].includes(f.key),
  );
  function finishAttempt(outcome: ScanOutcome, corrections: ScanCorrection[] = []) {
    const pending = measurement.current;
    measurement.current = null;
    suggested.current = null;
    if (pending) reportAttempt(pending, metricSink.current, outcome, corrections);
  }
  const discardRead = useCallback(() => {
    attempt.current?.abort();
    attempt.current = null;
    readTimers.current.forEach((timer) => window.clearTimeout(timer));
    readTimers.current = [];
    releaseCanvas(activeImage.current);
    activeImage.current = null;
    releaseCanvas(preview.current);
  }, []);
  const releaseCamera = useCallback(() => {
    cameraRequest.current++;
    activeStream.current?.getTracks().forEach((track) => track.stop());
    activeStream.current = null;
  }, []);
  function stopCamera() {
    releaseCamera();
    setStream(null);
    setRequesting(false);
  }
  useEffect(() => {
    metricSink.current = onMetric;
  }, [onMetric]);
  useEffect(() => {
    return () => {
      releaseCamera();
      discardRead();
      reviewed.current = null;
      const pending = measurement.current;
      measurement.current = null;
      suggested.current = null;
      if (pending) reportAttempt(pending, metricSink.current, "cancelled");
    };
  }, [discardRead, releaseCamera]);
  useEffect(() => {
    const player = video.current;
    if (!player || !stream) return;
    player.srcObject = stream;
    return () => { player.srcObject = null; };
  }, [stream]);
  async function startCamera() {
    discardRead();
    stopCamera();
    finishAttempt("retaken");
    setResult(null);
    setFallback("other");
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
      if (request === cameraRequest.current) {
        setFallback("cameraUnavailable");
        setMessage(
          "Camera unavailable. Choose a photo or enter the guest details manually.",
        );
      }
    } finally {
      if (request === cameraRequest.current) setRequesting(false);
    }
  }
  async function read(source: File | HTMLCanvasElement) {
    discardRead();
    finishAttempt("retaken");
    const controller = new AbortController();
    const pending: ScanMeasurement = { document: kind, device: deviceClass(), started: performance.now() };
    measurement.current = pending;
    attempt.current = controller;
    stopCamera();
    setBusy(true);
    setFallback("other");
    setResult(null);
    setMessage("Reading on this device…");
    const waiting = window.setTimeout(() => {
      if (!controller.signal.aborted) setMessage("Still reading. You can wait, or choose Enter manually.");
    }, 3000);
    const timeout = window.setTimeout(() => {
      if (attempt.current === controller) {
        discardRead();
        finishAttempt("timeout");
        setFallback("timeout");
        setBusy(false);
        setMessage(
          "Reading timed out. Retake the photo or enter the details manually.",
        );
      }
    }, 30000);
    readTimers.current = [waiting, timeout];
    let image: HTMLCanvasElement | undefined;
    try {
      image =
        source instanceof File
          ? await readPhoto(source, kind, controller.signal)
          : source;
      if (controller.signal.aborted || attempt.current !== controller) return;
      activeImage.current = image;
      const { readGuestDocument } =
        await import("@/lib/intake/document-reader");
      if (controller.signal.aborted || attempt.current !== controller) return;
      const next = await readGuestDocument(
        image,
        kind,
        enabledFields.map((f) => f.key),
        controller.signal,
      );
      if (controller.signal.aborted || attempt.current !== controller) return;
      if (measurement.current === pending) measurement.current.elapsed = performance.now() - pending.started;
      if (!Object.keys(next.values).some((k) => k !== "documentType")) {
        finishAttempt("unreadable");
        setFallback("unreadable");
        setMessage(
          next.warnings[0] ??
            "No approved fields could be read. Retake the photo or enter the details manually.",
        );
        return;
      }
      const previousType = original.current.documentType;
      const previousNumber = normalizedNumber(original.current.documentNumber);
      const scannedNumber = normalizedNumber(next.values.documentNumber);
      if ((previousType && previousType !== kind) || (previousNumber && previousNumber !== scannedNumber)) {
        finishAttempt("unreadable");
        setFallback("unreadable");
        setMessage("This document could not be matched to the guest’s current entry. Check the selected guest and registration form, then scan again.");
        return;
      }
      if (preview.current) {
        preview.current.width = image.width;
        preview.current.height = image.height;
        preview.current.getContext("2d")?.drawImage(image, 0, 0);
      }
      const scannerSuggestions = { ...next.values };
      const scannedName = next.values.legalName?.normalize("NFKC").trim().replace(/\s+/g, " ").toUpperCase() ?? "";
      const priorReview = reviewed.current;
      const matchesPrior = priorReview && scannedNumber && scannedName && priorReview.kind === kind &&
        priorReview.number === scannedNumber && priorReview.legalName === scannedName;
      const edits = matchesPrior ? { ...priorReview.edits } : {};
      for (const field of enabledFields) {
        const existing = original.current[field.key];
        if (existing !== undefined && existing !== "") {
          next.values[field.key] = String(existing);
          delete scannerSuggestions[field.key];
        }
        if (edits[field.key] !== undefined && next.values[field.key] !== undefined) {
          next.values[field.key] = edits[field.key];
        }
      }
      reviewed.current = scannedNumber && scannedName ? { kind, number: scannedNumber, legalName: scannedName, edits } : null;
      suggested.current = scannerSuggestions;
      setResult(next);
      setMessage(
        "Review the suggestions against the original document. Existing entries have been kept.",
      );
    } catch {
      if (!controller.signal.aborted) {
        finishAttempt("unreadable");
        setFallback("unreadable");
        setMessage(
          "Couldn’t read this photo. Use a clear JPEG, PNG or WebP under 10 MB, or enter the details manually.",
        );
      }
    } finally {
      window.clearTimeout(waiting);
      window.clearTimeout(timeout);
      if (activeImage.current === image) activeImage.current = null;
      releaseCanvas(image);
      if (attempt.current === controller && !controller.signal.aborted) {
        attempt.current = null;
        readTimers.current = [];
        setBusy(false);
      }
    }
  }
  function capture() {
    const frame = video.current;
    if (!frame?.videoWidth) return;
    const started = performance.now();
    try {
      void read(
        captureFrame(frame, frame.videoWidth, frame.videoHeight, kind, true),
      );
    } catch {
      reportAttempt({ document: kind, device: deviceClass(), started }, metricSink.current, "unreadable");
      setFallback("unreadable");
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
            discardRead();
            stopCamera();
            finishAttempt("retaken");
            reviewed.current = null;
            setFallback("other");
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
              style={{ containerType: "size" }}
            >
              <div
                className="rounded-lg border-2 border-white"
                style={{
                  // Same centered 88% aspect-fit rectangle as captureFrame.
                  aspectRatio: guideAspect,
                  width: `min(88cqw, ${88 * guideAspect}cqh)`,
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
      <canvas hidden={!result} ref={attachPreview} aria-label="Captured document for review" className="max-h-48 max-w-full rounded-md object-contain" />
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
                {f.label}{f.key === "legalName" && <span className="text-xs font-normal text-amber-700 dark:text-amber-300">Check spelling against the document</span>}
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
                    onChange={(e) => {
                      const value = e.target.value;
                      if (reviewed.current && f.key !== "documentNumber") reviewed.current.edits[f.key] = value;
                      setResult({ ...result, values: { ...result.values, [f.key]: value } });
                    }}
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
        <Button type="button" variant="outline" onClick={() => {
          discardRead();
          stopCamera();
          finishAttempt("cancelled");
          metricSink.current(kind, deviceClass(), { type: "manualFallback", reason: fallback });
          close();
        }}>Enter manually</Button>
        <Button
          type="button"
          disabled={busy || !result}
          onClick={() => {
            if (result) {
              const corrections = correctionFields.filter((key) => suggested.current?.[key] !== undefined &&
                suggested.current[key] !== result.values[key]);
              finishAttempt("applied", corrections);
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
