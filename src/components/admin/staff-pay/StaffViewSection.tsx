import type { PayProgramme } from "convex/shared/staffPay/programme";
import { InfoTip } from "@/components/ui/info-tip";
import { Row } from "@/components/ui/layout/row";
import { SelectField } from "@/components/ui/select-field";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { LEADERBOARD_METRIC_OPTIONS, LEADERBOARD_OPTIONS, LIST } from "./staff-pay-copy";

type StaffView = PayProgramme["staffView"];

/** What staff see in My pay: self-view switch, leaderboard mode and skill metric. Instant saves. */
export function StaffViewSection({
  staffView,
  onSave,
}: {
  staffView: StaffView;
  onSave: (patch: Partial<StaffView>, key: string, what: string) => void;
}) {
  const modeLabel = LEADERBOARD_OPTIONS.find((opt) => opt.value === staffView.leaderboard)?.label ?? staffView.leaderboard;
  const metricLabel =
    LEADERBOARD_METRIC_OPTIONS.find((opt) => opt.value === staffView.leaderboardMetric)?.label ?? staffView.leaderboardMetric;

  return (
    <section className="grid gap-2" aria-label="What staff see">
      <h3 className="text-sm font-semibold">What staff see</h3>
      <ul className={LIST}>
        <Row
          onClick={() => onSave({ selfView: !staffView.selfView }, "staffView:selfView", "staff self-view")}
          pressed={staffView.selfView}
          title="Staff can see their own pay (My pay)"
          subtitle={staffView.selfView ? "Each staff member can view their own pay and progress." : "My pay is hidden from staff."}
          trailing={
            <Switch
              checked={staffView.selfView}
              onCheckedChange={(selfView) => onSave({ selfView }, "staffView:selfView", "staff self-view")}
              aria-label="Staff can see their own pay (My pay)"
            />
          }
        />

        <Row
          onClick={() => {}}
          disabled
          title="Leaderboard"
          subtitle={modeLabel}
          controls={
            <ToggleGroup<StaffView["leaderboard"]>
              variant="segmented"
              tone="subtle"
              sizing="fit"
              value={staffView.leaderboard}
              onValueChange={(leaderboard) => onSave({ leaderboard }, "staffView:leaderboard", "leaderboard mode")}
              aria-label="Leaderboard mode"
            >
              {LEADERBOARD_OPTIONS.map((opt) => (
                <ToggleGroupItem key={opt.value} value={opt.value}>{opt.label}</ToggleGroupItem>
              ))}
            </ToggleGroup>
          }
        />

        <Row
          onClick={() => {}}
          disabled
          title="Leaderboard metric"
          subtitle={metricLabel}
          trailing={<InfoTip label="About the leaderboard">Ranks a skill, never pay.</InfoTip>}
          controls={
            <div className="max-w-xs">
              <SelectField
                aria-label="Leaderboard metric"
                value={staffView.leaderboardMetric}
                onValueChange={(value) =>
                  onSave(
                    { leaderboardMetric: value as StaffView["leaderboardMetric"] },
                    "staffView:leaderboardMetric",
                    "leaderboard metric",
                  )
                }
                options={LEADERBOARD_METRIC_OPTIONS}
              />
            </div>
          }
        />
      </ul>
    </section>
  );
}
