import { useState } from "react";
import { SelectField } from "@/components/ui/select-field";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useDialogContainer } from "@/components/ui/use-dialog-container";
import type { FunctionReturnType } from "convex/server";
import type { api } from "convex/_generated/api";
import { formatDate } from "@/shared/format/dates";
import { answerRows, closedSet, NOT_SHOWN } from "../compare-rules";

export type AnswerSet = FunctionReturnType<typeof api.visits.answers.compare>["answers"][number];
export type FormAnswers = { key: string; name: string; answers: readonly AnswerSet[]; more?: boolean };
export const ANSWER_VIEWS = [["diff", "Changes"], ["all", "All answers"]] as const;
export type AnswerView = (typeof ANSWER_VIEWS)[number][0];

const when = (answer: AnswerSet, fallback: string) => answer.date ? formatDate(answer.date) : fallback;

/** One form on two dates, side by side. */
export function AnswersCompare({ forms, view, setView }: { forms: readonly FormAnswers[]; view: AnswerView; setView: (view: AnswerView) => void }) {
  const [formKey, setForm] = useState("");
  const [picked, setPicked] = useState<{ older?: string; newer?: string }>({});
  const { container, ref } = useDialogContainer();
  const form = forms.find((item) => item.key === formKey) ?? forms[0];
  if (!form) return <p className="text-sm text-muted-foreground">No form answers yet.</p>;
  const newer = form.answers.find((item) => item.id === picked.newer) ?? form.answers[0];
  const older = form.answers.find((item) => item.id === picked.older && item !== newer) ?? form.answers.find((item) => item !== newer);
  const [first, second] = older && form.answers.indexOf(older) < form.answers.indexOf(newer) ? [newer, older] : [older, newer];
  const rows = answerRows(first, second);
  const changed = rows.filter((row) => row.state === "changed").length;
  const added = rows.filter((row) => row.state === "new").length;
  const unread = closedSet(second) || !!first && closedSet(first);
  const shown = view === "diff" && first ? rows.filter((row) => row.state === "changed" || row.state === "new") : rows;
  const pick = (label: string, value: AnswerSet, side: "older" | "newer") => (
    <SelectField aria-label={label} className="w-auto" container={container ?? undefined} value={value.id}
      onValueChange={(id) => setPicked({ older: first!.id, newer: second.id, [side]: id })}
      options={form.answers.map((item, index) => ({ value: item.id, label: `${when(item, `Entry ${form.answers.length - index}`)}${closedSet(item) ? ` · ${NOT_SHOWN}` : ""}` }))} />
  );
  return (
    <div ref={ref} className="grid min-w-0 gap-3">
      {forms.length > 1 ? (
        <ToggleGroup sizing="fit" variant="segmented" aria-label="Form" value={form.key} onValueChange={(value: string) => { setForm(value); setPicked({}); }}>
          {forms.map((item) => <ToggleGroupItem key={item.key} value={item.key}>{item.name}</ToggleGroupItem>)}
        </ToggleGroup>
      ) : <h3 className="text-sm font-semibold">{form.name}</h3>}
      {first ? (
        <>
          <ToggleGroup sizing="fit" variant="segmented" aria-label="View of answers" value={view} onValueChange={(value: AnswerView) => setView(value)}>
            {ANSWER_VIEWS.map(([id, label]) => <ToggleGroupItem key={id} value={id}>{label}</ToggleGroupItem>)}
          </ToggleGroup>
          {form.answers.length > 2 ? <div className="flex flex-wrap items-center gap-2">{pick("Older answers", first, "older")}{pick("Newer answers", second, "newer")}</div> : null}
          <p className="text-sm">
            {unread ? "One of these two is not shown to you, so they aren’t compared."
              : `${changed === 0 ? "No answer that can be compared has changed." : changed === 1 ? "1 answer changed." : `${changed} answers changed.`}${added ? ` ${added === 1 ? "1 question is new." : `${added} questions are new.`}` : ""}`}
          </p>
        </>
      ) : <p className="text-sm text-muted-foreground">Only one set of answers so far. Nothing to compare yet.</p>}
      {form.more ? <p className="text-xs text-muted-foreground">Only the newest {form.answers.length} sets of answers are shown.</p> : null}
      {closedSet(second) && (!first || closedSet(first)) ? <p className="text-sm text-muted-foreground">{NOT_SHOWN}.</p> : shown.length ? (
        <table className="w-full table-fixed text-sm [overflow-wrap:anywhere]">
          <caption className="sr-only">{form.name}: answers by date</caption>
          <thead>
            <tr className="text-left">
              <th className="w-2/5 py-1 pe-2 font-medium">Question</th>
              {first ? <th className="py-1 pe-2 font-medium">{when(first, "Before")}</th> : null}
              <th className="py-1 font-medium">{when(second, "Latest")}</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((row) => (
              <tr key={row.key} className="border-t border-border align-top">
                <th scope="row" className="py-2 pe-2 text-left font-normal">{row.label}</th>
                {first ? <td className="py-2 pe-2 text-muted-foreground">{row.before}</td> : null}
                <td className="py-2">
                  <span className={row.state === "changed" ? "font-semibold" : undefined}>{row.after}</span>
                  {row.state === "new" || view === "all" && row.state === "changed" ? <span className="ms-1 inline-block rounded border border-border px-1 text-xs">{row.state === "new" ? "New" : "Changed"}</span> : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </div>
  );
}
