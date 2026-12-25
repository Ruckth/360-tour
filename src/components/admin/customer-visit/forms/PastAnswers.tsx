import { useMutation, useQuery } from "convex/react";
import { useEffect, useState } from "react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { FunctionReturnType } from "convex/server";
import { MESSAGE_LANGUAGE_NAMES } from "convex/shared/guestProfileOptions";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { staffDate, staffTime } from "@/shared/format/dates";
import { useFileUrl } from "../files/use-files";
import { translateFormText, useFormCopy } from "./form-copy";

type Answer = FunctionReturnType<typeof api.visits.answers.compare>["answers"][number];
type Question = Answer["questions"][number];
/** One question in one set of words. */
type Words = { label: (question: Question) => string; value: (question: Question, value: string | number | boolean) => string };

const ENGLISH: Words = { label: (question) => question.label, value: (_, value) => typeof value === "boolean" ? value ? "Yes" : "No" : String(value) };

/** The paragraphs that were agreed, then the questions with what was answered. */
function Sheet({ answer, words, lang }: { answer: Answer; words: Words; lang: string }) {
  return (
    <div lang={lang} className="grid min-w-0 gap-3">
      {answer.questions.filter((question) => question.type === "info").map((question) => <p key={question.key} className="whitespace-pre-line rounded-lg bg-muted p-3 leading-relaxed [overflow-wrap:anywhere]">{words.label(question)}</p>)}
      <dl className="grid min-w-0 divide-y divide-border empty:hidden">
        {answer.questions.filter((question) => question.type !== "info" && question.type !== "signature").map((question) => {
          const value = answer.answers[question.key];
          return (
            <div key={question.key} className="grid gap-0.5 py-2">
              <dt className="text-muted-foreground [overflow-wrap:anywhere]">{words.label(question)}</dt>
              <dd className="font-medium [overflow-wrap:anywhere]">{answer.hidden.includes(question.key) ? "Not shown to you" : value === undefined ? "No answer" : words.value(question, value)}</dd>
            </div>
          );
        })}
      </dl>
    </div>
  );
}

/** A signed form as the signer saw it: in their language, with the form's own words one tap away. */
function Read({ answer }: { answer: Answer }) {
  const other = answer.signed && answer.language !== "en" ? answer.language : null;
  // Only for forms signed before the words were kept.
  const today = useFormCopy(other && !answer.wording ? other : "en");
  if (!other) return <Sheet answer={answer} words={ENGLISH} lang="en" />;
  const line = (question: Question) => answer.wording?.lines.find((item) => item.key === question.key);
  const t = (source: string) => translateFormText(today, source);
  const words: Words = {
    label: (question) => line(question)?.text ?? t(question.label),
    value: (question, value) => {
      const chosen = typeof value === "boolean" ? value ? "yes" : "no" : String(value);
      return line(question)?.choices?.find((item) => item.value === chosen)?.text ?? (typeof value === "boolean" ? value ? today.ui.yes : today.ui.no : t(chosen));
    },
  };
  return (
    <>
      <p className="text-muted-foreground">
        {answer.wording ? `Shown in ${MESSAGE_LANGUAGE_NAMES[other]}.` : `Shown in ${MESSAGE_LANGUAGE_NAMES[other]}. The words here are today’s translation.`}
      </p>
      <Sheet answer={answer} words={words} lang={other} />
      <details className="min-w-0">
        <summary className="flex min-h-11 cursor-pointer items-center font-medium">In English</summary>
        <Sheet answer={answer} words={ENGLISH} lang="en" />
      </details>
    </>
  );
}

function Signature({ fileId, signer }: { fileId: Id<"customerFiles">; signer: string | null }) {
  const { url, failed } = useFileUrl(fileId, "full");
  if (failed) return <p role="alert">The signature couldn’t be loaded. Close and open the form again.</p>;
  if (!url) return <SkeletonRows label="Loading the signature" rows={2} />;
  // eslint-disable-next-line react-app/no-raw-img -- a private file held in memory (blob:), which no image service can read
  return <img src={url} alt={signer ? `Signature of ${signer}` : "Signature"} className="max-h-48 w-full rounded-lg border border-border bg-white object-contain" />;
}

/** One filled-in form, as the server lets this person read it: a record that may have to be shown. */
export default function PastAnswers({ customerId, formKey, answerId, health }: { customerId: Id<"customers">; formKey: string; answerId: Id<"visitFormAnswers">; health: boolean }) {
  const openHealth = useMutation(api.visits.health.open);
  const [ready, setReady] = useState(!health);
  useEffect(() => {
    // Health answers are read on record; refused while records are off, and then they stay out.
    if (health) void openHealth({ customerId }).catch(() => undefined).then(() => setReady(true));
  }, [health, customerId, openHealth]);
  const data = useQuery(api.visits.answers.compare, ready ? { customerId, formKey, limit: 50 } : "skip");
  if (!data) return <SkeletonRows label="Loading the form" rows={4} />;
  const answer = data.answers.find((item) => item.id === answerId);
  if (!answer) return <p className="text-sm text-muted-foreground">This form is too old to open here.</p>;
  const when = answer.at === null ? null : `${staffDate(answer.at)}, ${staffTime(answer.at)}`;
  return (
    <div className="grid min-w-0 gap-3 text-sm">
      {answer.signed
        ? <p className="font-medium">{["Signed", answer.signer && `by ${answer.signer}`, when && `on ${when}`].filter(Boolean).join(" ")}</p>
        : when ? <p className="font-medium">{`Filled in on ${when}`}</p> : null}
      {answer.by ? <p className="text-muted-foreground">{`${answer.signed ? "Taken" : "Filled in"} by ${answer.by}`}</p> : null}
      <Read answer={answer} />
      {answer.signatureFileId ? <Signature fileId={answer.signatureFileId} signer={answer.signer} />
        : answer.signed ? <p className="text-muted-foreground">You can’t open the signature.</p> : null}
    </div>
  );
}
