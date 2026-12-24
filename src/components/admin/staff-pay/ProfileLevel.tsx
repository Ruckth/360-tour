import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { Spinner } from "@/components/ui/spinner";
import { LevelRoad } from "./LevelRoad";
import { StaffLevelCard } from "./StaffLevelCard";
import { fullDate, monthOnlyLabel } from "./staff-pay-copy";

/** The profile's aside: the level card, the road to the next level and this month against its rule. */
export function ProfileLevel({ staffId }: { staffId: Id<"staff"> }) {
  const view = useQuery(api.services.pay.profile.profile, { staffId });
  if (view === undefined) return <Spinner label="Loading level" />;
  if (!view.enabled || !view.found) return null;
  const { level, header, business, month } = view;
  if (!level.current) {
    return (
      <div className="grid gap-1 text-sm">
        <p className="font-medium">No level yet</p>
        <p className="text-muted-foreground">
          {level.ladder.length ? "Choose a level in the pay plan to start the level card." : "Add levels in Staff › Pay › Levels, then choose one in the pay plan."}
        </p>
      </div>
    );
  }
  const next = level.next;
  return (
    <>
      <StaffLevelCard
        business={business}
        staffId={staffId}
        name={header.name}
        level={level.current}
        since={fullDate(level.since ?? header.hireDate)}
        next={next ? { name: next.name, monthsMet: level.monthsMet, monthsNeeded: level.monthsNeeded } : undefined}
        ladder={{ levels: level.ladder, heldIndex: level.heldIndex, conditions: level.conditions, months: level.monthsNeeded, note: level.note ?? undefined }}
      />
      {next ? (
        <LevelRoad
          title={`Road to ${next.name}`}
          month={month.month}
          monthsMet={level.monthsMet}
          monthsNeeded={level.monthsNeeded}
          settling={level.settling}
          conditions={level.conditions}
          label={`${monthOnlyLabel(month.month)} against the ${next.name} rule`}
        >
          {level.note ? <p className="text-xs text-muted-foreground">{level.note}</p> : null}
          {!level.monthsNeeded ? <p className="text-xs text-muted-foreground">No level-up rule leads to {next.name} yet.</p> : null}
        </LevelRoad>
      ) : (
        <p className="text-sm text-muted-foreground">Top level. There’s no level above {level.current.name}.</p>
      )}
    </>
  );
}
