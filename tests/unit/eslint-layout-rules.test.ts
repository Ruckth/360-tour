// layout/*: Tailwind class strings that are known to overflow or hide text. Two rules block; five
// only report (scripts/layout-lint-report.mjs) until L10 makes them accurate enough to block.
import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';
import layout, { bareFrTracks, parseToken, truncatesOnFlex } from '../../scripts/eslint-layout.mjs';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({
  languageOptions: { parser: tseslint.parser, parserOptions: { ecmaFeatures: { jsx: true } } },
});
const violation = { messageId: 'violation' };

describe('class token parsing', () => {
  it('splits variants outside brackets', () => {
    expect(parseToken('max-md:[&>a]:grid-cols-[1fr_auto]')).toEqual({ variants: ['max-md', '[&>a]'], utility: 'grid-cols-[1fr_auto]' });
    expect(parseToken('[grid-template-columns:1fr_2fr]')).toEqual({ variants: [], utility: '[grid-template-columns:1fr_2fr]' });
    expect(parseToken('sm:truncate!')).toEqual({ variants: ['sm'], utility: 'truncate' });
  });

  it('finds bare fr tracks at the top level and inside repeat()', () => {
    expect(bareFrTracks('22rem_1fr')).toEqual(['1fr']);
    expect(bareFrTracks('1fr_1fr_1fr_1.7fr')).toEqual(['1fr', '1fr', '1fr', '1.7fr']);
    expect(bareFrTracks('repeat(2,1fr)_auto')).toEqual(['1fr']);
    expect(bareFrTracks('22rem_minmax(0,1fr)')).toEqual([]);
    expect(bareFrTracks('repeat(auto-fill,minmax(10rem,1fr))')).toEqual([]);
    expect(bareFrTracks('[full-start]_minmax(0,1fr)_[full-end]')).toEqual([]);
  });

  it('settles truncation and display per width and pointer', () => {
    expect(truncatesOnFlex(['flex', 'truncate'])).toBe(true);
    expect(truncatesOnFlex(['hidden', 'sm:flex', 'truncate'])).toBe(true);
    expect(truncatesOnFlex(['flex', 'max-sm:block', 'truncate'])).toBe(true); // flex from sm up
    expect(truncatesOnFlex(['block', 'max-sm:flex', 'sm:truncate'])).toBe(false); // never at the same width
    expect(truncatesOnFlex(['inline-flex', 'block', 'truncate'])).toBe(false); // which display wins is unknown
    expect(truncatesOnFlex(['flex', 'truncate', 'whitespace-normal'])).toBe(false);
    expect(truncatesOnFlex(['grid', 'overflow-hidden', 'text-ellipsis', 'whitespace-nowrap'])).toBe(true);
    expect(truncatesOnFlex(['flex', 'overflow-hidden', 'text-ellipsis'])).toBe(false); // wraps, so no ellipsis is expected
  });
});

