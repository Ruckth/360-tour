import { usePaginatedQuery, useMutation } from "convex/react";
import { ArrowLeft, Camera, LayoutGrid, List, Share2, Trash2, Upload } from "lucide-react";
import { useEffect, useRef, useState, type ChangeEvent, type ComponentType } from "react";
import { useAuth } from "@clerk/tanstack-react-start";
import { api } from "convex/_generated/api";
import { EmptyState, SearchBox, SkeletonRows } from "@/components/admin/admin-bulk";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { Button } from "@/components/ui/button";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { SelectField } from "@/components/ui/select-field";
import { StickyActionBar } from "@/components/ui/sticky-action-bar";
import { Toast, useToast } from "@/components/ui/toast";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import { errorText } from "@/shared/format/errors";
import type { CustomerTabProps } from "../types";
import PhotoCompareDialog from "../views/PhotoCompareDialog";
import { useCompareUrl } from "../views/compare-url";
import { CameraPanel } from "./pieces/LazyCamera";
import { DetailsDialog } from "./pieces/DetailsDialog";
import { FileViewer } from "./pieces/FileViewer";
import { Pending } from "./pieces/Pending";
import { Thumb } from "./pieces/Thumb";
import { useNoFilesWords } from "./pieces/useNoFilesWords";
import { fileChoices, UploadDialog } from "./pieces/UploadDialog";
import { useDeleteFiles } from "./useDelete";
import { areaName, fileDay, fileTitle, KIND_LABELS, useOpenedFiles, type CustomerFile } from "./use-files";

const GROUPS = [
  { id: "all", label: "All", has: () => true },
  { id: "photos", label: "Photos", has: (file: CustomerFile) => file.kind === "photo" },
  { id: "forms", label: "Forms", has: (file: CustomerFile) => file.kind === "document" || file.kind === "signature" },
  { id: "results", label: "Results", has: (file: CustomerFile) => file.kind === "lab" || file.kind === "scan" },
] as const;
type Group = (typeof GROUPS)[number]["id"];
const SORTS = [{ value: "newest", label: "Newest first" }, { value: "oldest", label: "Oldest first" }, { value: "name", label: "Name" }, { value: "by", label: "Added by" }] as const;
type Sort = (typeof SORTS)[number]["value"];

const words = (file: CustomerFile) => [fileTitle(file), file.name, KIND_LABELS[file.kind], areaName(file.area), fileDay(file.takenAt), file.takenBy].join(" ").toLowerCase();

/** What opening the tab answers with at once. */
const FIRST = { limit: 60 };

/** The Files tab: every photo and paper this person may see. */
const FilesTab: ComponentType<CustomerTabProps> = props => {
  const [attempt, setAttempt] = useState(0);
  return (
    <div className="mx-auto grid w-full min-w-0 max-w-6xl content-start gap-3 px-4 py-4 sm:px-6">
      <InlineErrorBoundary key={attempt} message="Couldn't show the files." renderFallback={() => <Failed onRetry={() => setAttempt(attempt + 1)} />}>
        <Files key={props.customerId} {...props} attempt={attempt} />
      </InlineErrorBoundary>
    </div>
  );
};
export default FilesTab;

function Failed({ onRetry }: { onRetry: () => void }) {
  return (
    <div role="alert" className="grid justify-items-start gap-3 text-sm">
      <p>Couldn’t show the files. They may not be open to you.</p>
      <Button type="button" variant="ghost" onClick={onRetry}>Try again</Button>
    </div>
  );
}

