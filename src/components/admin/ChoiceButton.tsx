import { Check } from "lucide-react";
import { Button, type ButtonProps } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** One of a few choices, flat: the chosen one has a tick and a tint, as in the staff picker, so Save stays the one filled button. */
export function ChoiceButton({ chosen, className, children, ...props }: ButtonProps & { chosen: boolean }) {
  return (
    <Button type="button" variant="ghost" aria-pressed={chosen} className={cn(chosen && "gap-1 bg-muted", className)} {...props}>
      {chosen ? <Check aria-hidden className="size-3.5" /> : null}
      {children}
    </Button>
  );
}