tester.run('no-truncate-on-flex', layout.rules['no-truncate-on-flex'], {
  valid: [
    '<span className="flex min-w-0 items-center gap-2"><span className="min-w-0 truncate">{name}</span></span>',
    '<p className="truncate text-sm">{name}</p>',
    // Child selectors and states don't style this element's own display.
    '<div className="flex [&>span]:truncate">{name}</div>',
    '<div className="block group-hover:flex truncate">{name}</div>',
    // Exclusive widths, exclusive branches, and a primitive's flex base replaced by block.
    '<div className="max-sm:flex sm:block sm:truncate">{name}</div>',
    '<div className={open ? "flex items-center" : "truncate"}>{name}</div>',
    '<Button className="block max-w-40 truncate">{label}</Button>',
    '<div className={cn("flex", "truncate", "whitespace-normal")}>{name}</div>',
    // An unreadable part adds nothing.
    '<div className={cn(rowClass, "truncate")}>{name}</div>',
    '<div className={`${display} truncate`}>{name}</div>',
    'const chip = cva("inline-flex items-center", { variants: { size: { sm: "h-8", lg: "h-10" } } });',
  ],
  invalid: [
    { code: '<p className="flex items-center gap-1 truncate">{name}</p>', errors: [violation] },
    { code: '<p className="inline-grid overflow-hidden text-ellipsis whitespace-nowrap">{name}</p>', errors: [violation] },
    { code: '<p className="hidden sm:flex truncate">{name}</p>', errors: [violation] },
    { code: '<p className="pointer-coarse:flex truncate">{name}</p>', errors: [violation] },
    // cn() arguments, conditional parts, template literals and object keys.
    { code: '<span className={cn("flex items-center", selected && "truncate")}>{name}</span>', errors: [violation] },
    { code: '<span className={clsx("inline-flex", { truncate: compact })}>{name}</span>', errors: [violation] },
    { code: '<span className={`flex ${tone} max-w-40 truncate`}>{name}</span>', errors: [violation] },
    { code: 'const chip = "inline-flex max-w-48 truncate rounded-full"; const C = () => <span className={chip}>{code}</span>;', errors: [violation] },
    { code: 'const styles = { chip: "flex truncate" }; const C = () => <span className={styles.chip}>{code}</span>;', errors: [violation] },
    { code: 'const row = cn("flex gap-2", "truncate");', errors: [violation] },
    { code: 'const chip = cva("inline-flex items-center", { variants: { size: { sm: "h-8 truncate", lg: "h-10" } } });', errors: [violation] },
    // Button, ButtonLink and Badge are inline-flex.
    { code: '<Button variant="ghost" className="max-w-40 truncate">{label}</Button>', errors: [violation] },
    { code: '<ButtonLink href="/rooms" className="truncate">{label}</ButtonLink>', errors: [violation] },
    { code: '<Item triggerClassName="flex truncate" />', errors: [violation] },
  ],
});

tester.run('no-bare-fr-track', layout.rules['no-bare-fr-track'], {
  valid: [
    '<div className="grid grid-cols-[minmax(0,1fr)_auto]" />',
    '<div className="grid lg:grid-cols-[22rem_minmax(0,1fr)]" />',
    '<div className="grid grid-cols-2 sm:grid-cols-[repeat(auto-fill,minmax(10rem,1fr))]" />',
    '<div className="grid grid-cols-[auto_minmax(0,1fr)_auto]" />',
    // A partial token next to an interpolation is not a whole class.
    '<div className={`grid grid-cols-[${first}_1fr]`} />',
    'type Template = "grid-cols-[1fr_auto]";',
  ],
  invalid: [
    {
      code: '<div className="grid grid-cols-[1fr_auto]" />',
      errors: [{ messageId: 'violation', data: { token: 'grid-cols-[1fr_auto]', tracks: 'a bare `1fr` track', fixed: 'grid-cols-[minmax(0,1fr)_auto]' } }],
    },
    {
      code: '<div className="grid lg:grid-cols-[22rem_1fr]" />',
      errors: [{ messageId: 'violation', data: { token: 'lg:grid-cols-[22rem_1fr]', tracks: 'a bare `1fr` track', fixed: 'lg:grid-cols-[22rem_minmax(0,1fr)]' } }],
    },
    {
      code: '<div className="grid max-md:grid-cols-[1fr_1fr_1.7fr]" />',
      errors: [{ messageId: 'violation', data: { token: 'max-md:grid-cols-[1fr_1fr_1.7fr]', tracks: 'bare `1fr`, `1.7fr` tracks', fixed: 'max-md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.7fr)]' } }],
    },
    {
      code: '<div className="grid pointer-coarse:grid-cols-[repeat(2,1fr)]" />',
      errors: [{ messageId: 'violation', data: { token: 'pointer-coarse:grid-cols-[repeat(2,1fr)]', tracks: 'a bare `1fr` track', fixed: 'pointer-coarse:grid-cols-[repeat(2,minmax(0,1fr))]' } }],
    },
    { code: '<div className={cn("grid gap-3", wide && "sm:grid-cols-[minmax(0,1fr)_1fr]")} />', errors: [violation] },
    { code: '<div className={`grid ${gap} grid-cols-[2fr_1fr]`} />', errors: [violation] },
    { code: '<div className={clsx({ "grid-cols-[1fr_auto]": compact })} />', errors: [violation] },
    { code: 'const table = cva("grid", { variants: { size: { sm: "grid-cols-[1fr_6rem]" } } });', errors: [violation] },
    { code: '<div className="[grid-template-columns:1fr_auto]" />', errors: [violation] },
  ],
});

