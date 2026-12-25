import { useQueries } from "convex/react";
import { useMemo, useState } from "react";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import type { api } from "convex/_generated/api";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { Button } from "@/components/ui/button";
import type { CustomerPermission } from "convex/shared/customerPermissions";
import { DetailsDialog } from "../files/pieces/DetailsDialog";
import { Thumb } from "../files/pieces/Thumb";
import type { CustomerFile } from "../files/use-files";
import { CompareFrame, useCustomerName } from "./CompareFrame";
import { groupKey } from "./compare-rules";
import { PHOTO_VIEWS, PhotoCompare } from "./pieces/PhotoCompare";
import { photosQuery } from "./pieces/photos-query";
import { useRememberedView } from "./remember-view";

type Props = { customerId: Id<"customers">; chosen: readonly CustomerFile[]; permissions: readonly CustomerPermission[]; onClose: () => void };

/**
 * Compare from an open file or a selection, over the whole screen: the same photo compare as the card.
 * Close (and Back) through the caller's `?compare=file`.
 */
export default function PhotoCompareDialog({ customerId, chosen, permissions, onClose }: Props) {
  const requests = useMemo(() => ({ photos: photosQuery(customerId) }), [customerId]);
  const answer = useQueries(requests).photos;
  const listed = answer instanceof Error ? null : answer as FunctionReturnType<typeof api.visits.files.list> | undefined;
  const [view, setView] = useRememberedView("cmp", PHOTO_VIEWS.map(([id]) => id), undefined);
  const name = useCustomerName(customerId);
  const [settingAngle, setSettingAngle] = useState(false);
  // The photo that was opened, as it is now.
  const first = listed?.page.find((file) => file.id === chosen[0].id) ?? chosen[0];
  // Photos of different activities or angles are never put beside each other.
  const [differ] = useState(() => new Set(chosen.map(groupKey)).size > 1);
  const why = !first.angle ? "This photo has no angle, so it can’t be compared."
    : listed && !listed.isDone && !listed.page.some((file) => file.id === first.id) ? "Only the newest 100 photos can be compared, and this one is older." : null;
  return (
    <CompareFrame name={name} description="Older on the left." onClose={onClose}>
      {listed === null || !permissions.includes("photoSee") ? <p role="status" className="text-sm">You can no longer see these photos.</p>
        : !listed ? <SkeletonRows label="Loading photos" rows={3} />
          : why ? (
            <div className="grid justify-items-start gap-3">
              <p role="status" className="text-sm">{why}</p>
              {!first.angle && first.canChange ? <Button type="button" variant="outline" onClick={() => setSettingAngle(true)}>Set the angle</Button> : null}
              <div className="w-32"><Thumb file={first} className="w-full" /></div>
            </div>
          ) : (
            <>
              {differ ? <p role="status" className="text-sm">These two photos are from different activities or angles, so they aren’t compared.</p> : null}
              {listed.isDone ? null : <p className="text-xs text-muted-foreground">Only the newest 100 photos are shown.</p>}
              <PhotoCompare full files={listed.page} view={view} setView={setView} initial={differ ? [chosen[0].id] : chosen.map((file) => file.id)} />
            </>
          )}
      {settingAngle ? <DetailsDialog file={first} customerId={customerId} permissions={permissions} onClose={() => setSettingAngle(false)} onSaved={() => setSettingAngle(false)} /> : null}
    </CompareFrame>
  );
}
