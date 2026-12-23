import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { clipText } from "convex/shared/clipText";
import { useId, useMemo, useState } from "react";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useCardFormat } from "@/lib/ask-ai/card-format";
import { Field, PickerSelect, initialArgs, stringArg, useOptional, useReportRequest } from "./marketing-fields";
import type { TaskFormProps } from "./task-forms";

/** The longest a question reads in the picker; the card shows it whole. */
const QUESTION_LABEL = 80;
const NO_QUESTION = { id: "", label: "" };

/**
 * Teach guest chat an answer: a title, the answer, English search words, a villa or all villas, and optionally the
 * unanswered guest question it answers. The server checks the title is new for that villa.
 */
export function TeachAnswerForm({ initial, onChange }: TaskFormProps) {
  const { t } = useCardFormat();
  const withOptional = useOptional();
  const start = useMemo(() => initialArgs(initial), [initial]);
  const [title, setTitle] = useState(stringArg(start, "title"));
  const [answer, setAnswer] = useState(stringArg(start, "answer"));
  const [terms, setTerms] = useState(stringArg(start, "search_terms"));
  const [villaId, setVillaId] = useState(stringArg(start, "villa_id"));
  const [chosen, setChosen] = useState({ ...NO_QUESTION, id: stringArg(start, "question_id") });
  const ids = { title: useId(), answer: useId(), terms: useId(), villa: useId(), question: useId() };
  const villas = useQuery(api.marketing.queries.catalog, {});
  const unanswered = useQuery(api.concierge.knowledge.adminListUnknownGroups, { status: "new" });

  // A question about one villa can only be answered for that villa or for all villas.
  const questions = unanswered?.groups
    .map((group) => group.latest)
    .filter((question) => !villaId || question.propertyId === villaId)
    .map((question) => ({
      value: question._id as string,
      label: question.userQuestion.length > QUESTION_LABEL ? `${clipText(question.userQuestion, QUESTION_LABEL)}…` : question.userQuestion,
    }));
  // The list shows only the newest report of each question. The chosen one stays chosen when a newer copy replaces it, and
  // the server checks it is still open; only another villa or "none" lets it go.
  const listed = questions?.some((option) => option.value === chosen.id) ?? true;
  const options = listed ? questions : [{ value: chosen.id, label: chosen.label || t("rows.resolvesQuestion") }, ...(questions ?? [])];
  const pickVilla = (next: string) => {
    setVillaId(next);
    const about = unanswered?.groups.find((group) => group.latest._id === chosen.id)?.latest.propertyId;
    if (next && about !== next && next !== stringArg(start, "villa_id")) setChosen(NO_QUESTION);
  };

  useReportRequest(title.trim() && answer.trim() && terms.trim()
    ? {
      title: title.trim(), answer: answer.trim(), search_terms: terms.trim(),
      ...(villaId ? { villa_id: villaId } : {}), ...(chosen.id ? { question_id: chosen.id } : {}),
    }
    : null, onChange);

  return (
    <div className="grid gap-4">
      <p className="text-sm text-muted-foreground">{t("forms.teachAnswer.intro")}</p>
      <Field id={ids.title} label={t("rows.factTitle")}>
        <Input id={ids.title} value={title} onChange={(event) => setTitle(event.target.value)} maxLength={160} autoComplete="off" placeholder={t("forms.teachAnswer.titlePlaceholder")} className="h-11" />
      </Field>
      <Field id={ids.answer} label={t("rows.factAnswer")}>
        <Textarea id={ids.answer} value={answer} onChange={(event) => setAnswer(event.target.value)} maxLength={2400} rows={4} />
      </Field>
      <Field id={ids.terms} label={t("rows.factSearchTerms")} hint={t("forms.teachAnswer.termsHint")}>
        <Input id={ids.terms} value={terms} onChange={(event) => setTerms(event.target.value)} maxLength={1200} autoComplete="off" aria-describedby={`${ids.terms}-hint`} className="h-11" />
      </Field>
      <Field id={ids.villa} label={t("rows.villaScope")}>
        <PickerSelect
          id={ids.villa}
          value={villaId}
          onChange={pickVilla}
          options={villas?.filter((villa) => villa.status === "active").map((villa) => ({ value: villa._id as string, label: villa.name }))}
          placeholder={t("values.choice.allVillas")}
          none={t("values.choice.allVillas")}
        />
      </Field>
      <Field id={ids.question} label={withOptional(t("rows.resolvesQuestion"))}>
        <PickerSelect
          id={ids.question}
          value={chosen.id}
          onChange={(id) => setChosen({ id, label: options?.find((option) => option.value === id)?.label ?? "" })}
          options={options}
          placeholder={t("forms.teachAnswer.noQuestion")}
          none={t("forms.teachAnswer.noQuestion")}
        />
      </Field>
    </div>
  );
}
