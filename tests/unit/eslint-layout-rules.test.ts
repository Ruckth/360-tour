// layout/*: Tailwind class strings that are known to overflow or hide text. Two rules block; five
// only report (scripts/layout-lint-report.mjs) until L10 makes them accurate enough to block.
import path from 'node:path';
import { ESLint, RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';
import { cn } from '@/lib/utils';
import layout, { bareFrTracks, blockingRules, mergeClasses, parseToken, reportRules, truncatesOnFlex } from '../../scripts/eslint-layout.mjs';

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({
  languageOptions: { parser: tseslint.parser, parserOptions: { ecmaFeatures: { jsx: true } } },
});
const violation = { messageId: 'violation' };
const button = 'import { Button, ButtonLink } from "@/components/ui/button";\n';

describe('rule lists', () => {
  it('splits every rule into exactly one of the blocking and report lists', () => {
    expect(blockingRules.filter((rule) => reportRules.includes(rule))).toEqual([]);
    expect([...blockingRules, ...reportRules].sort()).toEqual(Object.keys(layout.rules).sort());
  });

  it('turns on exactly the blocking rules in eslint.config.mjs', async () => {
    const config = await new ESLint().calculateConfigForFile(path.join(process.cwd(), 'src/components/admin/AdminPropertyEditor.tsx'));
    const layoutRules = Object.keys(config.rules).filter((rule) => rule.startsWith('layout/'));
    expect(layoutRules.sort()).toEqual(blockingRules.map((rule) => `layout/${rule}`).sort());
  });
});

describe('class token parsing', () => {
  it('splits variants outside brackets and keeps the important marker', () => {
    expect(parseToken('max-md:[&>a]:grid-cols-[1fr_auto]')).toEqual({ variants: ['max-md', '[&>a]'], utility: 'grid-cols-[1fr_auto]', important: false });
    expect(parseToken('[grid-template-columns:1fr_2fr]')).toEqual({ variants: [], utility: '[grid-template-columns:1fr_2fr]', important: false });
    expect(parseToken('sm:block!')).toEqual({ variants: ['sm'], utility: 'block', important: true });
  });

  it('finds bare fr tracks at the top level and inside repeat()', () => {
    expect(bareFrTracks('22rem_1fr')).toEqual(['1fr']);
    expect(bareFrTracks('1fr_1fr_1fr_1.7fr')).toEqual(['1fr', '1fr', '1fr', '1.7fr']);
    expect(bareFrTracks('repeat(2,1fr)_auto')).toEqual(['1fr']);
    expect(bareFrTracks('22rem_minmax(0,1fr)')).toEqual([]);
    expect(bareFrTracks('repeat(auto-fill,minmax(10rem,1fr))')).toEqual([]);
    expect(bareFrTracks('[full-start]_minmax(0,1fr)_[full-end]')).toEqual([]);
  });

  it('settles display and truncation per width and pointer only when the winner is certain', () => {
    expect(truncatesOnFlex(['flex', 'truncate'])).toBe(true);
    expect(truncatesOnFlex(['hidden', 'sm:flex', 'truncate'])).toBe(true);
    expect(truncatesOnFlex(['flex', 'max-sm:block', 'truncate'])).toBe(true); // flex from sm up
    expect(truncatesOnFlex(['block', 'max-sm:flex', 'sm:truncate'])).toBe(false); // never at the same width
    expect(truncatesOnFlex(['inline-flex', 'block', 'truncate'])).toBe(false); // same rank: no certain winner
    expect(truncatesOnFlex(['flex', 'truncate', 'whitespace-normal'])).toBe(false);
    expect(truncatesOnFlex(['grid', 'overflow-hidden', 'text-ellipsis', 'whitespace-nowrap'])).toBe(true);
    expect(truncatesOnFlex(['flex', 'overflow-hidden', 'text-ellipsis'])).toBe(false); // wraps, so no ellipsis is expected
  });

  it('merges like the repository cn()', () => {
    for (const list of [['block', 'flex', 'truncate'], ['pe-10', 'px-5', 'sm:px-6'], ['grid-cols-[1fr_auto]', 'grid-cols-2'], ['block!', 'sm:flex']]) {
      expect(mergeClasses(list).join(' ')).toBe(cn(...list));
    }
  });
});

tester.run('no-truncate-on-flex', layout.rules['no-truncate-on-flex'], {
  valid: [
    '<span className="flex min-w-0 items-center gap-2"><span className="min-w-0 truncate">{name}</span></span>',
    '<p className="truncate text-sm">{name}</p>',
    // Child selectors and states don't style this element's own display.
    '<div className="flex [&>span]:truncate">{name}</div>',
    '<div className="block group-hover:flex truncate">{name}</div>',
    // Exclusive widths and exclusive branches.
    '<div className="max-sm:flex sm:block sm:truncate">{name}</div>',
    '<div className={open ? "flex items-center" : "truncate"}>{name}</div>',
    // Two conditionals are never combined, and constant-false parts add nothing.
    '<div className={cn({ flex: open, truncate: !open })}>{name}</div>',
    '<div className={clsx(open && "flex", !open && "truncate")}>{name}</div>',
    '<div className={cn("flex", false && "truncate")}>{name}</div>',
    // tailwind-merge drops the earlier display, as at runtime.
    '<div className={cn("flex truncate", "block")}>{name}</div>',
    '<div className={cn("flex", "truncate", "whitespace-normal")}>{name}</div>',
    // `!` wins; a pointer variant against a min-width variant has no certain winner.
    '<p className="block! sm:flex sm:truncate">{name}</p>',
    '<p className="block! pointer-coarse:flex pointer-coarse:truncate">{name}</p>',
    '<p className="pointer-coarse:flex md:block md:truncate">{name}</p>',
    // A part that isn't fully known skips the whole value: props, unknown names, glued interpolations,
    // arrays outside a class helper, a renamed import and cva factory calls.
    '<div className={cn(rowClass, "flex truncate")}>{name}</div>',
    '<div className={`${display} flex truncate`}>{name}</div>',
    'const tone = "text-sm"; const C = () => <div className={`flex${tone} truncate`}>{name}</div>;',
    'const parts = ["flex", "truncate"]; const C = () => <div className={parts}>{name}</div>;',
    'import { join as cn } from "@/lib/utils"; const C = () => <div className={cn("flex truncate")}>{name}</div>;',
    'const styles = cva("", { variants: { size: { sm: "flex", lg: "block" } } }); const X = () => <div className={cn(styles({ size: "lg" }), "truncate")} />;',
    // Exactly the two arms of a ternary, after merging: truncate block, truncate hidden.
    '<div className={cn("flex truncate", open ? "block" : "hidden")}>{name}</div>',
    // A second conditional skips the value; a local constant folds like a literal.
    '<div className={cn("flex", open && "truncate", open && "block")}>{name}</div>',
    'const enabled = false; const C = () => <div className={cn("flex", enabled && "truncate")}>{name}</div>;',
    // Interpolations stay in source order before merging: block truncate.
    'const display = "flex"; const C = () => <div className={cn(`${display} block truncate`)}>{name}</div>;',
    // A private intermediate is checked only where it is used.
    'const row = cn("flex truncate"); const C = () => <div className={cn(row, "block")}>{name}</div>;',
    // An inline style, a spread that may carry one, or an arbitrary display property may override flex.
    '<div className="flex truncate" style={{ display: "block" }}>{name}</div>',
    '<div className="flex truncate" style={styles}>{name}</div>',
    '<div {...props} className="flex truncate">{name}</div>',
    '<div className="flex truncate" {...props}>{name}</div>',
    '<div className="flex truncate [display:block]!">{name}</div>',
    // cva: the compound is skipped because the size group also sets display (only sm truncates, and block! wins there).
    'const chip = cva("flex", { variants: { size: { sm: "block!", lg: "flex" } }, compoundVariants: [{ size: "sm", className: "truncate" }] });',
    'const chip = cva("flex", { variants: { size: { sm: "truncate" }, tone: { plain: "block" } } });',
    'const chip = cva("inline-flex items-center", { variants: { size: { sm: "h-8", lg: "h-10" } } });',
    'const chip = cva("flex", { variants: { size: { sm: "h-8" } } } as const);',
    'const chip = cva("flex", { variants: { size: { sm: "h-8" } } } satisfies Config);',
    // Only the imported UI primitives are inline-flex; a block override wins through cn().
    `${button}<Button className="block max-w-40 truncate">{label}</Button>`,
    'const Button = (props) => <span {...props} />; const A = () => <Button className="truncate">{label}</Button>;',
    '<Other.Button className="truncate">{label}</Other.Button>',
    `${button}function Row({ Button }) { return <Button className="truncate">{label}</Button>; }`,
  ],
  invalid: [
    { code: '<p className="flex items-center gap-1 truncate">{name}</p>', errors: [violation] },
    { code: '<p className="inline-grid overflow-hidden text-ellipsis whitespace-nowrap">{name}</p>', errors: [violation] },
    { code: '<p className="hidden sm:flex truncate">{name}</p>', errors: [violation] },
    { code: '<p className="pointer-coarse:flex truncate">{name}</p>', errors: [violation] },
    // A variant certainly beats the unqualified class it overrides.
    { code: '<p className="hidden max-md:flex max-md:truncate">{name}</p>', errors: [violation] },
    { code: '<p className="hidden pointer-coarse:flex pointer-coarse:truncate">{name}</p>', errors: [violation] },
    // cn() arguments, one conditional part, template literals and object keys.
    { code: '<span className={cn("flex items-center", selected && "truncate")}>{name}</span>', errors: [violation] },
    { code: '<span className={clsx("inline-flex", { truncate: compact })}>{name}</span>', errors: [violation] },
    { code: 'const tone = "text-sm"; const C = () => <span className={`flex ${tone} max-w-40 truncate`}>{name}</span>;', errors: [violation] },
    { code: 'const display = "block"; const C = () => <div className={cn(`${display} flex truncate`)}>{name}</div>;', errors: [violation] },
    { code: '<div className={cn("flex", open ? "truncate" : "block")}>{name}</div>', errors: [violation] },
    { code: 'const enabled = true; const C = () => <div className={cn("flex", enabled && "truncate")}>{name}</div>;', errors: [violation] },
    { code: '<div className="flex truncate" style={{ color: "red" }}>{name}</div>', errors: [violation] },
    { code: '<div className={cn("block", "flex truncate")}>{name}</div>', errors: [violation] },
    // Same-file constants, reported at each element that uses them.
    { code: 'const chip = "inline-flex max-w-48 truncate rounded-full"; const C = () => <span className={chip}>{code}</span>;', errors: [violation] },
    { code: 'const styles = { chip: "flex truncate" } as const; const C = () => <span className={styles.chip}>{code}</span>;', errors: [violation] },
    { code: 'const row = cn("flex"); const C = () => <div className={cn(row, "truncate")}>{name}</div>;', errors: [violation] },
    { code: 'const row = cn("flex gap-2", "truncate"); const A = () => <div className={row} />; const B = () => <p className={row} />;', errors: [violation, violation] },
    { code: 'const row = cn("flex truncate"); const A = () => <div className={cn(row, "block")} />; const B = () => <p className={row} />;', errors: [violation] },
    { code: `${button}const label = cn("truncate"); const C = () => <Button className={label}>{name}</Button>;`, errors: [violation] },
    // cva: one variant value or one compound class at a time, with TypeScript assertions.
    { code: 'const chip = cva("inline-flex items-center", { variants: { size: { sm: "h-8 truncate", lg: "h-10" } } });', errors: [violation] },
    { code: 'const chip = cva("flex", { variants: { size: { sm: "truncate" } } } as const);', errors: [violation] },
    { code: 'const chip = cva("flex", { variants: { size: { sm: "truncate" } } } satisfies Config);', errors: [violation] },
    { code: 'const chip = cva("flex", { variants: { size: { sm: "h-8" } }, compoundVariants: [{ size: "sm", className: "truncate" }] });', errors: [violation] },
    {
      code: `const chip = cva("flex items-center", { variants: {
        size: { sm: "h-8", md: "h-9 truncate", lg: "h-10" },
        tone: { gray: "bg-muted", blue: "bg-blue-100", green: "bg-green-100", red: "bg-red-100" },
        state: { idle: "", busy: "opacity-60", done: "line-through" },
      } });`,
      errors: [violation],
    },
    // Button, ButtonLink and Badge imported from the UI primitives, under any local name.
    { code: `${button}<Button variant="ghost" className="max-w-40 truncate">{label}</Button>`, errors: [violation] },
    { code: `${button}<ButtonLink href="/rooms" className="truncate">{label}</ButtonLink>`, errors: [violation] },
    { code: 'import { Button as UiButton } from "@/components/ui/button"; <UiButton className="truncate">{label}</UiButton>', errors: [violation] },
    { code: 'import { Badge } from "@/components/ui/badge"; <Badge className="truncate">{label}</Badge>', errors: [violation] },
    {
      code: 'import { Button } from "./button"; <Button className="truncate">{label}</Button>',
      filename: path.join(process.cwd(), 'src/components/ui/more-menu.tsx'),
      errors: [violation],
    },
    { code: '<Item triggerClassName="flex truncate" />', errors: [violation] },
  ],
});

tester.run('no-bare-fr-track', layout.rules['no-bare-fr-track'], {
  valid: [
    '<div className="grid grid-cols-[minmax(0,1fr)_auto]" />',
    '<div className="grid lg:grid-cols-[22rem_minmax(0,1fr)]" />',
    '<div className="grid grid-cols-2 sm:grid-cols-[repeat(auto-fill,minmax(10rem,1fr))]" />',
    // A partial token next to an interpolation is not a whole class.
    '<div className={`grid grid-cols-[${first}_1fr]`} />',
    // Strings that can't style a grid: prose, types, a disabled key, a class cn() replaces.
    'export const label = "Avoid grid-cols-[1fr_auto] on mobile";',
    'type Template = "grid-cols-[1fr_auto]";',
    'const c = cn({ "grid-cols-[1fr_auto]": false });',
    '<div className={cn("grid-cols-[1fr_auto]", "grid-cols-2")} />',
    // Exactly the two arms of a ternary, after merging; interpolations in source order; consumers only.
    '<div className={cn("grid-cols-[1fr_auto]", open ? "grid-cols-1" : "grid-cols-2")} />',
    'const cols = "grid-cols-[1fr_auto]"; const A = () => <div className={cn(`${cols} grid-cols-2`)} />;',
    'const grid = cn("grid-cols-[1fr_auto]"); const A = () => <div className={cn(grid, "grid-cols-2")} />;',
    // Two unmerged column classes of the same rank: no certain winner.
    '<div className="grid grid-cols-[1fr_auto] grid-cols-2" />',
    '<div className="grid grid-cols-[1fr_auto]" style={{ gridTemplateColumns: "1fr" }} />',
    'const table = cva("grid", { variants: { size: { sm: "grid-cols-[1fr_6rem]" }, density: { tight: "grid-cols-1" } } });',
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
    { code: 'const gap = "gap-3"; const A = () => <div className={`grid ${gap} grid-cols-[2fr_1fr]`} />;', errors: [violation] },
    { code: 'const cols = "grid-cols-[1fr_auto]"; const A = () => <div className={cn(`grid-cols-2 ${cols}`)} />;', errors: [violation] },
    { code: '<div className={cn("grid-cols-[1fr_auto]", open ? "grid-cols-1" : "gap-2")} />', errors: [violation] },
    { code: '<div className="grid grid-cols-[1fr_auto] md:grid-cols-3" />', errors: [violation] },
    { code: 'const grid = cn("grid-cols-[1fr_auto]"); const A = () => <div className={cn(grid, "grid-cols-2")} />; const B = () => <div className={grid} />;', errors: [violation] },
    { code: '<div className={clsx({ "grid-cols-[1fr_auto]": compact })} />', errors: [violation] },
    { code: 'const table = cva("grid", { variants: { size: { sm: "grid-cols-[1fr_6rem]" } } });', errors: [violation] },
    { code: 'const COLS = "grid-cols-[1fr_auto]"; const A = () => <div className={cn("grid", COLS)} />;', errors: [violation] },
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
  valid: ['<div className="contents" />', '<div className="flex gap-2" />', 'const note = "max-md:contents";'],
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
