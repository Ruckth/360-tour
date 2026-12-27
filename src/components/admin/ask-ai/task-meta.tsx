import { Sparkles } from "lucide-react";
import { TASK_FORMS } from "./forms/task-forms";

/** The icon for a task; one a newer server adds before this page learns it gets the generic one. */
export function TaskIcon({ kind, className }: { kind: string; className?: string }) {
  const Icon = TASK_FORMS[kind]?.Icon ?? Sparkles;
  return <Icon aria-hidden className={className} />;
}
