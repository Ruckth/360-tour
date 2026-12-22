import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { useEffect, useId, useMemo, useState } from "react";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useCardFormat } from "@/lib/ask-ai/card-format";
import { Field, PickerSelect, initialArgs, requestText, stringArg, useOptional } from "./marketing-fields";
import type { TaskFormProps } from "./task-forms";

/** The longest a question reads in the picker; the card shows it whole. */
const QUESTION_LABEL = 80;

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
  const [questionId, setQuestionId] = useState(stringArg(start, "question_id"));
  const ids = { title: useId(), answer: useId(), terms: useId(), villa: useId(), question: useId() };
  const villas = useQuery(api.marketing.queries.catalog, {});
  const unanswered = useQuery(api.concierge.knowledge.adminListUnknownGroups, { status: "new" });

  // A question about one villa can only be answered for that villa or for all villas.
  const questions = unanswered?.groups
    .map((group) => group.latest)
    .filter((question) => !villaId || question.propertyId === villaId)
    .map((question) => ({
      value: question._id as string,
      label: question.userQuestion.length > QUESTION_LABEL ? `${question.userQuestion.slice(0, QUESTION_LABEL)}…` : question.userQuestion,
    }));
  const question = questions?.some((option) => option.value === questionId) ? questionId : "";
  // An Edit keeps its question while the list is still loading.
  const chosen = questions === undefined ? questionId : question;

  const request = requestText(title.trim() && answer.trim() && terms.trim()
    ? {
      title: title.trim(), answer: answer.trim(), search_terms: terms.trim(),
      ...(villaId ? { villa_id: villaId } : {}), ...(chosen ? { question_id: chosen } : {}),
    }
    : null);
  useEffect(() => {
    onChange(request === null ? null : (JSON.parse(request) as unknown));
  }, [request, onChange]);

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
          onChange={setVillaId}
          options={villas?.filter((villa) => villa.status === "active").map((villa) => ({ value: villa._id as string, label: villa.name }))}
          placeholder={t("values.choice.allVillas")}
          none={t("values.choice.allVillas")}
        />
      </Field>
      <Field id={ids.question} label={withOptional(t("rows.resolvesQuestion"))}>
        <PickerSelect
          id={ids.question}
          value={question}
          onChange={setQuestionId}
          options={questions}
          placeholder={t("forms.teachAnswer.noQuestion")}
          none={t("forms.teachAnswer.noQuestion")}
        />
      </Field>
    </div>
  );
}
