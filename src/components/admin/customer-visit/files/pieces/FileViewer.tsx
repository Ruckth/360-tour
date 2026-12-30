import { useMutation, useQuery } from "convex/react";
import { ChevronLeft, ChevronRight, Columns2, Info, PenLine, SlidersHorizontal, Trash2, Undo2, X, ZoomIn, ZoomOut } from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent, type RefObject } from "react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { CustomerPermission } from "convex/shared/customerPermissions";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { useUnsavedGuard } from "@/hooks/use-unsaved-guard";
import { cn } from "@/lib/utils";
import { errorText } from "@/shared/format/errors";
import PhotoCompareDialog from "../../views/PhotoCompareDialog";
import { useCompareUrl } from "../../views/compare-url";
import { Marks, type FileMark } from "./Marks";
import { lockedWhile } from "../../locked";
import { areaName, fileDay, fileTime, fileTitle, useFileUrl, whoOpens, type CustomerFile } from "../use-files";

const INKS = [{ color: "#e5372b", label: "Red" }, { color: "#ffd21f", label: "Yellow" }, { color: "#19b3b3", label: "Teal" }];
const ZOOMS = [1, 1.5, 2, 3];

type Props = {
  customerId: Id<"customers">;
  files: CustomerFile[];
  fileId: string;
  permissions: readonly CustomerPermission[];
  onShow: (fileId: string) => void;
  onClose: () => void;
  onDelete: (file: CustomerFile) => void;
  onDetails?: (file: CustomerFile) => void;
  /** Where focus goes when the viewer closes. */
  returnFocus?: () => HTMLElement | null;
};
/** What the open picture says about closing and the arrow keys. */
type Hold = { drawing: boolean; leave: () => Promise<boolean> };

