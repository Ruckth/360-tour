/** Space above the question when it is at the top of the transcript. */
const QUESTION_GAP = 12;

/**
 * Where a transcript that follows the conversation stands: at its end, or at the guest's newest question when the answer
 * and what comes with it (a booking card) are taller than the view, so an answer always reads from its start.
 */
export function followTop({ end, question }: { end: number; question: number | null }) {
  return Math.max(0, question === null ? end : Math.min(end, question - QUESTION_GAP));
}

/** Where the guest's newest question starts. Guest messages carry `data-chat-role="user"`. */
function questionTop(transcript: HTMLElement) {
  const newest = [...transcript.querySelectorAll('[data-chat-role="user"]')].at(-1);
  return newest ? transcript.scrollTop + newest.getBoundingClientRect().top - transcript.getBoundingClientRect().top : null;
}

/** How far past the start of their newest question a guest is; what changes its height above that doesn't count. */
export const readPast = (transcript: HTMLElement) => Math.max(0, transcript.scrollTop - (questionTop(transcript) ?? 0));

/**
 * Moves a transcript there. A guest who has read on, `past` the start of their question, isn't taken back up to it: a
 * short thing that comes below comes into view, a tall one waits for them to scroll.
 */
export function followTranscript(transcript: HTMLElement, past = 0) {
  const question = questionTop(transcript);
  const end = transcript.scrollHeight - transcript.clientHeight;
  const top = followTop({ end, question });
  const readTo = past && (question ?? 0) + past;
  transcript.scrollTop = top >= readTo ? top : end - readTo < transcript.clientHeight / 2 ? end : readTo;
}
