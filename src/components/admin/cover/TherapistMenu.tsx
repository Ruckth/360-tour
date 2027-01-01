import type { ComponentProps, ReactNode } from "react";
import { useState } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Spinner } from "@/components/ui/spinner";
import { wantHand, WhenHere } from "@/components/admin/in-hand/load";
import type { TherapistLines } from "@/components/admin/in-hand/TherapistLines";

type Given = ComponentProps<typeof TherapistLines>;

/** The head of a therapist's column: pressed, it says what can be done with their day. Its lines load with the calendar's bar. */
export function TherapistMenu({ children, ...lines }: Given & { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const closing = <Args extends unknown[]>(run: (...args: Args) => void) => (...args: Args) => { setOpen(false); run(...args); };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" aria-label={`${lines.person.name}: break or time off`} onPointerEnter={wantHand} onPointerDown={wantHand} onFocus={wantHand} className="-my-1 flex min-h-11 min-w-0 flex-1 items-center gap-2.5 rounded-md text-start outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-muted">{children}</button>
      </PopoverTrigger>
      <PopoverContent align="start" collisionPadding={8} aria-label={lines.person.name} className="w-72 p-1.5">
        <WhenHere before={<Spinner label="Opening" />}>{({ TherapistLines }) => <TherapistLines {...lines} onBreak={closing(lines.onBreak)} onOther={closing(lines.onOther)} onEdit={closing(lines.onEdit)} onSaved={closing(lines.onSaved)} />}</WhenHere>
      </PopoverContent>
    </Popover>
  );
}
