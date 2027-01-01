import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { useState, type RefObject } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { useQueryStatus } from "@/shared/convex/use-query-status";
import { errorText } from "@/shared/format/errors";

/**
 * “Answer…” from the Insert menu (363): search the approved business facts and tap one to put its words in the reply box,
 * to edit and send by hand. Reads only while open; stores nothing.
 */
export function ReplyAnswerDialog({ sessionId, finalFocus, onPick, onClose }: {
  sessionId: Id<"conversations">;
  /** Where focus goes when it closes: the reply box. */
  finalFocus: RefObject<HTMLTextAreaElement | null>;
  onPick: (text: string, label: string) => void;
  onClose: () => void;
}) {
  const [search, setSearch] = useState("");
  const { data, error } = useQueryStatus(api.concierge.businessFacts.forReply, { sessionId });
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const found = data?.facts.filter((fact) => {
    const text = `${fact.title} ${fact.body} ${fact.terms} ${fact.villa ?? ""}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="content-start" onCloseAutoFocus={(event) => { event.preventDefault(); finalFocus.current?.focus(); }}>
        <DialogHeader>
          <DialogTitle>Answer</DialogTitle>
          <DialogDescription>Approved facts. Tap one to put it in your reply.</DialogDescription>
        </DialogHeader>
        <Input type="search" aria-label="Search approved facts" placeholder="Search…" value={search}
          onChange={(event) => setSearch(event.target.value)} className="min-h-11" />
        {error ? <p role="alert" className="text-sm text-destructive">{errorText(error, "Could not load the facts. Close and try again.")}</p>
          : !found ? <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner label="Loading" />Loading facts…</p>
          : found.length === 0 ? <p role="status" className="text-sm text-muted-foreground">{data!.facts.length ? "No fact has those words." : "No approved facts yet."}</p>
          : (
            <ul className="-mx-2 max-h-[50dvh] divide-y divide-border overflow-y-auto">
              {found.map((fact) => (
                <li key={fact.factId}>
                  <button type="button" onClick={() => { onPick(fact.body, fact.title); onClose(); }}
                    className="grid min-h-11 w-full gap-0.5 rounded-md px-2 py-2.5 text-left outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
                    <span className="text-sm font-medium [overflow-wrap:anywhere]">{fact.title}{fact.villa ? <span className="font-normal text-muted-foreground"> · {fact.villa}</span> : null}</span>
                    <span className="line-clamp-2 text-sm text-muted-foreground [overflow-wrap:anywhere]">{fact.body}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        {data?.more ? <p className="text-xs text-muted-foreground">Only the 100 most recently changed facts are searched.</p> : null}
      </DialogContent>
    </Dialog>
  );
}
