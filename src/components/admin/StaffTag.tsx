import { ChevronDown, UserRound } from "lucide-react";
import type { Doc } from "convex/_generated/dataModel";
import { StaffAvatar } from "@/components/admin/StaffAvatar";
import { cn } from "@/lib/utils";

/**
 * One person the way a till names them: a small photo and their first name, no border. With
 * `onClick` it is a button (who sold this, who did this); with nobody yet it shows `placeholder`.
 */
export function StaffTag({ staff, onClick, chevron, placeholder = "Choose", suffix, muted, className, "aria-label": ariaLabel }: {
  staff: Pick<Doc<"staff">, "name" | "avatarUrl" | "color"> | null;
  onClick?: () => void;
  /** A small ▾ after the name: tapping changes the person. */
  chevron?: boolean;
  placeholder?: string;
  /** Muted words after the name, such as "(default)". */
  suffix?: string;
  /** The name in muted ink: a suggestion nobody chose yet. */
  muted?: boolean;
  className?: string;
  "aria-label"?: string;
}) {
  const inner = (
    <>
      {staff ? <StaffAvatar staff={staff} className="size-5 text-[9px]" /> : <UserRound aria-hidden className="size-4 shrink-0 text-muted-foreground" />}
      <span className={cn("min-w-0 truncate", (!staff || muted) && "text-muted-foreground")}>
        {staff ? staff.name.split(" ")[0] : placeholder}
        {suffix ? <span className="font-normal text-muted-foreground"> {suffix}</span> : null}
      </span>
      {chevron ? <ChevronDown aria-hidden className="size-3.5 shrink-0 text-muted-foreground" /> : null}
    </>
  );
  const base = cn("inline-flex min-w-0 items-center gap-1.5 text-sm font-medium", className);
  return onClick ? (
    <button type="button" aria-label={ariaLabel} onClick={onClick} className={cn(base, "h-8 rounded-md px-1.5 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring")}>
      {inner}
    </button>
  ) : (
    <span className={base}>{inner}</span>
  );
}
