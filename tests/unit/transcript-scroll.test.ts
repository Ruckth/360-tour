import { describe, expect, it } from 'vitest';
import { followTop } from '../../src/lib/chat/transcript-scroll';

describe('where a followed transcript stands', () => {
	it('stands at its end while the newest exchange fits', () => expect(followTop({ end: 300, question: 500 })).toBe(300));
	it('stands at the question when the answer is taller than the view', () => expect(followTop({ end: 900, question: 400 })).toBe(388));
	it('stands at its end without a question', () => expect(followTop({ end: 120, question: null })).toBe(120));
	it('never stands above the start', () => expect(followTop({ end: 40, question: 5 })).toBe(0));
});