/** One file full screen: zoom, next and previous, drawing over a picture, who added it and when. */
export function FileViewer({ customerId, files, fileId, permissions, onShow, onClose, onDelete, onDetails, returnFocus }: Props) {
  const holdRef = useRef<Hold>({ drawing: false, leave: async () => true });
  const [comparing, setComparing] = useState<CustomerFile | null>(null);
  const compare = useCompareUrl();
  const index = files.findIndex(file => file.id === fileId);
  const file = files[index];
  if (!file) return null;
  const step = (by: number) => { const next = files[index + by]; if (next && !holdRef.current.drawing) onShow(next.id); };
  const close = () => void holdRef.current.leave().then(agreed => { if (agreed) onClose(); });
  return (
    <Dialog open onOpenChange={open => { if (!open) close(); }}>
      <DialogContent
        showCloseButton={false}
        onCloseAutoFocus={event => { const target = returnFocus?.(); if (target) { event.preventDefault(); target.focus(); } }}
        className="flex h-dvh max-h-dvh w-screen max-w-none flex-col gap-0 rounded-none border-0 p-0 pt-(--strip) max-md:max-h-dvh max-md:rounded-none max-md:pb-0"
        onKeyDown={event => { if (event.key === "ArrowLeft") step(-1); if (event.key === "ArrowRight") step(1); }}
      >
        <DialogTitle className="sr-only">{fileTitle(file)}, {fileDay(file.takenAt)}</DialogTitle>
        <DialogDescription className="sr-only">File {index + 1} of {files.length}</DialogDescription>
        {/* Another file starts without the zoom and the drawing of the last one. */}
        <Stage key={file.id} file={file} permissions={permissions} position={`${index + 1} of ${files.length}`}
          onPrevious={index > 0 ? () => step(-1) : undefined} onNext={index < files.length - 1 ? () => step(1) : undefined}
          holdRef={holdRef} onShow={onShow} onClose={close} onDelete={() => onDelete(file)} onDetails={onDetails && (() => onDetails(file))}
          onCompare={file.kind === "photo" && permissions.includes("photoSee") ? () => { setComparing(file); compare.open("file"); } : undefined} />
        {comparing && compare.param === "file" ? <PhotoCompareDialog customerId={customerId} chosen={[comparing]} permissions={permissions} onClose={compare.close} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function Stage({ file, permissions, position, holdRef, onShow, onPrevious, onNext, onClose, onDelete, onDetails, onCompare }: {
  file: CustomerFile; permissions: readonly CustomerPermission[]; position: string;
  holdRef: RefObject<Hold>; onShow: (fileId: string) => void; onCompare?: () => void;
  onPrevious?: () => void; onNext?: () => void; onClose: () => void; onDelete: () => void; onDetails?: () => void;
}) {
  const { url, failed } = useFileUrl(file.id, "full");
  const picture = file.contentType.startsWith("image/");
  const mayDraw = picture && file.canChange;
  const [zoom, setZoom] = useState(0);
  const [drawing, setDrawing] = useState<{ color: string; lines: FileMark[] } | null>(null);
  const [showMarks, setShowMarks] = useState(true);
  const [info, setInfo] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const save = useMutation(api.visits.files.mark);
  const unsaved = !!drawing?.lines.length;
  const { confirmDiscard } = useUnsavedGuard(unsaved);
  useEffect(() => { holdRef.current = { drawing: !!drawing, leave: confirmDiscard }; }, [holdRef, drawing, confirmDiscard]);
  useEffect(() => () => { holdRef.current = { drawing: false, leave: async () => true }; }, [holdRef]);
  const openers = useQuery(api.visits.files.openedBy, info && permissions.includes("setup") && file.deletedAt === null ? { fileId: file.id } : "skip");
  const cancel = () => void confirmDiscard().then(agreed => { if (agreed) setDrawing(null); });

  async function saveDrawing(marks: FileMark[]) {
    setSaving(true);
    setError("");
    try {
      const saved = await save({ fileId: file.id, expectedRevision: file.revision, marks });
      setDrawing(null);
      setShowMarks(true);
      // The first drawing is a new copy; show that one.
      if (saved.fileId !== file.id) onShow(saved.fileId);
    } catch (failure) {
      setError(errorText(failure, "Couldn't save the drawing."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <div className="flex flex-wrap items-center gap-1 border-b border-border px-2 pt-[max(0.5rem,env(safe-area-inset-top))] pb-2">
        {drawing ? (
          <>
            <div role="group" aria-label="Colour" className="flex gap-1">
              {INKS.map(ink => (
                <Button key={ink.color} type="button" variant="ghost" size="icon" aria-label={ink.label} aria-pressed={drawing.color === ink.color} onClick={() => setDrawing({ ...drawing, color: ink.color })}>
                  <span aria-hidden className={cn("size-6 rounded-full border-2 border-background", drawing.color === ink.color && "ring-2 ring-foreground")} style={{ backgroundColor: ink.color }} />
                </Button>
              ))}
            </div>
            <Button type="button" variant="ghost" size="sm" disabled={saving || !drawing.lines.length} onClick={() => setDrawing({ ...drawing, lines: drawing.lines.slice(0, -1) })}><Undo2 aria-hidden className="size-4" />Undo line</Button>
            <span className="flex-1" />
            <Button type="button" variant="outline" size="sm" disabled={saving} onClick={cancel}>Cancel</Button>
            <Button type="button" size="sm" disabled={saving || !drawing.lines.length} onClick={() => void saveDrawing([...file.marks, ...drawing.lines])}>Save drawing</Button>
          </>
        ) : (
          <>
            <p className="min-w-0 flex-1 truncate px-2 text-sm font-semibold">{fileTitle(file)} <span className="font-normal text-muted-foreground">{position}</span></p>
            {/* On a phone the title and Close share a row, with the other buttons under them. */}
            <Button type="button" variant="ghost" size="icon" aria-label="Close" className="md:order-last" onClick={onClose}><X aria-hidden className="size-5" /></Button>
            <div className="flex w-full items-center justify-between md:w-auto md:gap-1">
            {picture ? (
              <>
                <Button type="button" variant="ghost" size="icon" aria-label="Zoom out" disabled={zoom === 0} onClick={() => setZoom(zoom - 1)}><ZoomOut aria-hidden className="size-5" /></Button>
                <Button type="button" variant="ghost" size="icon" aria-label="Zoom in" disabled={zoom === ZOOMS.length - 1} onClick={() => setZoom(zoom + 1)}><ZoomIn aria-hidden className="size-5" /></Button>
              </>
            ) : null}
            <Button type="button" variant="ghost" size="icon" aria-label="Previous file" disabled={!onPrevious} onClick={onPrevious}><ChevronLeft aria-hidden className="size-5" /></Button>
            <Button type="button" variant="ghost" size="icon" aria-label="Next file" disabled={!onNext} onClick={onNext}><ChevronRight aria-hidden className="size-5" /></Button>
            <Button type="button" variant="ghost" size="icon" aria-label="About this file" aria-expanded={info} onClick={() => setInfo(!info)}><Info aria-hidden className="size-5" /></Button>
            {file.canDelete ? <Button type="button" variant="ghost" size="icon" aria-label="Delete this file" onClick={onDelete}><Trash2 aria-hidden className="size-5" /></Button> : null}
            </div>
          </>
        )}
      </div>
      {error ? <p role="alert" className="px-4 py-2 text-sm text-destructive">{error}</p> : null}
      <div {...lockedWhile(saving)} className="grid min-h-0 flex-1 overflow-auto bg-muted">
        {failed ? <p role="status" className="m-auto p-6 text-sm text-muted-foreground">This file can’t be shown.</p>
          : !url ? <Skeleton className="m-auto size-64" />
            : picture ? <Picture url={url} label={`${fileTitle(file)}, ${fileDay(file.takenAt)}`} zoom={ZOOMS[zoom]} marks={showMarks ? file.marks : []} drawing={drawing} onLines={lines => drawing && setDrawing({ ...drawing, lines })} />
              : (
                <div className="grid size-full grid-rows-[auto_1fr] gap-2 p-2">
                  <a href={url} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center justify-self-center rounded-lg border border-border bg-background px-4 text-sm font-semibold">Open the PDF</a>
                  <iframe src={url} title="PDF file" className="size-full rounded-lg border border-border bg-white" />
                </div>
              )}
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border px-4 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] text-sm">
        <span className="max-sm:w-full">{fileDay(file.takenAt)}, {fileTime(file.takenAt)}, by {file.takenBy}</span>
        {/* Drawing and correcting say what they are: as two pencil icons they were taken for each other. */}
        {mayDraw && !drawing ? <Button type="button" variant="outline" size="sm" aria-label="Draw on this photo" disabled={!url} onClick={() => { setZoom(0); setDrawing({ color: INKS[0].color, lines: [] }); }}><PenLine aria-hidden className="size-4" />Draw</Button> : null}
        {onDetails && file.canChange && !drawing ? <Button type="button" variant="outline" size="sm" onClick={onDetails}><SlidersHorizontal aria-hidden className="size-4" />Change details</Button> : null}
        {onCompare && !drawing ? <Button type="button" variant="link" size="sm" className="pointer-coarse:min-h-11" aria-label="Compare with another photo" onClick={onCompare}><Columns2 aria-hidden className="size-4" />Compare</Button> : null}
        {file.marks.length && !drawing ? <Button type="button" variant="link" size="sm" className="pointer-coarse:min-h-11" aria-pressed={!showMarks} onClick={() => setShowMarks(!showMarks)}>{showMarks ? "Hide drawing" : "Show drawing"}</Button> : null}
        {file.marks.length && !drawing && file.canChange ? <Button type="button" variant="link" size="sm" className="pointer-coarse:min-h-11" disabled={saving} onClick={() => void saveDrawing([])}>Remove drawing</Button> : null}
        {info ? (
          <dl className="grid w-full grid-cols-[auto_minmax(0,1fr)] gap-x-3 text-muted-foreground">
            <dt>Activity</dt><dd>{areaName(file.area)}</dd>
            {file.name ? <><dt>Name</dt><dd className="[overflow-wrap:anywhere]">{file.name}</dd></> : null}
            <dt>Drawing</dt><dd>{file.marks.length ? "On a copy. The photo as taken is kept too." : "None"}</dd>
            <dt>Who can open it</dt><dd>{whoOpens(file.needs)}</dd>
            {openers?.length ? <><dt>Opened by</dt><dd>{openers.map(read => <span key={`${read.name}:${read.at}`} className="block">{read.name}, {fileDay(read.at)} {fileTime(read.at)}</span>)}</dd></> : null}
          </dl>
        ) : null}
      </div>
    </>
  );
}

function Picture({ url, label, zoom, marks, drawing, onLines }: {
  url: string; label: string; zoom: number; marks: readonly FileMark[];
  drawing: { color: string; lines: FileMark[] } | null; onLines: (lines: FileMark[]) => void;
}) {
  const [line, setLine] = useState<FileMark | null>(null);
  const current = useRef<FileMark | null>(null);
  const [ratio, setRatio] = useState(1);
  const point = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const fraction = (value: number) => Math.min(1, Math.max(0, Math.round(value * 1000) / 1000));
    return { x: fraction((event.clientX - box.left) / box.width), y: fraction((event.clientY - box.top) / box.height) };
  };
  return (
    // The box is exactly the picture, so a drawn point is a fraction of the picture.
    <div className="m-auto grid w-full place-items-center p-2 [container-type:size]" style={{ height: `${zoom * 100}%`, width: `${zoom * 100}%` }}>
      <div
        role={drawing ? "application" : undefined}
        aria-label={drawing ? "Draw here" : undefined}
        className={cn("relative", drawing && "cursor-crosshair touch-none select-none")}
        style={{ width: `min(100cqw, ${100 * ratio}cqh)`, aspectRatio: ratio }}
        onPointerDown={drawing ? event => {
          event.currentTarget.setPointerCapture(event.pointerId);
          current.current = { tool: "pen", color: drawing.color, points: [point(event)] };
        } : undefined}
        onPointerMove={drawing ? event => {
          const drawn = current.current;
          if (!drawn || drawn.points.length >= 400) return;
          current.current = { ...drawn, points: [...drawn.points, point(event)] };
          setLine(current.current);
        } : undefined}
        onPointerUp={drawing ? () => {
          if (current.current && current.current.points.length > 1) onLines([...drawing.lines, current.current]);
          current.current = null;
          setLine(null);
        } : undefined}
      >
        {/* eslint-disable-next-line react-app/no-raw-img -- a private file held in memory (blob:), which no image service can read */}
        <img src={url} alt={label} draggable={false} className="size-full" onLoad={event => setRatio(event.currentTarget.naturalWidth / event.currentTarget.naturalHeight || 1)} />
        <Marks marks={[...marks, ...drawing?.lines ?? [], ...line ? [line] : []]} ratio={ratio} />
      </div>
    </div>
  );
}
