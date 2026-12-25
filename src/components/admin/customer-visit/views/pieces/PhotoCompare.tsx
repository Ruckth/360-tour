import { useEffect, useEffectEvent, useState, type ReactNode } from "react";
import { Camera, ZoomIn, ZoomOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/select-field";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useDialogContainer } from "@/components/ui/use-dialog-container";
import { cn } from "@/lib/utils";
import { Marks } from "../../files/pieces/Marks";
import { Thumb } from "../../files/pieces/Thumb";
import { angleLabel, areaName, fileDay, fileTime, fileTitle, useFileUrl, type CustomerFile } from "../../files/use-files";
import { apart, comparablePhotos, groupKey, photoGroups, photoPair, shapesFit, tiltChange, type PhotoAngle } from "../compare-rules";
import { MeasureLayer, MeasureWords, PARTS, type Lines, type Part } from "./Measure";
import { useZoom, type Zooming } from "./use-zoom";

export const PHOTO_VIEWS = [["two", "Side by side"], ["slide", "Slider"], ["fade", "Overlay"], ["all", "All dates"]] as const;
export type PhotoView = (typeof PHOTO_VIEWS)[number][0];

const nameOf = (file: CustomerFile) => `${fileTitle(file)}, ${fileDay(file.takenAt)}`;

type Props = {
  /** Every photo this person may see of one customer. */
  files: readonly CustomerFile[];
  view: PhotoView;
  setView: (view: PhotoView) => void;
  /** Ids chosen before opening, e.g. the photo that was open. */
  initial?: readonly string[];
  /** Over the whole screen: the full pictures, larger, with zoom, grid lines and measuring. */
  full?: boolean;
  onTake?: (angle: PhotoAngle | undefined, area: string | undefined) => void;
};

/** A picture as far as it has been fetched. */
type Held = { url?: string; failed?: boolean };

/** One customer's photos of one activity and angle, side by side, under a slider, on top of each other, or all of them. */
export function PhotoCompare({ files, view, setView, initial = [], full = false, onTake }: Props) {
  const photos = comparablePhotos(files, initial);
  const groups = photoGroups(photos);
  const [pickedGroup, setGroup] = useState(() => {
    const chosen = photos.find((photo) => initial.includes(photo.id));
    return chosen ? groupKey(chosen) : undefined;
  });
  const group = groups.find((item) => item.key === pickedGroup) ?? groups.find((item) => item.key === (photos[0] && groupKey(photos[0])));
  const [picked, setPicked] = useState<readonly string[]>(initial);
  const [grid, setGrid] = useState(false);
  const [measuring, setMeasuring] = useState(false);
  const zooming = useZoom();
  const [ratios, setRatios] = useState<Record<string, number>>({});
  const onRatio = (id: string, ratio: number) => setRatios((now) => now[id] === ratio ? now : { ...now, [id]: ratio });
  // Opened on a photo: that photo is shown beside another, even where "All dates" was used last.
  const [chose, setChose] = useState(false);
  const wanted = initial.length && !chose && view === "all" ? "two" : view;
  const choose = (next: PhotoView) => { setChose(true); setView(next); };
  const { container, ref } = useDialogContainer();
  const pair = group ? photoPair(group.photos, picked) : null;
  // Two shapes that don't lie on one spot are only put beside each other.
  const [a, b] = pair ? [ratios[pair[0].id], ratios[pair[1].id]] : [];
  const misfit = !!a && !!b && !shapesFit(a, b);
  const shown: PhotoView = misfit && (wanted === "slide" || wanted === "fade") ? "two" : wanted;
  const measurable = full && shown === "two" && (group?.angle === "front" || group?.angle === "back");

  // Each full picture is fetched once while Compare is open, and forgotten when it closes. The card keeps
  // only the two it shows.
  const needed = !pair || shown === "all" ? [] : [pair[0].id, pair[1].id];
  const [kept, setKept] = useState<readonly string[]>([]);
  if (needed.some((id) => !kept.includes(id)) || !full && kept.length > needed.length) setKept(full ? [...new Set([...kept, ...needed])] : needed);
  const [held, setHeld] = useState<Record<string, Held>>({});
  const holders = kept.filter((id) => photos.some((photo) => photo.id === id)).map((id) => (
    <Holder key={id} fileId={id as CustomerFile["id"]} size={full ? "full" : "thumb"} onHeld={(next) => setHeld((now) => ({ ...now, [id]: next }))} />
  ));

  const word = group ? angleLabel(group.angle)!.toLowerCase() : "";
  const take = onTake ? <Button type="button" variant="outline" className="justify-self-start" onClick={() => onTake(group?.angle, group?.area)}><Camera aria-hidden className="size-4" />{group ? `Take a ${word} photo` : "Take photos"}</Button> : null;

  if (!group) {
    return (
      <div className="grid gap-3">
        <p data-empty-card={files.length || onTake ? undefined : true} className="text-sm text-muted-foreground">{files.length ? "These photos have no angle. Set it under Change details to compare them." : "No photos yet."}</p>
        {take}
      </div>
    );
  }
  const areas = new Set(groups.map((item) => item.area)).size;
  const named = (item: { area: string; angle: PhotoAngle }) => areas > 1 ? `${areaName(item.area)}: ${angleLabel(item.angle)}` : angleLabel(item.angle)!;
  const pick = (photo: CustomerFile) => { setGroup(groupKey(photo)); setPicked([photo.id]); zooming.reset(); choose("two"); };
  const shownPictures = { held, zooming, onRatio, full };
  return (
    <div ref={ref} className="grid min-w-0 content-start gap-3">
      {holders}
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {/* Where the four don't fit on one line they stand two by two, never three and one. */}
        <div className="@container w-full max-w-md">
          <ToggleGroup sizing="grid" variant="segmented" aria-label="View of photos" value={shown} onValueChange={(value: PhotoView) => choose(value)}>
            {PHOTO_VIEWS.map(([id, label]) => <ToggleGroupItem key={id} value={id} disabled={misfit && (id === "slide" || id === "fade")}>{label}</ToggleGroupItem>)}
          </ToggleGroup>
        </div>
        {groups.length > 1 && !(full && shown === "all") ? (
          <ToggleGroup sizing="fit" variant="segmented" aria-label="Angle" value={group.key} onValueChange={(value: string) => { setGroup(value); setPicked([]); zooming.reset(); }}>
            {groups.map((item) => <ToggleGroupItem key={item.key} value={item.key}>{named(item)}</ToggleGroupItem>)}
          </ToggleGroup>
        ) : null}
        {full && shown !== "all" && pair ? (
          <>
            <Button type="button" variant="outline" size="sm" aria-pressed={grid} className="aria-pressed:bg-muted" onClick={() => setGrid(!grid)}>Grid</Button>
            {measurable ? <Button type="button" variant="outline" size="sm" aria-pressed={measuring} className="aria-pressed:bg-muted" onClick={() => setMeasuring(!measuring)}>Measure</Button> : null}
            <div role="group" aria-label="Zoom" className="flex items-center gap-1" onKeyDown={zooming.arrows}>
              <Button type="button" variant="outline" size="icon" aria-label="Zoom out" disabled={zooming.zoom.scale <= 1} onClick={() => zooming.step(-0.5)}><ZoomOut aria-hidden className="size-4" /></Button>
              <Button type="button" variant="outline" size="icon" aria-label="Zoom in" disabled={zooming.zoom.scale >= 4} onClick={() => zooming.step(0.5)}><ZoomIn aria-hidden className="size-4" /></Button>
              <span className="text-xs tabular-nums text-muted-foreground" aria-live="polite">{zooming.zoom.scale > 1 ? `${zooming.zoom.scale.toFixed(1)}×` : ""}</span>
            </div>
          </>
        ) : null}
      </div>
      {misfit && shown !== "all" ? <p role="status" className="text-sm">{(a! < 1) !== (b! < 1) ? "One photo is upright and the other sideways" : "The two photos have different shapes"}, so they are shown side by side.</p> : null}
      {shown === "all" ? <AllDates groups={full ? groups : [group]} name={named} onPick={pick} />
        : !pair ? (
          <div className="grid justify-items-start gap-3">
            <p className="text-sm text-muted-foreground">Only one {word} photo so far, from {fileDay(group.photos[0].takenAt)}. Take another to compare.</p>
            <div className="w-32"><Thumb file={group.photos[0]} className="w-full" /></div>
            {take}
          </div>
        ) : (
          <>
            {shown === "two" ? <SideBySide key={group.key} pair={pair} grid={grid} measuring={measurable && measuring} {...shownPictures} />
              : <Stacked key={`${shown}:${pair[0].id}:${pair[1].id}`} pair={pair} mode={shown} grid={grid} {...shownPictures} />}
            <div className="flex min-w-0 flex-wrap items-center justify-center gap-2 text-sm">
              {group.photos.length > 2 ? <DatePick label="Older photo" photos={group.photos} value={pair[0]} container={container ?? undefined} onPick={(id) => setPicked([id, pair[1].id])} /> : <b>{fileDay(pair[0].takenAt)}</b>}
              <span className="text-xs text-muted-foreground">{apart(pair[0].takenAt, pair[1].takenAt)}</span>
              {group.photos.length > 2 ? <DatePick label="Newer photo" photos={group.photos} value={pair[1]} container={container ?? undefined} onPick={(id) => setPicked([pair[0].id, id])} /> : <b>{fileDay(pair[1].takenAt)}</b>}
            </div>
          </>
        )}
    </div>
  );
}

/** Keeps one picture in memory for as long as it is rendered. */
function Holder({ fileId, size, onHeld }: { fileId: CustomerFile["id"]; size: "thumb" | "full"; onHeld: (held: Held) => void }) {
  const { url, failed } = useFileUrl(fileId, size);
  const tell = useEffectEvent((next: Held) => onHeld(next));
  useEffect(() => { tell({ url, failed }); }, [url, failed]);
  return null;
}

function DatePick({ label, photos, value, container, onPick }: { label: string; photos: readonly CustomerFile[]; value: CustomerFile; container?: HTMLElement; onPick: (id: string) => void }) {
  const sameDay = (file: CustomerFile) => photos.some((other) => other !== file && fileDay(other.takenAt) === fileDay(file.takenAt));
  return (
    <SelectField aria-label={label} className="w-auto" container={container} value={value.id} onValueChange={onPick}
      options={photos.map((file) => ({ value: file.id, label: sameDay(file) ? `${fileDay(file.takenAt)}, ${fileTime(file.takenAt)}` : fileDay(file.takenAt) }))} />
  );
}

type Shown = { held: Record<string, Held>; zooming: Zooming; onRatio: (id: string, ratio: number) => void; full: boolean };
const drawn = (file: CustomerFile) => file.originalId && file.marks.length ? " · with drawing" : "";

/** A box exactly the shape of the picture, so a placed point is a fraction of it. */
function Frame({ ratio, full, children, className, gestures }: { ratio?: number; full: boolean; children: ReactNode; className?: string; gestures?: ReturnType<Zooming["gestures"]> }) {
  const { style, ...handlers } = gestures ?? {};
  return (
    <div className={cn("relative mx-auto overflow-hidden rounded-lg bg-muted", className)} {...handlers}
      style={{ ...style, aspectRatio: ratio ?? 3 / 4, width: `min(100%, calc(${full ? "62dvh" : "20rem"} * ${ratio ?? 0.75}))` }}>
      {children}
    </div>
  );
}

function Picture({ file, held, ratio, onRatio }: { file: CustomerFile; held?: Held; ratio?: number; onRatio: Shown["onRatio"] }) {
  if (held?.failed) return <p className="p-3 text-sm text-muted-foreground">This photo can’t be shown.</p>;
  if (!held?.url) return <Skeleton className="absolute inset-0" />;
  return (
    <div className="absolute inset-0">
      {/* eslint-disable-next-line react-app/no-raw-img -- a private file held in memory (blob:), which no image service can read */}
      <img src={held.url} alt={nameOf(file)} draggable={false} className="size-full object-contain" onLoad={(event) => onRatio(file.id, event.currentTarget.naturalWidth / event.currentTarget.naturalHeight || 1)} />
      {ratio ? <Marks marks={file.marks} ratio={ratio} /> : null}
    </div>
  );
}

function Grid() {
  const d = [...[1, 2, 3, 4, 5, 6, 7].map((i) => `M${i * 12.5} 0V100`), ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => `M0 ${i * 10}H100`)].join("");
  return (
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden className="pointer-events-none absolute inset-0 size-full">
      <path d={d} fill="none" stroke="#000" strokeOpacity="0.45" strokeWidth="2" vectorEffect="non-scaling-stroke" />
      <path d={d} fill="none" stroke="#fff" strokeOpacity="0.8" strokeWidth="1" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function SideBySide({ pair: [older, newer], grid, measuring: on, ...shown }: Shown & { pair: [CustomerFile, CustomerFile]; grid: boolean; measuring: boolean }) {
  const [part, setPart] = useState<Part>("shoulders");
  const [lines, setLines] = useState<Record<string, Lines>>({});
  const [ratios, setRatios] = useState<Record<string, number>>({});
  const column = (file: CustomerFile) => (
    <Side key={file.id} file={file} grid={grid} part={on ? part : null} lines={lines[file.id] ?? {}} {...shown}
      onLines={(next) => setLines((now) => ({ ...now, [file.id]: next }))}
      onRatio={(id, ratio) => { shown.onRatio(id, ratio); setRatios((now) => ({ ...now, [id]: ratio })); }} />
  );
  return (
    <div className="grid min-w-0 gap-2">
      {on ? (
        <div className="flex justify-center">
          <ToggleGroup sizing="fit" variant="segmented" aria-label="Line to place" value={part} onValueChange={(value: Part) => setPart(value)}>
            {PARTS.map((item) => <ToggleGroupItem key={item.id} value={item.id}>{item.label}</ToggleGroupItem>)}
          </ToggleGroup>
        </div>
      ) : null}
      {on ? <p className="text-center text-xs text-muted-foreground">Tap both {part} on each photo, or add a line and move its ends.</p> : null}
      <div className="grid min-w-0 grid-cols-2 items-start gap-2">{column(older)}{column(newer)}</div>
      {on ? (
        <div aria-live="polite" className="text-center text-sm">
          {PARTS.map(({ id, label }) => {
            const a = lines[older.id]?.[id], b = lines[newer.id]?.[id];
            return a && b && ratios[older.id] && ratios[newer.id]
              ? <p key={id} className="font-medium">{label}: {tiltChange({ line: a, ratio: ratios[older.id] }, { line: b, ratio: ratios[newer.id] })}</p> : null;
          })}
          <p className="text-xs text-muted-foreground">A guide only. It also depends on how the camera was held and where the person stood.</p>
        </div>
      ) : null}
    </div>
  );
}

function Side({ file, held, zooming, onRatio, full, grid, part, lines, onLines }: Shown & { file: CustomerFile; grid: boolean; part: Part | null; lines: Lines; onLines: (lines: Lines) => void }) {
  const [ratio, setRatio] = useState<number>();
  const label = fileDay(file.takenAt);
  const told = (id: string, value: number) => { setRatio(value); onRatio(id, value); };
  return (
    <figure className="grid min-w-0 gap-1">
      <Frame ratio={ratio} full={full} gestures={full ? zooming.gestures({ tapZooms: !part, dragMoves: !part }) : undefined}>
        <div className="absolute inset-0" style={zooming.transform}>
          <Picture file={file} held={held[file.id]} ratio={ratio} onRatio={told} />
          {grid ? <Grid /> : null}
          {part && ratio ? <MeasureLayer label={label} ratio={ratio} part={part} lines={lines} onChange={onLines} /> : null}
        </div>
      </Frame>
      <figcaption className="text-center text-sm">{label}{drawn(file)}</figcaption>
      {part && ratio ? <MeasureWords label={label} ratio={ratio} part={part} lines={lines} onChange={onLines} /> : null}
    </figure>
  );
}

/** Both on one spot: a line dragged across (slide), or one fading over the other (fade). */
function Stacked({ pair: [older, newer], mode, grid, held, zooming, onRatio, full }: Shown & { pair: [CustomerFile, CustomerFile]; mode: "slide" | "fade"; grid: boolean }) {
  const [ratios, setRatios] = useState<Record<string, number>>({});
  const told = (id: string, ratio: number) => { setRatios((now) => ({ ...now, [id]: ratio })); onRatio(id, ratio); };
  const [value, setValue] = useState(50);
  const from = fileDay(older.takenAt), to = fileDay(newer.takenAt);
  const slide = mode === "slide";
  const picture = (file: CustomerFile) => (
    <div className="absolute inset-0" style={zooming.transform}><Picture file={file} held={held[file.id]} ratio={ratios[file.id]} onRatio={told} /></div>
  );
  return (
    <div className="grid min-w-0 justify-items-center gap-2">
      <Frame ratio={ratios[newer.id]} full={full} className="focus-within:ring-2 focus-within:ring-ring" gestures={full ? zooming.gestures({ tapZooms: true, dragMoves: !slide }) : undefined}>
        {picture(older)}
        {/* The line and the fade stay where they are on screen while the pictures zoom under them. */}
        <div className="absolute inset-0" style={slide ? { clipPath: `inset(0 0 0 ${value}%)` } : { opacity: value / 100 }}>{picture(newer)}</div>
        {grid ? <div className="pointer-events-none absolute inset-0" style={zooming.transform}><Grid /></div> : null}
        {slide ? (
          <>
            <span aria-hidden className="pointer-events-none absolute inset-y-0 w-1 -translate-x-1/2 border-x border-black bg-white" style={{ left: `${value}%` }} />
            {/* The whole photo is the handle: a tap moves the line there, and the arrow keys move it. */}
            <input type="range" min={0} max={100} value={value} aria-label={`Slide between ${from} and ${to}`} aria-valuetext={`${value}% across: ${from} on the left, ${to} on the right`}
              onChange={(event) => setValue(Number(event.target.value))} className="absolute inset-0 size-full cursor-ew-resize touch-pan-y appearance-none opacity-0" />
          </>
        ) : (
          <button type="button" aria-label={`Switch between ${from} and ${to}`} onClick={() => setValue(value > 50 ? 0 : 100)} className="absolute inset-0 size-full" />
        )}
      </Frame>
      {slide ? <p className="text-xs text-muted-foreground">{from}{drawn(older)} on the left, {to}{drawn(newer)} on the right.</p> : (
        <>
          <input type="range" min={0} max={100} value={value} aria-label={`Fade from ${from} to ${to}`} onChange={(event) => setValue(Number(event.target.value))} className="h-11 w-full max-w-sm accent-primary" />
          <p aria-live="polite" className="text-xs text-muted-foreground">Showing {value < 8 ? `${from}${drawn(older)}` : value > 92 ? `${to}${drawn(newer)}` : `${from} and ${to}`}. Tap the photo to switch.</p>
        </>
      )}
    </div>
  );
}

/** Every photo by date, oldest first; over the whole screen, every activity and angle. */
function AllDates({ groups, name, onPick }: { groups: ReturnType<typeof photoGroups<CustomerFile>>; name: (group: { area: string; angle: PhotoAngle }) => string; onPick: (photo: CustomerFile) => void }) {
  return (
    <div className="grid min-w-0 gap-3">
      {groups.map((group) => (
        <section key={group.key} aria-label={`${name(group)} photos by date`} className="grid min-w-0 gap-1">
          <h3 className="text-sm font-semibold">{name(group)}</h3>
          <ul className="flex min-w-0 flex-wrap gap-2">
            {[...group.photos].reverse().map((photo) => (
              <li key={photo.id} className="w-24 sm:w-32">
                <button type="button" aria-label={`Compare the ${angleLabel(group.angle)!.toLowerCase()} photo from ${fileDay(photo.takenAt)}`} onClick={() => onPick(photo)}
                  className="grid w-full gap-1 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <Thumb file={photo} className="w-full" />
                  <span className="text-xs">{fileDay(photo.takenAt)}{drawn(photo)}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
      <p className="text-xs text-muted-foreground">Tap a photo to compare it with the newest.</p>
    </div>
  );
}