function Files({ customerId, permissions, attempt }: CustomerTabProps & { attempt: number }) {
  const opened = useOpenedFiles(customerId, permissions, { attempt, first: FIRST });
  const [sort, setSort] = useState<Sort>("newest");
  const [bin, setBin] = useState(false);
  const { results, status, loadMore } = usePaginatedQuery(api.visits.files.list,
    opened.ready ? { customerId, bin, order: sort === "oldest" ? "oldest" as const : "newest" as const } : "skip", { initialNumItems: FIRST.limit });
  const [group, setGroup] = useState<Group>("all");
  const [area, setArea] = useState("");
  const [search, setSearch] = useState("");
  const [view, setView] = useState<"grid" | "list">("grid");
  const [selected, setSelected] = useState<string[] | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const [details, setDetails] = useState<CustomerFile | null>(null);
  const [camera, setCamera] = useState(false);
  const noFiles = useNoFilesWords(customerId, permissions);
  const [replaced, setReplaced] = useState<CustomerFile[]>();
  const [comparing, setComparing] = useState<CustomerFile[] | null>(null);
  const [picked, setPicked] = useState<File[] | null>(null);
  const compare = useCompareUrl();
  const picker = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const returnToRef = useRef<string | null>(null);
  const tile = () => rootRef.current?.querySelector<HTMLElement>(returnToRef.current ? `[data-file="${returnToRef.current}"]` : "[data-add]") ?? rootRef.current?.querySelector<HTMLElement>("[data-add]") ?? null;
  useEffect(() => { if (viewing) returnToRef.current = viewing; }, [viewing]);
  const toast = useToast();
  const deleteFiles = useDeleteFiles(toast);
  const restore = useMutation(api.visits.files.restore);
  const { getToken } = useAuth();

  // Filtering and these sorts are done here, so every page is needed.
  const narrowed = group !== "all" || !!area || !!search.trim() || sort === "name" || sort === "by";
  // A page can come back empty while files further on are open to this person, so go on until something shows.
  const nothingYet = !results.length;
  useEffect(() => { if ((narrowed || nothingYet) && status === "CanLoadMore") loadMore(100); }, [narrowed, nothingYet, status, loadMore]);

  if (opened.failed) throw new Error("Files are not open");
  // Until the list has answered once: what opening the tab answered with, the newest files. Back from the bin or
  // another order it is old, and could show a file that was deleted or moved since.
  const waiting = !opened.ready || status === "LoadingFirstPage";
  if (!waiting && opened.first !== replaced) setReplaced(opened.first);
  const early = waiting && !bin && sort === "newest" && opened.first !== replaced ? opened.first ?? [] : [];
  const files = [...new Map((waiting ? early : results).map(file => [file.id, file])).values()];
  const inArea = files.filter(file => !area || file.area === area);
  const term = search.trim().toLowerCase();
  const shown = inArea.filter(file => GROUPS.find(item => item.id === group)!.has(file) && (!term || words(file).includes(term)));
  if (sort === "name") shown.sort((a, b) => fileTitle(a).localeCompare(fileTitle(b)) || b.takenAt - a.takenAt);
  if (sort === "by") shown.sort((a, b) => a.takenBy.localeCompare(b.takenBy) || b.takenAt - a.takenAt);
  const groups = GROUPS.filter(item => item.id === "all" || files.some(item.has));
  const areas = [...new Set(files.map(file => file.area))];
  const chosen = files.filter(file => selected?.includes(file.id));
  const sections: [string, CustomerFile[]][] = sort === "newest" || sort === "oldest"
    ? [...new Set(shown.map(file => fileDay(file.takenAt)))].map(day => [day, shown.filter(file => fileDay(file.takenAt) === day)])
    : [["", shown]];
  const mayAdd = fileChoices(permissions).length > 0;
  const startArea = area || files[0]?.area || "general";
  const earlier = permissions.includes("photoSee") && !bin ? files : [];

  const open = (file: CustomerFile) => {
    if (selected) setSelected(selected.includes(file.id) ? selected.filter(id => id !== file.id) : [...selected, file.id]);
    else if (!bin) setViewing(file.id);
  };
  const pick = (event: ChangeEvent<HTMLInputElement>) => {
    const chosenFiles = [...event.target.files ?? []];
    event.target.value = "";
    if (chosenFiles.length) setPicked(chosenFiles);
  };
  /** Hands plain papers to the device's own share sheet: the file itself, never an address. */
  async function share() {
    try {
      const token = await getToken({ template: "convex" });
      const papers = await Promise.all(chosen.map(async (file, index) => {
        const response = await fetch(`/api/customer-file/${file.id}?size=full`, { headers: token ? { authorization: `Bearer ${token}` } : {}, cache: "no-store" });
        if (!response.ok) throw new Error("This file can’t be shared.");
        const blob = await response.blob();
        return new File([blob], `paper-${index + 1}.${blob.type === "application/pdf" ? "pdf" : "jpg"}`, { type: blob.type });
      }));
      await navigator.share({ files: papers });
      setSelected(null);
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) toast.fail(errorText(error, "Couldn’t share. Try again."));
    }
  }
  async function putBack(file: CustomerFile) {
    try {
      await restore({ fileId: file.id, expectedRevision: file.revision });
      toast.show("File put back");
    } catch (error) {
      toast.fail(errorText(error, "Couldn’t put it back."));
    }
  }
  const canShare = chosen.length > 0 && chosen.every(file => file.canShare) && typeof navigator.share === "function";
  const twoPhotos = chosen.length === 2 && chosen.every(file => file.kind === "photo");

  /** Deleted from the viewer: focus goes to the file that takes its place. */
  const deleteOne = (file: CustomerFile) => {
    const at = shown.findIndex(item => item.id === file.id);
    returnToRef.current = (shown[at + 1] ?? shown[at - 1])?.id ?? null;
    setViewing(null);
    void deleteFiles([file]);
  };
  const complete = status === "Exhausted";

  return (
    <div ref={rootRef} className="contents">
      <div className="flex flex-wrap items-center gap-2">
        <SearchBox value={search} onChange={setSearch} label="Search files" maxLength={120} className="min-w-[10rem]" />
        {areas.length > 1 ? <SelectField aria-label="Activity" className="w-auto" value={area} onValueChange={setArea} options={[{ value: "", label: "All activities" }, ...areas.map(key => ({ value: key, label: areaName(key) }))]} /> : null}
        <SelectField aria-label="Sort" className="w-auto" value={sort} onValueChange={value => setSort(value as Sort)} options={SORTS} />
        <ToggleGroup variant="segmented" sizing="fit" value={view} onValueChange={(value: "grid" | "list") => setView(value)} aria-label="View">
          <ToggleGroupItem value="grid" aria-label="Grid"><LayoutGrid aria-hidden className="size-4" /></ToggleGroupItem>
          <ToggleGroupItem value="list" aria-label="List"><List aria-hidden className="size-4" /></ToggleGroupItem>
        </ToggleGroup>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {permissions.includes("photoAdd") && !bin ? <Button type="button" variant={selected ? "ghost" : "default"} data-add onClick={() => setCamera(true)}><Camera aria-hidden className="size-4" />Take photos</Button> : null}
        {mayAdd && !bin ? (
          <>
            <Button type="button" variant="ghost" onClick={() => picker.current?.click()}><Upload aria-hidden className="size-4" />Add files</Button>
            <input ref={picker} type="file" multiple accept="image/*,application/pdf" className="hidden" data-testid="file-picker" onChange={pick} />
          </>
        ) : null}
        {files.length && !bin ? <Button type="button" variant="ghost" aria-pressed={!!selected} onClick={() => setSelected(selected ? null : [])}>Select</Button> : null}
        {permissions.includes("del") ? <Button type="button" variant="ghost" aria-pressed={bin} onClick={() => { setBin(!bin); setSelected(null); setGroup("all"); setArea(""); }}>{bin ? <ArrowLeft aria-hidden className="size-4" /> : <Trash2 aria-hidden className="size-4" />}{bin ? "Back to files" : "Bin"}</Button> : null}
      </div>
      {bin ? <p className="text-sm text-muted-foreground">Deleted files stay 30 days, then go for good.</p> : null}
      <Pending customerId={customerId} />
      {groups.length > 2 ? <SegmentedTabs variant="pill" label="Type" value={group} onValueChange={setGroup} tabs={groups.map(item => ({ value: item.id, label: complete ? `${item.label} ${inArea.filter(item.has).length}` : item.label }))} /> : null}
      {!files.length && (waiting || noFiles === undefined) ? <SkeletonRows label="Loading files" rows={3} />
        : !shown.length && status !== "LoadingMore" && status !== "CanLoadMore" ? (
          <EmptyState action={term || group !== "all" || area ? <Button type="button" variant="ghost" onClick={() => { setSearch(""); setGroup("all"); setArea(""); }}>Clear filters</Button> : undefined}>
            {files.length ? "No file matches." : bin ? "The bin is empty." : noFiles}
          </EmptyState>
        ) : sections.map(([day, items]) => (
          <section key={day || "all"} className="grid min-w-0 gap-2">
            {day ? <h2 className="text-sm font-semibold text-muted-foreground">{day}</h2> : null}
            <ul className={view === "grid" ? "grid grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] gap-2" : "grid divide-y divide-border border-y border-border max-sm:-mx-4"}>
              {items.map(file => {
                const on = selected?.includes(file.id);
                return (
                  <li key={file.id} className={cn("min-w-0", view === "list" && "flex items-center gap-2 pe-2")}>
                    <button
                      type="button" data-file={file.id} onClick={() => open(file)} disabled={bin && !selected}
                      role={selected ? "checkbox" : undefined} aria-checked={selected ? on : undefined}
                      className={cn("min-h-11 min-w-0 rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        view === "grid" ? "grid w-full content-start gap-1 p-1" : "flex flex-1 items-center gap-3 p-2 max-sm:px-4", on && "bg-muted ring-2 ring-primary")}
                    >
                      {bin ? <span aria-hidden className={cn("grid aspect-square place-items-center rounded-lg bg-muted", view === "list" && "size-14 shrink-0")}><Trash2 className="size-6 text-muted-foreground" /></span>
                        : <Thumb file={file} className={view === "list" ? "size-14 shrink-0" : "w-full"} />}
                      <span className="grid min-w-0 text-sm">
                        <span className="truncate font-medium">{fileTitle(file)}</span>
                        <span className="truncate text-xs text-muted-foreground">{view === "list" ? `${areaName(file.area)}, ${fileDay(file.takenAt)}, ${file.takenBy}` : sort === "name" || sort === "by" ? `${fileDay(file.takenAt)}, ${file.takenBy}` : areaName(file.area)}</span>
                        {file.name ? <span className="line-clamp-2 text-xs [overflow-wrap:anywhere]">{file.name}</span> : null}
                      </span>
                    </button>
                    {bin ? <Button type="button" variant="ghost" size="sm" className={view === "grid" ? "w-full" : ""} onClick={() => void putBack(file)}>Put back</Button> : null}
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      {status === "CanLoadMore" && !narrowed ? <Button type="button" variant="ghost" className="justify-self-center" onClick={() => loadMore(60)}>Load more</Button> : null}
      {selected ? (
        <StickyActionBar role="group" aria-label="Chosen files">
          <p aria-live="polite" className="min-w-0 flex-1 text-sm font-semibold">{chosen.length ? `${chosen.length} chosen` : "Tap the files"}</p>
          {twoPhotos ? <Button type="button" size="sm" onClick={() => { setComparing(chosen); compare.open("file"); }}>Compare</Button> : null}
          {canShare ? <Button type="button" variant="ghost" size="sm" onClick={() => void share()}><Share2 aria-hidden className="size-4" />Share</Button> : null}
          {chosen.length && chosen.every(file => file.canDelete) ? <Button type="button" variant="ghost" size="sm" onClick={() => { setSelected(null); void deleteFiles(chosen); }}><Trash2 aria-hidden className="size-4" />Delete</Button> : null}
          <Button type="button" variant="ghost" size="sm" onClick={() => setSelected(null)}>Cancel</Button>
        </StickyActionBar>
      ) : null}
      {viewing ? <FileViewer customerId={customerId} files={shown} fileId={viewing} permissions={permissions} onShow={setViewing} onClose={() => setViewing(null)} returnFocus={tile}
        onDelete={deleteOne} onDetails={file => { returnToRef.current = file.id; setViewing(null); setDetails(file); }} /> : null}
      {details ? <DetailsDialog file={details} customerId={customerId} permissions={permissions} returnFocus={tile} onClose={() => setDetails(null)} onSaved={message => toast.show(message)} /> : null}
      {camera ? <CameraPanel customerId={customerId} earlier={earlier} area={startArea} onClose={() => setCamera(false)} /> : null}
      {comparing && compare.param === "file" ? <PhotoCompareDialog customerId={customerId} chosen={comparing} permissions={permissions} onClose={compare.close} /> : null}
      {picked ? <UploadDialog customerId={customerId} permissions={permissions} files={picked} area={startArea} onClose={() => setPicked(null)} /> : null}
      <Toast current={toast.current} busy={toast.busy} error={toast.error} run={toast.run} dismiss={toast.dismiss} />
    </div>
  );
}
