import { usePaginatedQuery } from "convex/react";
import { Camera } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { Button } from "@/components/ui/button";
import { Toast, useToast } from "@/components/ui/toast";
import Link from "@/platform/link";
import { customerVisitPath } from "../page/visit-links";
import type { VisitCardComponent, VisitCardProps } from "../types";
import { CameraPanel } from "./pieces/LazyCamera";
import { FileViewer } from "./pieces/FileViewer";
import { Pending } from "./pieces/Pending";
import { Thumb } from "./pieces/Thumb";
import { useNoFilesWords } from "./pieces/useNoFilesWords";
import { useDeleteFiles } from "./useDelete";
import { fileDay, fileTitle, useOpenedFiles } from "./use-files";

/** Without one of these, no file can be opened or added, so there is no card. */
const FILE_PERMISSIONS: readonly string[] = ["photoSee", "photoAdd", "healthSee", "healthAdd", "forms"];

const SHOWN = 6;

/** Photos and forms of this kind of visit: the newest six. */
const FilesCard: VisitCardComponent = ({ visit, customerId, permissions }) => !permissions.some(permission => FILE_PERMISSIONS.includes(permission)) ? null : (
  <section aria-label="Photos and files" className="grid min-w-0 content-start gap-3 rounded-xl border border-border bg-card p-4">
    <h2 className="text-base font-semibold">Photos and files</h2>
    {customerId ? (
      <InlineErrorBoundary message="Couldn't show the files." resetKey={`${customerId}:${visit.key}`}>
        <Recent key={`${customerId}:${visit.key}`} visit={visit} customerId={customerId} permissions={permissions} />
      </InlineErrorBoundary>
    ) : <p className="text-sm text-muted-foreground">Link a customer to keep photos and files.</p>}
  </section>
);
export default FilesCard;

function Recent({ visit, customerId, permissions }: Pick<VisitCardProps, "visit" | "permissions"> & { customerId: Id<"customers"> }) {
  const opened = useOpenedFiles(customerId, permissions, { first: { area: visit.activityKey, limit: SHOWN } });
  const { results, status, loadMore } = usePaginatedQuery(api.visits.files.list,
    opened.ready ? { customerId, bin: false, order: "newest" as const, area: visit.activityKey } : "skip", { initialNumItems: SHOWN });
  const [viewing, setViewing] = useState<string | null>(null);
  const [camera, setCamera] = useState(false);
  const noFiles = useNoFilesWords(customerId, permissions);
  const toast = useToast();
  const deleteFiles = useDeleteFiles(toast);
  const nothingYet = !results.length;
  useEffect(() => { if (nothingYet && status === "CanLoadMore") loadMore(100); }, [nothingYet, status, loadMore]);
  const rootRef = useRef<HTMLDivElement>(null);
  const returnToRef = useRef<string | null>(null);
  const tile = () => rootRef.current?.querySelector<HTMLElement>(returnToRef.current ? `[data-file="${returnToRef.current}"]` : "[data-add]") ?? rootRef.current?.querySelector<HTMLElement>("a") ?? null;
  if (opened.failed) throw new Error("Files are not open");
  const coming = !opened.ready || status === "LoadingFirstPage";
  const files = coming ? opened.first ?? [] : results.slice(0, SHOWN);
  return (
    <div ref={rootRef} className="grid min-w-0 gap-3">
      <Pending customerId={customerId} />
      {!files.length && (coming || noFiles === undefined) ? <SkeletonRows label="Loading files" rows={2} />
        : files.length ? (
          <ul className="grid grid-cols-3 gap-2">
            {files.map(file => (
              <li key={file.id} className="min-w-0">
                <button type="button" data-file={file.id} onClick={() => { returnToRef.current = file.id; setViewing(file.id); }} className="grid min-h-11 w-full gap-1 rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  <Thumb file={file} className="w-full" />
                  <span className="truncate text-xs">{fileTitle(file)}</span>
                  <span className="truncate text-xs text-muted-foreground">{fileDay(file.takenAt)}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-muted-foreground">{noFiles}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {permissions.includes("photoAdd") ? <Button type="button" variant="outline" data-add onClick={() => setCamera(true)}><Camera aria-hidden className="size-4" />Take photos</Button> : null}
        <Link href={customerVisitPath(customerId, { tab: "files", visit: visit.key })} className="inline-flex min-h-11 items-center text-sm underline underline-offset-4">All files</Link>
      </div>
      {viewing ? <FileViewer customerId={customerId} files={files} fileId={viewing} permissions={permissions} onShow={id => { returnToRef.current = id; setViewing(id); }} onClose={() => setViewing(null)} returnFocus={tile}
        onDelete={file => { const at = files.findIndex(item => item.id === file.id); returnToRef.current = (files[at + 1] ?? files[at - 1])?.id ?? null; setViewing(null); void deleteFiles([file]); }} /> : null}
      {camera ? <CameraPanel customerId={customerId} earlier={permissions.includes("photoSee") ? results : []} area={visit.activityKey} visit={visit} onClose={() => setCamera(false)} /> : null}
      <Toast current={toast.current} busy={toast.busy} error={toast.error} run={toast.run} dismiss={toast.dismiss} />
    </div>
  );
}
