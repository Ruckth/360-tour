import { SelectField } from "@/components/ui/select-field";
import { useDialogContainer } from "@/components/ui/use-dialog-container";
import { day } from "./common";

/** The two days picked for a comparison; nothing picked means the newest against what came before it. */
export type Picked = { older?: string; newer?: string };

/** The older and newer of a list, newest first. `older` is set only when the person chose it. */
export function pickedPair<T extends { id: string }>(items: readonly T[], picked: Picked) {
  const at = Math.max(0, items.findIndex((item) => item.id === picked.newer));
  return { at, newer: items[at], older: items.slice(at + 1).find((item) => item.id === picked.older) };
}

/** Choosing which two days to compare, shown once there are more than two. */
export function DatePair({ items, picked, onPick }: { items: readonly { id: string; date: string }[]; picked: Picked; onPick: (picked: Picked) => void }) {
  const { container, ref } = useDialogContainer();
  if (items.length < 3) return null;
  const { at, newer, older } = pickedPair(items, picked);
  const name = (item: { id: string; date: string }) => {
    const sameDay = items.filter((other) => other.date === item.date);
    return sameDay.length > 1 ? `${day(item.date)} (${sameDay.length - sameDay.findIndex((other) => other.id === item.id)})` : day(item.date);
  };
  const options = (list: typeof items) => list.map((item) => ({ value: item.id, label: name(item) }));
  return (
    <div ref={ref} className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
      <SelectField aria-label="Older date" className="w-auto" container={container ?? undefined} value={(older ?? items[at + 1])?.id ?? ""}
        options={options(items.slice(at + 1))} onValueChange={(id) => onPick({ newer: newer.id, older: id })} />
      <span className="text-muted-foreground">and</span>
      <SelectField aria-label="Newer date" className="w-auto" container={container ?? undefined} value={newer.id}
        options={options(items.slice(0, -1))} onValueChange={(id) => onPick({ newer: id, older: older?.id })} />
    </div>
  );
}
