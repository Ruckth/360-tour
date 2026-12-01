"use client";

import { useCallback, useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { Camera, ImagePlus, LoaderCircle, RotateCcw, ScanLine, TriangleAlert } from "lucide-react";
import { scanLatencyBucket, type ScanCorrection, type ScanDevice, type ScanEvent, type ScanFallback, type ScanOutcome } from "convex/shared/guestDocumentScanMetrics";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  DocumentPhotoError,
  captureFrame,
  readPhoto,
  watchSteadyFrame,
} from "@/lib/intake/capture-document";
import type { DocumentKind, DocumentRead } from "@/lib/intake/document-fields";

import { scanProblem, type ScanProblem } from "@/lib/camera-problem";
import { reconcileDocumentRead, type ReviewedDocument } from "@/lib/intake/review-document";
import { DocumentViewfinder } from "./DocumentViewfinder";

interface Props {
  guestContext?: string;
  focusManualField?: () => boolean;
  guestKey: string;
  documents: readonly string[];
  fields: readonly { key: string; label: string }[];
  values: Readonly<Record<string, string | number | boolean>>;
  onApply: (values: Record<string, string>) => void;
  onMetric: (document: DocumentKind, device: ScanDevice, event: ScanEvent) => void;
}

const correctionFields: readonly ScanCorrection[] = ["legalName", "documentNumber", "nationality", "dateOfBirth"];

type Phase =
  | { step: "idle" | "starting" }
  | { step: "camera"; stream: MediaStream; ready: boolean }
  | { step: "reading"; slow: boolean }
  | { step: "review"; result: DocumentRead }
  | { step: "problem"; message: string; fallback: ScanFallback };

const pausedCamera = {
  step: "problem", message: "Camera paused. Use camera to resume.", fallback: "cameraUnavailable",
} as const;

