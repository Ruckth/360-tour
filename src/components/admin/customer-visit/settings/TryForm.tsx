import { answerProblem, parseAnswerNumber, takesAnswer, warns } from "convex/shared/visitAnswers";
import type { FormQuestion as Question } from "convex/shared/visitActivities";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useFormCopy } from "../forms/form-copy";
import FormQuestion, { type QuestionState } from "../forms/FormQuestion";
import SignaturePad, { type SignatureHandle } from "../forms/SignaturePad";

/** The form as it would be asked. Nothing is saved. */
export default function TryForm({ name, questions, onClose }: { name: string; questions: readonly Question[]; onClose: () => void }) {
  const copy = useFormCopy("en");
  const [boxes, setBoxes] = useState<Record<string, QuestionState>>({});
  const [checked, setChecked] = useState(false);
  const [ink, setInk] = useState(false);
  const pad = useRef<SignatureHandle>(null);
  const box = (key: string) => boxes[key] ?? { value: "", detail: "" };
  const problem = (question: Question) => {
    const { value } = box(question.key);
    const read = !value.trim() ? undefined : question.type === "yesNo" ? value === "yes" : question.type === "number" ? parseAnswerNumber(value) : value;
    return answerProblem(question, read);
  };
  const detail = (question: Question) => warns(question) && box(question.key).value === "yes" && !box(question.key).detail.trim();
  const missing = questions.filter(question => question.type === "signature" ? !ink : takesAnswer(question) && (problem(question) || detail(question))).length;
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>{name}</DialogTitle><DialogDescription>A try only. Nothing is saved.</DialogDescription></DialogHeader>
        <div className="grid min-w-0 gap-4">
          {questions.map(question => question.type === "signature" ? (
            <SignaturePad key={question.key} ref={pad} label={copy.ui.signatureArea} hint={copy.ui.signHere} clearLabel={copy.ui.clear} invalid={checked && !ink} onInk={setInk} />
          ) : (
            <FormQuestion key={question.key} question={question} copy={copy} state={box(question.key)}
              problem={checked ? problem(question) : null} detailMissing={checked && detail(question)}
              onChange={next => setBoxes(current => ({ ...current, [question.key]: { ...box(question.key), ...next } }))} />
          ))}
          <p role="status" className="text-sm text-muted-foreground">{checked ? missing ? copy.ui.fillMissing : "Ready to save." : ""}</p>
          <Button type="button" className="justify-self-end" onClick={() => setChecked(true)}>Check</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
