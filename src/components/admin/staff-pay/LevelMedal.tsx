import { metal } from "@/components/admin/customers/TierLadder";
import { cn } from "@/lib/utils";
import type { LevelView } from "./types";

const SIZE = { sm: "size-5 text-[9px]", md: "size-7 text-[11px]" } as const;

/** A level's medal in its metal with the level's initial; greyed until reached (`on={false}`). Decorative: say the level in text beside it. */
export function LevelMedal({ level, on = true, size = "md" }: { level: LevelView; on?: boolean; size?: "sm" | "md" }) {
  return (
    <span
      aria-hidden
      data-on={on}
      className={cn(
        "grid shrink-0 place-items-center rounded-full leading-none font-extrabold text-[#1b1f27] shadow-[inset_0_0_0_1px_rgba(255,255,255,.6),0_1px_2px_rgba(0,0,0,.18)]",
        SIZE[size],
        !on && "opacity-35 grayscale",
      )}
      style={{ background: metal(level.metal) }}
    >
      {level.name.slice(0, 1).toUpperCase()}
    </span>
  );
}
