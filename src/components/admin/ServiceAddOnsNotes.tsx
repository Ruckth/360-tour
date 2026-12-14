import type { Doc } from "convex/_generated/dataModel";
import { DAY_MINUTES } from "convex/shared/serviceAddOns";
import { adminStaffTabPath } from "@/components/admin/admin-routes";
import { Button } from "@/components/ui/button";
import { addOnTerms } from "@/lib/service-add-ons";
import Link from "@/platform/link";

type AddOn = Doc<"serviceAddOns">;

const names = (addOns: readonly AddOn[]) => {
  const list = addOns.map((addOn) => addOn.name);
  return list.length <= 1 ? list.join("") : `${list.slice(0, -1).join(", ")} or ${list[list.length - 1]}`;
};

/** Category is free text, so renaming it on one service quietly drops the add-ons linked by category. */
export function CategoryRenameWarning({ serviceName, from, to, lost, onKeep }: {
  serviceName: string;
  from: string;
  to: string;
  /** Active add-ons that reach this service only through `from`. */
  lost: readonly AddOn[];
  onKeep: () => void;
}) {
  return (
    <div role="status" className="grid justify-items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950">
      <p>
        {lost.length === 1 ? "1 add-on goes" : `${lost.length} add-ons go`} with “{from}”. Saved as “{to}”, {serviceName || "this service"} won’t offer {names(lost)} any more.
      </p>
      <Button type="button" size="sm" variant="outline" onClick={onKeep}>Keep “{from}”</Button>
    </div>
  );
}

/** Read-only: the add-ons a guest can add to this service. They are edited in their own tab. */
export function ServiceAddOnsExcerpt({ linked, category, longestMin, bufferMin }: {
  category: string;
  linked: readonly { addOn: AddOn; via: "service" | "category" }[];
  longestMin: number;
  bufferMin: number;
}) {
  const total = longestMin + linked.reduce((sum, { addOn }) => sum + addOn.durationMin, 0);
  const fits = total + bufferMin <= DAY_MINUTES;
  return (
    <section aria-labelledby="sv-addons" className="grid gap-2 rounded-lg border border-border/60 p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 id="sv-addons" className="text-sm font-medium">Add-ons for this service</h3>
        <Link href={adminStaffTabPath("addons")} className="text-xs font-medium text-foreground underline underline-offset-2">Edit in Add-ons</Link>
      </div>
      <p className="text-xs text-muted-foreground">Read-only: add-ons are edited in their own tab.</p>
      {linked.length ? (
        <ul className="grid gap-1.5">
          {linked.map(({ addOn, via }) => (
            <li key={addOn._id} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 text-sm">
              <span className="min-w-0 [overflow-wrap:anywhere]">
                <span className="font-medium text-foreground">{addOn.name}</span>{" "}
                <span className="text-xs tabular-nums text-muted-foreground">{addOnTerms(addOn)}</span>
              </span>
              <span className="text-xs text-muted-foreground">{via === "service" ? "This service" : `${category} category`}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">No add-ons go with this service.</p>
      )}
      {linked.length && Number.isFinite(longestMin) ? (
        <p className={fits ? "text-xs text-muted-foreground" : "text-xs text-destructive"}>
          With every add-on the longest booking is {total.toLocaleString("en-US")} min, then {bufferMin} min turnaround.{" "}
          {fits ? "It fits in one day." : "It doesn’t fit in one day."}
        </p>
      ) : null}
    </section>
  );
}
