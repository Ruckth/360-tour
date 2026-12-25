import { morePrivate, PRESET_FORMS, type FormQuestion, type Sensitivity } from './visitActivities';

/** Customer visit page: the rules one filled-in form follows, the same in FormFill and on the server. Pure. */

export type AnswerValue = string | number | boolean;
export const LINE_MAX = 300;
export const TEXT_MAX = 2000;
/** What staff type after a Yes; it becomes the warning's detail. */
export const DETAIL_MAX = 300;

/** A question with a value of its own. Text to read has none, and a signature is a file. */
export const takesAnswer = (question: Pick<FormQuestion, 'type'>) => question.type !== 'info' && question.type !== 'signature';

/** A Yes here opens a warning, so it also needs its reason. */
export const warns = (question: Pick<FormQuestion, 'type' | 'warning'>) => question.type === 'yesNo' && !!question.warning;

/**
 * Never carried over from last time unless the person says today that it is still true. Free text too:
 * someone may write an allergy into a question left "plain".
 */
export const isSafetyQuestion = (question: Pick<FormQuestion, 'type' | 'sensitivity' | 'warning'>) =>
  takesAnswer(question) && (question.type === 'yesNo' || question.type === 'line' || question.type === 'text' || question.sensitivity !== 'plain');

/** Short enough, with no signature, to be asked on the step itself instead of opening the form. */
export const askedOnStep = (questions: readonly Pick<FormQuestion, 'type'>[]) =>
  questions.length > 0 && !questions.some(question => question.type === 'signature') && questions.filter(takesAnswer).length <= 6;

/** The fixed forms whose data is health records: only visits/health writes them. */
export const HEALTH_CARD_FORMS: readonly string[] = ['review', 'vitals', 'bodyscan'];

/** The one key of the warning for answers that may not be kept: it must not say which question it was. */
export const UNKEPT_KEY = '_unkept';
/** All that is kept of a Yes that may not be stored, and all that people without `care` are told of any. */
export const NEEDS_CARE = 'Needs care. Ask before treatment.';

/** "All clear": there are questions, and every one is a warning Yes/No answered No. Anything else needs care. */
export const allClear = (questions: readonly FormQuestion[], answers: Record<string, AnswerValue>) =>
  questions.length > 0 && questions.every(question => warns(question) && answers[question.key] === false);

/**
 * Which of this form's open warnings saving these answers closes, by question key. A No closes its own
 * question's warning. A health answer that is not kept closes one only when the whole health part is all
 * clear, so that no closed warning says which question was No.
 */
export function closedByAnswers(questions: readonly FormQuestion[], answers: Record<string, AnswerValue>, keepsHealth: boolean): string[] {
  const clear = allClear(questions.filter(question => takesAnswer(question) && question.sensitivity === 'health'), answers);
  return [
    ...questions.filter(question => warns(question) && answers[question.key] === false && (keepsHealth || question.sensitivity !== 'health' || clear)).map(question => question.key),
    ...clear ? [UNKEPT_KEY] : [],
  ];
}

export type AnswerProblem = 'missing' | 'number' | 'range' | 'long' | 'choice';

/** "Not decided yet", as the booking's own pressure and scent questions word it: an answer to the form's too. */
export const DISCUSS_ON_ARRIVAL = 'Discuss on arrival';
const mayDiscuss = (question: FormQuestion, value: string) => value === DISCUSS_ON_ARRIVAL
  && question.sensitivity === 'plain' && (question.key === 'pressure' || question.key === 'scent');

/** Why this value can't be saved for this question, or null. Every question that takes an answer needs one. */
export function answerProblem(question: FormQuestion, value: AnswerValue | undefined): AnswerProblem | null {
  if (!takesAnswer(question)) return null;
  if (value === undefined || typeof value === 'string' && !value.trim()) return 'missing';
  if (question.type === 'yesNo') return typeof value === 'boolean' ? null : 'missing';
  if (question.type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) return 'number';
    return value < (question.min ?? -Infinity) || value > (question.max ?? Infinity) ? 'range' : null;
  }
  if (typeof value !== 'string') return 'missing';
  if (question.type === 'choice') return question.choices?.includes(value) || mayDiscuss(question, value) ? null : 'choice';
  return value.length > (question.type === 'line' ? LINE_MAX : TEXT_MAX) ? 'long' : null;
}

/** "36,8" or "36.8" as a number; NaN for anything else. */
export function parseAnswerNumber(text: string): number {
  const clean = text.trim().replace(',', '.');
  return /^\d+(\.\d+)?$/.test(clean) ? Number(clean) : Number.NaN;
}

/** The built-in question with this key, whose privacy Settings can never lower. */
export const builtInQuestion = (formKey: string, questionKey: string) =>
  PRESET_FORMS.find(form => form.key === formKey)?.questions.find(question => question.key === questionKey);

/**
 * Who may read this answer: the most private of the question as it was asked, as it is now, and as it
 * was built in. Making a question more private later also covers old answers; less private never opens them.
 */
export function questionPrivacy(formKey: string, question: FormQuestion, current?: readonly FormQuestion[]): Sensitivity {
  return morePrivate(morePrivate(question.sensitivity, current?.find(item => item.key === question.key)?.sensitivity ?? 'plain'),
    builtInQuestion(formKey, question.key)?.sensitivity ?? 'plain');
}

/**
 * Who of these switches may read an answer of this privacy. `health`: health records are on and the
 * customer agrees. A plain answer is for whoever may open the form, or reads care notes.
 */
export function mayReadAnswer(privacy: Sensitivity, permissions: readonly string[], need: 'forms' | 'healthAdd', health: boolean): boolean {
  if (privacy === 'health') return health && permissions.includes('healthSee');
  if (privacy === 'care') return permissions.includes('care');
  return permissions.includes(need) || permissions.includes('forms') || permissions.includes('care');
}

/** A warning as staff read it before a start: "Needs care: surgery or pregnancy. Pregnant, 5 months". */
export function warningLine({ text, detail }: { text: string; detail: string | null }) {
  const words = [text.replace(/\.$/, ''), detail].filter(Boolean).join('. ');
  // Sentences that already say what to do are shown as they are.
  return /^(Needs care|Ask )/.test(text) ? words : `Needs care: ${words.replace(/^[A-Z](?=[a-z ])/, letter => letter.toLowerCase())}`;
}
