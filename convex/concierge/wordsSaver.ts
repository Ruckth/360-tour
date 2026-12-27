import { MAX_MESSAGE_CHARS } from '../shared/staffAssistant';

/** The owner sees new words about five times a second at most, and never a save for a few letters. */
export const WORDS_STEP = { ms: 200, chars: 20 } as const;

/**
 * Saves an answer while it grows (./liveWords), one save at a time, each with all words so far. `save` says whether to go
 * on: a newer message or a switched-off chat stops it. A save that fails is skipped, for the next one holds its words too.
 */
export function wordsSaver(save: (text: string) => Promise<boolean>, now: () => number = Date.now) {
  let text = '';
  let savedChars = 0;
  let savedAt = -Infinity;
  /** Save now, however little changed. */
  let due = false;
  let growing = true;
  let wanted = true;
  let saving: Promise<void> | undefined;

  const step = () => {
    const grown = growing && savedChars < MAX_MESSAGE_CHARS && text.length - savedChars >= WORDS_STEP.chars && now() - savedAt >= WORDS_STEP.ms;
    if (saving || !wanted || !(due || grown)) return;
    due = false;
    savedChars = text.length;
    savedAt = now();
    saving = save(text).then(goOn => { wanted = goOn; }, () => {}).then(() => { saving = undefined; step(); });
  };

  return {
    add(more: string) { text += more; step(); },
    /** No more words for now: shows the last few too, so no sentence stands there half. */
    pause() { due ||= text.length > savedChars; step(); },
    /** The answer broke off and starts again: takes its words away. */
    clear() { due ||= savedChars > 0; text = ''; savedChars = 0; step(); },
    /** No more words; resolves once nothing is being saved, so no save can come after the turn's reply. */
    async end() {
      growing = false;
      while (saving) await saving;
    },
  };
}