tester.run('no-fixed-height-around-touch', layout.rules['no-fixed-height-around-touch'], {
  valid: [
    '<div className="flex min-h-9 gap-1"><Button size="sm">A</Button></div>',
    '<div className="flex h-9 pointer-coarse:h-auto"><Button size="sm">A</Button></div>',
    '<div className="flex h-9"><input className="flex-1" /></div>',
    '<div className="flex h-9"><Button variant="link">A</Button></div>',
  ],
  invalid: [
    { code: '<div className="flex h-9 p-0.5">{views.map((view) => <Button key={view}>{view}</Button>)}</div>', errors: [violation] },
    { code: '<div className="flex h-9 overflow-hidden"><Select><SelectTrigger className="h-9" /></Select><Input className="h-9" /></div>', errors: [violation] },
    { code: '<div className="flex h-10"><button className="pointer-coarse:min-h-11">A</button></div>', errors: [violation] },
  ],
});

tester.run('no-responsive-contents', layout.rules['no-responsive-contents'], {
  valid: ['<div className="contents" />', '<div className="flex gap-2" />'],
  invalid: [
    { code: '<div className="flex max-md:contents" />', errors: [violation] },
    { code: '<div className={cn("grid", stacked && "lg:contents")} />', errors: [violation] },
  ],
});

tester.run('no-break-all', layout.rules['no-break-all'], {
  valid: ['<p className="[overflow-wrap:anywhere]">{email}</p>', '<p className="break-words">{name}</p>'],
  invalid: [
    { code: '<p className="break-all">{name}</p>', errors: [violation] },
    { code: '<p className={cn("text-sm", "sm:break-all")}>{name}</p>', errors: [violation] },
  ],
});

tester.run('no-header-offset', layout.rules['no-header-offset'], {
  valid: [
    'const Page = () => <main className="mx-auto max-w-6xl px-4"><div><section className="pt-20" /></div></main>;',
    'const Page = () => <main><h1 className="text-lg" /><section className="pt-20" /></main>;',
    'const Page = () => <main className="pt-4" />;',
  ],
  invalid: [
    { code: 'const Page = () => <main className="mx-auto px-4 pt-20 md:pt-24" />;', errors: [violation] },
    { code: 'function Page() { return <div className="pb-32"><div className="mx-auto pt-24">x</div></div>; }', errors: [violation] },
  ],
});

tester.run('wrap-control-rows', layout.rules['wrap-control-rows'], {
  valid: [
    '<div className="flex flex-wrap gap-2"><Button /><Button /><Button /></div>',
    '<div className="flex flex-col gap-2"><Button /><Button /><Button /></div>',
    '<div className="flex gap-2"><Button /><Button /></div>',
    '<div className="grid grid-cols-3 gap-2"><Button /><Button /><Button /></div>',
  ],
  invalid: [
    { code: '<div className="flex items-center gap-2"><ButtonLink href="/a" /><ThemeToggle /><Link href="/b" /><Button /></div>', errors: [violation] },
    { code: '<div className="flex justify-between gap-2"><button /><RowMenu />{canCopy && <CopyButton />}</div>', errors: [violation] },
  ],
});
