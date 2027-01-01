import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** A failed part of a Customers page, with its retry, padded to sit inside a card or list. */
export function Failure({ message, retry, className }: { message: string; retry: () => void; className?: string }) {
  return (
    <div role="alert" className={cn("grid justify-items-start gap-3 p-4 text-sm", className)}>
      <p className="text-destructive">{message}</p>
      <Button variant="ghost" className="-ml-4" onClick={retry}>Try again</Button>
    </div>
  );
}
