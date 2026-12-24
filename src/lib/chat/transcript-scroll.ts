/** Space above the question when it is at the top of the transcript. */
const QUESTION_GAP = 12;

/**
 * Where a transcript that follows the conversation stands: at its end, or at the guest's newest question when the answer
 * and what comes with it (a booking card) are taller than the view, so an answer always reads from its start.
 */
export function followTop({ end, question }: { end: number; question: number | null }) {
  return Math.max(0, question === null ? end : Math.min(end, question - QUESTION_GAP));
}

/** Moves a transcript there. Guest messages carry `data-chat-role="user"`. */
export function followTranscript(transcript: HTMLElement) {
  const newest = [...transcript.querySelectorAll('[data-chat-role="user"]')].at(-1);
  transcript.scrollTop = followTop({
    end: transcript.scrollHeight - transcript.clientHeight,
    question: newest ? transcript.scrollTop + newest.getBoundingClientRect().top - transcript.getBoundingClientRect().top : null,
  });
}