const cameraMessages: Record<ScanProblem, string> = {
  denied: "Allow camera access in your browser settings, then try again. You can also choose a photo.",
  inUse: "The camera is busy. Close the other camera app and try again.",
  insecure: "This page needs a secure connection to use the camera. Choose a photo or enter details manually.",
  noCamera: "No camera is available. Choose a document photo or enter the details manually.",
  failed: "The camera could not start. Try again, choose a photo, or enter the details manually.",
};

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
  if (!allowed.length || (props.values.documentType && !allowed.some(doc => doc === props.values.documentType))) return null;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" className="min-h-11">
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
  allowed, guestContext, focusManualField,
  fields,
  values,
  onApply,
  onMetric,
  close,
}: Props & { allowed: DocumentKind[]; close: () => void }) {
  const [kind, setKind] = useState(allowed.find((doc) => doc === values.documentType) ?? allowed[0]);
  const [phase, setPhase] = useState<Phase>({ step: "idle" });
  const [auto, setAuto] = useState(false);
  const stream = phase.step === "camera" ? phase.stream : null;
  const result = phase.step === "review" ? phase.result : null;
  const busy = phase.step === "reading";
  const title = useRef<HTMLHeadingElement>(null);
  const hintId = useId();
  const usingManualEntry = useRef(false);
  const video = useRef<HTMLVideoElement>(null),
    fileInput = useRef<HTMLInputElement>(null);
  const activeStream = useRef<MediaStream | null>(null),
    attempt = useRef<AbortController | null>(null),
    cameraRequest = useRef(0);
  const trackListeners = useRef<AbortController | null>(null);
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
    trackListeners.current?.abort();
    trackListeners.current = null;
    activeStream.current?.getTracks().forEach((track) => track.stop());
    activeStream.current = null;
  }, []);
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
    releaseCamera();
    finishAttempt("retaken");
    setPhase({ step: "starting" });
    const request = cameraRequest.current;
    try {
      if (window.isSecureContext === false || !navigator.mediaDevices?.getUserMedia) {
        const reason = window.isSecureContext === false ? "insecure" : "noCamera";
        setPhase({ step: "problem", message: cameraMessages[reason], fallback: "cameraUnavailable" });
        return;
      }
      const media = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 } },
        audio: false,
      });
      if (request !== cameraRequest.current) {
        media.getTracks().forEach((track) => track.stop());
        return;
      }
      const tracks = media.getVideoTracks();
      if (document.hidden || !tracks.length || tracks.some(track => track.readyState === "ended")) {
        media.getTracks().forEach(track => track.stop());
        setPhase(pausedCamera);
        return;
      }
      activeStream.current = media;
      const listeners = new AbortController();
      trackListeners.current = listeners;
      for (const track of tracks) {
        track.addEventListener("ended", () => {
          if (activeStream.current !== media) return;
          releaseCamera();
          setPhase(pausedCamera);
        }, { signal: listeners.signal });
      }
      setPhase({ step: "camera", stream: media, ready: false });
    } catch (error) {
      if (request === cameraRequest.current) {
        setPhase({ step: "problem", fallback: "cameraUnavailable", message: cameraMessages[scanProblem(error)] });
      }
    }
  }
  const startOnTouch = useEffectEvent(() => {
    if (deviceClass() === "touch" && !document.hidden) void startCamera();
  });
  useEffect(() => {
    // The staff member has tapped Scan. A cancelled mount (including Strict Mode)
    // must not open a second permission prompt.
    let mounted = true;
    queueMicrotask(() => { if (mounted) startOnTouch(); });
    return () => { mounted = false; };
  }, []);
  const pauseCamera = useEffectEvent(() => {
    if (!activeStream.current && phase.step !== "starting") return;
    releaseCamera();
    setPhase(pausedCamera);
  });
  useEffect(() => {
    const hidden = () => { if (document.hidden) pauseCamera(); };
    document.addEventListener("visibilitychange", hidden);
    return () => document.removeEventListener("visibilitychange", hidden);
  }, []);
  useEffect(() => {
    if (phase.step === "review") title.current?.focus({ preventScroll: true });
  }, [phase.step]);
  async function read(source: File | HTMLCanvasElement) {
    discardRead();
    finishAttempt("retaken");
    const controller = new AbortController();
    const pending: ScanMeasurement = { document: kind, device: deviceClass(), started: performance.now() };
    measurement.current = pending;
    attempt.current = controller;
    releaseCamera();
    setPhase({ step: "reading", slow: false });
    const waiting = window.setTimeout(() => {
      if (!controller.signal.aborted) setPhase({ step: "reading", slow: true });
    }, 3000);
    const timeout = window.setTimeout(() => {
      if (attempt.current === controller) {
        discardRead();
        finishAttempt("timeout");
        setPhase({ step: "problem", fallback: "timeout", message: "Reading timed out. Try a clearer photo or enter the details manually." });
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
      if (preview.current) {
        preview.current.width = image.width;
        preview.current.height = image.height;
        preview.current.getContext("2d")?.drawImage(image, 0, 0);
      }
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
        releaseCanvas(preview.current);
        setPhase({ step: "problem", fallback: "unreadable", message: next.warnings[0] ?? "No guest details could be read. Retake the photo or enter them manually." });
        return;
      }
      const match = reconcileDocumentRead(kind, next, original.current, reviewed.current, enabledFields);
      if (!match) {
        finishAttempt("unreadable");
        releaseCanvas(preview.current);
        setPhase({ step: "problem", fallback: "unreadable", message: "This document could not be matched to the guest’s current entry. Check the selected guest and scan again." });
        return;
      }
      reviewed.current = match.reviewed;
      suggested.current = match.suggested;
      setPhase({ step: "review", result: match.result });
    } catch (error) {
      if (!controller.signal.aborted) {
        finishAttempt("unreadable");
        releaseCanvas(preview.current);
        const message = error instanceof DocumentPhotoError ? error.message : "Couldn’t read the document. Try another photo or enter the details manually.";
        setPhase({ step: "problem", fallback: "unreadable", message });
      }
    } finally {
      window.clearTimeout(waiting);
      window.clearTimeout(timeout);
      if (activeImage.current === image) activeImage.current = null;
      releaseCanvas(image);
      if (attempt.current === controller && !controller.signal.aborted) {
        attempt.current = null;
        readTimers.current = [];
      }
    }
  }
  function capture() {
    const frame = video.current;
    if (phase.step !== "camera" || !phase.ready || !frame || frame.readyState < 2 || !frame.videoWidth || !frame.videoHeight) return;
    const started = performance.now();
    try {
      void read(
        captureFrame(frame, frame.videoWidth, frame.videoHeight, kind, true),
      );
    } catch {
      reportAttempt({ document: kind, device: deviceClass(), started }, metricSink.current, "unreadable");
      releaseCamera();
      setPhase({ step: "problem", fallback: "unreadable", message: "Capture failed. Try the camera again or choose a photo." });
    }
  }
  const captureSteady = useEffectEvent(capture);
  const cameraReady = phase.step === "camera" && phase.ready;
  useEffect(() => {
    if (auto && cameraReady && video.current) return watchSteadyFrame(video.current, kind, () => captureSteady());
  }, [auto, cameraReady, kind]);

  function manualEntry() {
    usingManualEntry.current = true;
    finishAttempt("cancelled");
    metricSink.current(kind, deviceClass(), { type: "manualFallback", reason: phase.step === "problem" ? phase.fallback : "other" });
    close();
  }
  function apply() {
    if (!result) return;
    const corrections = correctionFields.filter(key => suggested.current?.[key] !== undefined && suggested.current[key] !== result.values[key]);
    finishAttempt("applied", corrections);
    onApply({ ...result.values });
    close();
  }
  return (
    <DialogContent showCloseButton={false}
      onCloseAutoFocus={event => { if (usingManualEntry.current && focusManualField?.()) event.preventDefault(); }}
      className={cn("flex max-h-[90dvh] flex-col gap-0 overflow-hidden p-0 max-md:h-dvh max-md:max-h-dvh max-md:rounded-none max-md:pb-0",
        !result && "dark border-emerald-950 bg-[#102421] text-stone-100")}
      onPaste={e => {
        const file = e.clipboardData.files[0];
        if (file && !busy) { e.preventDefault(); void read(file); }
      }}>
      <div className="flex shrink-0 items-center justify-between gap-2 border-b px-4 py-3 max-md:pt-[max(.75rem,env(safe-area-inset-top))]">
        <DialogHeader className="gap-1 pe-0">
          <DialogTitle asChild><h2 ref={title} tabIndex={-1} className="outline-none">{result ? "Review guest details" : "Scan guest document"}</h2></DialogTitle>
          <DialogDescription>{guestContext ?? "Guest registration"}</DialogDescription>
        </DialogHeader>
        <DialogClose asChild><Button type="button" variant="ghost" className="min-h-11">Cancel</Button></DialogClose>
      </div>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 py-3 md:flex-auto">
        {!result && !busy && (
          <>
            <div className="flex min-h-11 items-center justify-between gap-3">
              <span className="text-sm text-muted-foreground">Document type</span>
              {allowed.length > 1 && !values.documentType ? (
                <select aria-label="Document type" className="min-h-11 rounded-md border bg-background px-2 text-base"
                  value={kind} onChange={e => {
                    discardRead(); finishAttempt("retaken"); reviewed.current = null;
                    setKind(e.target.value as DocumentKind);
                    if (!stream && phase.step !== "starting") setPhase({ step: "idle" });
                  }}>
                  {allowed.map(doc => <option key={doc} value={doc}>{names[doc]}</option>)}
                </select>
              ) : <span className="font-medium">{names[kind]}</span>}
            </div>
            <DocumentViewfinder stream={stream} video={video} kind={kind} requesting={phase.step === "starting"}
              onReady={() => setPhase(old => old.step === "camera" && !old.ready ? { ...old, ready: true } : old)} />
          </>
        )}
        <div hidden={!busy && !result} className="text-center">
          <div className="relative inline-grid max-w-full overflow-hidden rounded-lg align-top">
            <canvas hidden={!busy && !result} ref={attachPreview} role="img" aria-label="Captured document for review"
              className={cn("max-h-[29dvh] max-w-full object-contain", busy && "max-h-[51dvh]")} />
            {busy && <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-[16%] h-px bg-lime-200 shadow-[0_0_8px_2px_#d9f99d] motion-safe:animate-pulse" />}
          </div>
        </div>
        {phase.step === "problem" ? <p role="alert" className="rounded-md bg-muted p-3 text-sm">{phase.message}</p> :
          <p role="status" className="text-sm text-muted-foreground">
            {busy ? (phase.slow ? "Still reading on this device. You can switch to manual entry." : "Reading on this device…") :
              result ? "Compare the suggestions with the original before using them." :
              stream ? "Keep the whole document inside the guide and avoid glare." : "Use the camera, choose a photo, or paste an image."}
          </p>}
        {stream && <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" checked={auto} onChange={e => setAuto(e.target.checked)} />Capture when held steady
        </label>}
        {result && (
          <div className="space-y-3">
            {result.warnings.map(w => <p key={w} role="alert" className="flex items-start gap-2 rounded-md bg-amber-100 p-2 text-sm text-amber-950 dark:bg-amber-950 dark:text-amber-100"><TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />{w}</p>)}
            {enabledFields.filter(f => f.key in result.values || f.key === "legalName").map(f => (
              <div key={f.key} className="grid gap-1">
                {f.key === "documentType" ? <p className="flex justify-between text-sm"><span>{f.label}</span>{names[kind]}</p> : <>
                  <label htmlFor={hintId + f.key} className="text-sm font-medium">{f.label}</label>
                  <Input id={hintId + f.key} type={f.key === "dateOfBirth" ? "date" : "text"}
                    value={result.values[f.key] ?? ""} autoComplete="off" aria-describedby={f.key === "legalName" ? hintId : undefined}
                    onChange={e => {
                      const value = e.target.value;
                      if (reviewed.current && f.key !== "documentNumber") reviewed.current.edits[f.key] = value;
                      setPhase({ step: "review", result: { ...result, values: { ...result.values, [f.key]: value } } });
                    }} />
                  {f.key === "legalName" && <small id={hintId} className="text-muted-foreground">Check spelling against the printed name.</small>}
                </>}
              </div>
            ))}
          </div>
        )}
        <input hidden ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp" onChange={e => {
          const file = e.target.files?.[0]; e.target.value = ""; if (file) void read(file);
        }} />
      </div>
      <div className="shrink-0 space-y-1 border-t px-4 py-2 max-md:pb-[max(.5rem,env(safe-area-inset-bottom))]">
        {result ? <Button type="button" className="min-h-11 w-full" onClick={apply}>Use details for this guest</Button> :
          <Button type="button" className="min-h-12 w-full rounded-full bg-lime-100 text-emerald-950 hover:bg-lime-200" disabled={busy || phase.step === "starting" || (phase.step === "camera" && !phase.ready)}
            onClick={stream ? capture : () => void startCamera()}>
            {busy || phase.step === "starting" ? <LoaderCircle aria-hidden="true" className="motion-safe:animate-spin" /> : <Camera aria-hidden="true" />}
            {busy ? "Reading document…" : phase.step === "starting" ? "Opening camera…" : stream ? "Capture photo" : "Use camera"}
          </Button>}
        <div className="flex flex-wrap items-center justify-around gap-x-1">
          {result && <Button type="button" variant="ghost" className="min-h-11" onClick={() => void startCamera()}><RotateCcw />Retake</Button>}
          {!busy && <Button type="button" variant="ghost" className="min-h-11" onClick={() => fileInput.current?.click()}><ImagePlus />Choose photo</Button>}
          <Button type="button" variant="ghost" className="min-h-11" onClick={manualEntry}>Enter manually</Button>
        </div>
      </div>
    </DialogContent>
  );
}
