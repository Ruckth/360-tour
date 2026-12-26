import { useQueries, type RequestForQueries } from "convex/react";
import { useMemo, useState } from "react";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import type { api } from "convex/_generated/api";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { CameraPanel } from "../files/pieces/LazyCamera";
import { useOpenedFiles } from "../files/use-files";
import { CardShell } from "../health/ui/common";
import type { VisitCardProps } from "../types";
import { CompareButton } from "./CompareHost";
import { comparablePhotos, type PhotoAngle } from "./compare-rules";
import { PHOTO_VIEWS, PhotoCompare } from "./pieces/PhotoCompare";
import { FIRST_PHOTOS, photosQuery } from "./pieces/photos-query";
import { useRememberedView } from "./remember-view";

/** Compare photos: two dates of one angle, on the page. */
export default function ComparePhotosCard(props: VisitCardProps) {
  const { customerId, permissions, visit } = props;
  if (!permissions.includes("photoSee")) return null;
  return (
    <CardShell title="Compare photos">
        {customerId ? (
          <InlineErrorBoundary message="Couldn't show the photos." resetKey={`${customerId}:${visit.key}`}>
            <Photos key={`${customerId}:${visit.key}`} {...props} customerId={customerId} />
          </InlineErrorBoundary>
        ) : <p className="text-sm text-muted-foreground">Link a customer to keep photos.</p>}
    </CardShell>
  );
}

function Photos({ customerId, permissions, visit, view: setting }: VisitCardProps & { customerId: Id<"customers"> }) {
  const opened = useOpenedFiles(customerId, permissions, { first: FIRST_PHOTOS });
  const requests = useMemo((): RequestForQueries => opened.ready ? { photos: photosQuery(customerId) } : {}, [opened.ready, customerId]);
  const answer = useQueries(requests).photos;
  const [view, setView] = useRememberedView("cmp", PHOTO_VIEWS.map(([id]) => id), setting);
  const [camera, setCamera] = useState<{ angle?: PhotoAngle; area?: string } | null>(null);
  if (opened.failed || answer instanceof Error) throw new Error("Photos are not open");
  const files = (answer as FunctionReturnType<typeof api.visits.files.list> | undefined)?.page ?? opened.first;
  if (!files) return <SkeletonRows label="Loading photos" rows={2} />;
  // Before there is a photo to compare, "Photos and files" already has the way to take one.
  const take = permissions.includes("photoAdd") && (comparablePhotos(files).length > 0 || !visit.cards.some((card) => card.id === "files"));
  return (
    <>
      <PhotoCompare files={files} view={view} setView={setView} onTake={take ? (angle, area) => setCamera({ angle, area }) : undefined} />
      {files.length ? <div className="justify-self-start"><CompareButton card="cmp" /></div> : null}
      {camera ? <CameraPanel customerId={customerId} earlier={comparablePhotos(files)} area={camera.area ?? visit.activityKey} visit={visit} startAngle={camera.angle} onClose={() => setCamera(null)} /> : null}
    </>
  );
}
