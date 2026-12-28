/** Space above the question when it is at the top of the transcript. */
const QUESTION_GAP = 12;

/**
 * Where a transcript that follows the conversation stands: at its end, or at the guest's newest question when the answer
 * and what comes with it (a booking card) are taller than the view, so an answer always reads from its start.
 */
export function followTop({ end, question }: { end: number; question: number | null }) {
  return Math.max(0, question === null ? end : Math.min(end, question - QUESTION_GAP));
}

/**
 * Moves a transcript there. Guest messages carry `data-chat-role="user"`. A guest who has read on to `readTo` isn't taken
 * back up to their question: a short thing that comes below comes into view, a tall one waits for them to scroll.
 */
export function followTranscript(transcript: HTMLElement, readTo = 0) {
  const newest = [...transcript.querySelectorAll('[data-chat-role="user"]')].at(-1);
  const end = transcript.scrollHeight - transcript.clientHeight;
  const top = followTop({
    end,
    question: newest ? transcript.scrollTop + newest.getBoundingClientRect().top - transcript.getBoundingClientRect().top : null,
  });
  transcript.scrollTop = top >= readTo ? top : end - readTo < transcript.clientHeight / 2 ? end : readTo;
}
