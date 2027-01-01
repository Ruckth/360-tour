import type { Doc } from "convex/_generated/dataModel";
import { Heart } from "lucide-react";
import { cn } from "@/lib/utils";

/** With the therapist they asked for. Without one on record nothing is known, which isn't "no". */
export const hasAskedFor = ({ askedStaffId, staffId }: Pick<Doc<"appointments">, "askedStaffId" | "staffId">) => askedStaffId !== undefined && askedStaffId === staffId;

/** A small heart on a booking; what it stands next to says it in words (`title`, a label). */
export const AskedHeart = ({ className }: { className?: string }) => <Heart aria-hidden data-asked="" className={cn("size-3 shrink-0 fill-current", className)} />;
