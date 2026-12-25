import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { canvasBlob } from "../files/canvas-blob";

export type SignatureHandle = { toPng: () => Promise<Blob | null> };

/**
 * A signature drawn with a finger, pen or mouse. Every form starts with an empty pad: a signature is
 * never filled in from an earlier one.
 */
export default function SignaturePad({ label, hint, clearLabel, invalid, describedBy, onInk, ref }: {
  label: string; hint: string; clearLabel: string; invalid: boolean; describedBy?: string;
  /** Whether there is anything on the pad. */
  onInk: (ink: boolean) => void;
  ref: Ref<SignatureHandle>;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const drawing = useRef<number | null>(null);
  /** This stroke drew something. */
  const drew = useRef(false);
  const [ink, setInk] = useState(false);

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const size = () => {
      const { width, height } = element.getBoundingClientRect();
      const ratio = window.devicePixelRatio || 1;
      if (element.width === Math.round(width * ratio)) return;
      // Resizing clears a canvas: keep what was drawn.
      const old = element.width ? Object.assign(document.createElement("canvas"), { width: element.width, height: element.height }) : null;
      old?.getContext("2d")?.drawImage(element, 0, 0);
      element.width = Math.round(width * ratio);
      element.height = Math.round(height * ratio);
      const context = element.getContext("2d");
      if (!context) return;
      if (old) context.drawImage(old, 0, 0, element.width, element.height);
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.lineWidth = 2.2;
      context.lineCap = context.lineJoin = "round";
      // Dark ink on the white pad, in both themes: the picture is kept.
      context.strokeStyle = "#24407c";
    };
    const observer = new ResizeObserver(size);
    observer.observe(element);
    size();
    return () => observer.disconnect();
  }, []);

  useImperativeHandle(ref, () => ({
    toPng: async () => canvas.current && canvasBlob(canvas.current, "image/png"),
  }), []);

  // Every stroke reports, so a picture drawn on after a failed save is uploaded again.
  function endStroke() {
    drawing.current = null;
    if (drew.current) onInk(true);
    drew.current = false;
  }
  function at(event: React.PointerEvent<HTMLCanvasElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    return [event.clientX - box.left, event.clientY - box.top] as const;
  }
  function clear() {
    const element = canvas.current;
    const context = element?.getContext("2d");
    if (element && context) {
      context.save();
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.clearRect(0, 0, element.width, element.height);
      context.restore();
    }
    setInk(false);
    onInk(false);
  }

  return (
    <div className="grid gap-2">
      <div className={cn("relative rounded-lg border-2 border-dashed border-input bg-white", invalid && "border-destructive")}>
        <canvas
          ref={canvas}
          tabIndex={0}
          role="img"
          aria-label={label}
          aria-describedby={describedBy}
          className="block h-40 w-full touch-none rounded-lg focus-visible:outline-2 focus-visible:outline-ring"
          onPointerDown={event => {
            if (drawing.current !== null) return;
            const context = event.currentTarget.getContext("2d");
            if (!context) return;
            drawing.current = event.pointerId;
            event.currentTarget.setPointerCapture(event.pointerId);
            const [x, y] = at(event);
            context.beginPath();
            context.moveTo(x, y);
          }}
          onPointerMove={event => {
            if (drawing.current !== event.pointerId) return;
            const context = event.currentTarget.getContext("2d");
            if (!context) return;
            const [x, y] = at(event);
            context.lineTo(x, y);
            context.stroke();
            drew.current = true;
            if (!ink) { setInk(true); onInk(true); }
          }}
          onPointerUp={endStroke}
          onPointerCancel={endStroke}
        />
        {!ink && <p aria-hidden className="pointer-events-none absolute inset-0 grid place-items-center text-sm text-neutral-500">{hint}</p>}
      </div>
      {ink && <Button type="button" size="sm" variant="ghost" className="justify-self-end" onClick={clear}>{clearLabel}</Button>}
    </div>
  );
}
