import { expect, it } from 'vitest';
import { checkerCommand } from '../../scripts/typecheck.mjs';

const pin = 'bun@1.4.5';
const tsc = expect.arrayContaining(['node_modules/@typescript/native/bin/tsc', 'tsconfig.json']);

it("uses Bun's checker locally, only at the pinned version", () => {
  expect(checkerCommand('tsconfig.json', { ci: false, bun: '1.4.5', pin }))
    .toEqual(['bun', 'check', '--no-script', '--no-pretty', '-p', 'tsconfig.json']);
  expect(checkerCommand('tsconfig.json', { ci: false, bun: '1.4.6', pin })).toEqual(tsc);
  expect(checkerCommand('tsconfig.json', { ci: false, bun: null, pin })).toEqual(tsc);
});

it("uses TypeScript's own checker in CI", () => {
  expect(checkerCommand('tsconfig.json', { ci: true, bun: '1.4.5', pin })).toEqual(tsc);
});
