import { cn } from "@/lib/utils";

/** `taken`: money taken off, drawn striped and apart from what adds up. */
export type SplitPart = { key: string; amount: number; color: string; taken?: boolean };

/** One thin bar cut into parts by their share, the smallest still a dot. `label` says the same in words, amounts included. */
export function SplitBar({ label, parts }: { label: string; parts: readonly SplitPart[] }) {
  return (
    <div role="img" aria-label={label} className="flex h-2 w-full gap-0.5 overflow-hidden rounded-full">
      {parts.map(({ key, amount, color, taken }) => (
        <span
          key={key}
          className={cn("block h-2 min-w-1 rounded-full", taken && "ms-1.5")}
          style={{ flex: `${Math.abs(amount)} 1 0`, background: taken ? `repeating-linear-gradient(135deg, ${color} 0 3px, transparent 3px 5px)` : color }}
        />
      ))}
    </div>
  );
}
