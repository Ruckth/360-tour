import { describe, expect, it } from 'vitest';
import { WORDS_STEP, wordsSaver } from '../../convex/concierge/wordsSaver';
import { MAX_MESSAGE_CHARS } from '../../convex/shared/staffAssistant';

/** Ask AI's words while they are written: how often they are saved (convex/concierge/wordsSaver.ts). */

/** A saver on a hand-moved clock, whose saves finish only when the test says so. */
function setup() {
  let time = 1_000;
  const saves: { text: string; done: (goOn?: boolean) => Promise<void>; fail: () => Promise<void> }[] = [];
  const settled = () => new Promise<void>(resolve => { setTimeout(resolve, 0); });
  const saver = wordsSaver(text => new Promise<boolean>((resolve, reject) => {
    saves.push({ text, done: async (goOn = true) => { resolve(goOn); await settled(); }, fail: async () => { reject(new Error('busy')); await settled(); } });
  }), () => time);
  return { saver, saves, texts: () => saves.map(save => save.text), wait: (ms: number) => { time += ms; } };
}
const chars = (count: number) => 'x'.repeat(count);

describe('saving an answer while it grows', () => {
  it('waits for 20 new characters and 200 ms since the last save', async () => {
    const { saver, saves, texts, wait } = setup();
    saver.add(chars(19));
    expect(saves).toHaveLength(0);
    saver.add('y');
    expect(texts()).toEqual([`${chars(19)}y`]);
    await saves[0].done();

    saver.add(chars(50));
    wait(WORDS_STEP.ms - 1);
    saver.add(chars(1));
    expect(saves).toHaveLength(1);
    wait(1);
    saver.add(chars(1));
    expect(saves[1].text).toHaveLength(72);
    await saves[1].done();

    wait(10_000);
    saver.add(chars(19));
    expect(saves).toHaveLength(2);
  });

  it('saves one at a time, and then everything that came meanwhile', async () => {
    const { saver, saves, wait } = setup();
    saver.add(chars(20));
    wait(1_000);
    saver.add(chars(30));
    saver.add(chars(30));
    expect(saves).toHaveLength(1);
    await saves[0].done();
    expect(saves[1].text).toHaveLength(80);
  });

  it('shows the last few words before a pause, once', async () => {
    const { saver, saves } = setup();
    saver.add(chars(20));
    saver.add(chars(3));
    saver.pause();
    expect(saves).toHaveLength(1);
    await saves[0].done();
    expect(saves[1].text).toHaveLength(23);
    await saves[1].done();
    saver.pause();
    expect(saves).toHaveLength(2);
  });

  it('takes words away at once when the answer broke off, and starts from nothing', async () => {
    const { saver, saves, texts, wait } = setup();
    saver.add(chars(20));
    // While they are still being saved.
    saver.clear();
    saver.add(chars(5));
    await saves[0].done();
    expect(texts()).toEqual([chars(20), chars(5)]);
    await saves[1].done();
    wait(1_000);
    saver.add(chars(20));
    expect(saves[2].text).toHaveLength(25);
    await saves[2].done();
    saver.clear();
    expect(saves[3].text).toBe('');
  });

  it('has nothing to take away while nothing was shown', () => {
    const { saver, saves } = setup();
    saver.add(chars(5));
    saver.clear();
    saver.clear();
    expect(saves).toHaveLength(0);
  });

  it('ends only after its last save, starts no new one for more words, but still takes words away', async () => {
    const { saver, saves, wait } = setup();
    saver.add(chars(20));
    saver.clear();
    wait(1_000);
    let ended = false;
    const end = saver.end().then(() => { ended = true; });
    await saves[0].done();
    expect([ended, saves.length, saves[1].text]).toEqual([false, 2, '']);
    saver.add(chars(40));
    await saves[1].done();
    await end;
    expect(saves).toHaveLength(2);
  });

  it('stops when nobody waits for the words, goes on after a failed save, and stops at the longest reply', async () => {
    const stopped = setup();
    stopped.saver.add(chars(20));
    await stopped.saves[0].done(false);
    stopped.wait(1_000);
    stopped.saver.add(chars(100));
    expect(stopped.saves).toHaveLength(1);

    const failing = setup();
    failing.saver.add(chars(20));
    await failing.saves[0].fail();
    failing.wait(1_000);
    failing.saver.add(chars(20));
    expect(failing.saves[1].text).toHaveLength(40);

    const long = setup();
    long.saver.add(chars(MAX_MESSAGE_CHARS));
    await long.saves[0].done();
    long.wait(1_000);
    long.saver.add(chars(100));
    expect(long.saves).toHaveLength(1);
  });
});
