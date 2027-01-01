import { MessagesSquare, SquarePen } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { formatWhen, useCardFormat } from "@/lib/ask-ai/card-format";
import { cn } from "@/lib/utils";
import type { ChatThreadSummary } from "./use-ask-ai-chat";
import Link from "@/platform/link";
import { opensInPlace } from "@/platform/href";
import type { Href } from "@/platform/href";

type ChatThreadsProps = {
  threads: readonly ChatThreadSummary[] | undefined;
  currentId: string | null;
  now: number;
  /** Another page of older chats is there ("Show older chats"), or on its way. */
  canLoadMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
  onOpen: (id: string) => void;
  /** The address of a past chat, for a new tab. */
  threadHref: (id: string) => Href;
  onNew: () => void;
};

/** The header's chat controls: the Chats list (this person's own chats, a page at a time) and New chat. */
export function ChatThreads({ threads, currentId, now, canLoadMore, loadingMore, onLoadMore, onOpen, onNew, threadHref }: ChatThreadsProps) {
  const format = useCardFormat();
  const { t } = format;
  const [open, setOpen] = useState(false);

  return (
    <>
      <Button type="button" variant="ghost" size="sm" className="max-sm:-ml-3 max-sm:h-11" onClick={() => setOpen(true)}>
        <MessagesSquare aria-hidden className="size-4" />
        {t("chat.chats")}
      </Button>
      <Button type="button" variant="ghost" size="sm" className="max-sm:h-11 lg:-mr-3" onClick={onNew} disabled={currentId === null}>
        <SquarePen aria-hidden className="size-4" />
        {t("chat.newChat")}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t("chat.chatsTitle")}</DialogTitle>
            <DialogDescription>{t("chat.chatsSubtitle")}</DialogDescription>
          </DialogHeader>
          {threads === undefined ? (
            <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner aria-hidden className="size-4" />{t("page.loading")}</p>
          ) : threads.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("chat.chatsEmpty")}</p>
          ) : (
            <ul className="grid max-h-[60dvh] gap-1 overflow-y-auto">
              {threads.map((thread) => (
                <li key={thread.id}>
                  <Link
                    href={threadHref(thread.id)}
                    preload={false}
                    aria-current={thread.id === currentId ? "true" : undefined}
                    onClick={opensInPlace(() => { onOpen(thread.id); setOpen(false); })}
                    className={cn(
                      "grid min-h-10 w-full gap-0.5 rounded-lg px-3 py-2 text-start transition hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      thread.id === currentId && "bg-muted",
                    )}
                  >
                    <span className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">{thread.title || t("chat.untitled")}</span>
                    <span className="text-xs text-muted-foreground">
                      {thread.pendingSince !== null ? t("chat.replying") : formatWhen(thread.updatedAt, format, now)}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          {threads?.length && (canLoadMore || loadingMore) ? (
            <Button type="button" variant="ghost" size="sm" className="justify-self-center max-sm:h-11" disabled={loadingMore} onClick={onLoadMore}>
              {loadingMore ? <Spinner aria-hidden className="size-4 text-current" /> : null}
              {t("chat.olderChats")}
            </Button>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
