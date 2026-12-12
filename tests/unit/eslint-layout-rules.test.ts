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
    // Exclusive widths.
    '<div className="max-sm:flex sm:block sm:truncate">{name}</div>',
    // tailwind-merge drops the earlier display, as at runtime.
    '<div className={cn("flex truncate", "block")}>{name}</div>',
    '<div className={cn("flex", "truncate", "whitespace-normal")}>{name}</div>',
    // `!` wins; a pointer variant against a min-width variant has no certain winner (r1 #8).
    '<p className="block! sm:flex sm:truncate">{name}</p>',
    '<p className="block! pointer-coarse:flex pointer-coarse:truncate">{name}</p>',
    '<p className="pointer-coarse:flex md:block md:truncate">{name}</p>',
    // One conditional: exactly the two arms of a ternary, after merging (r2 #3): truncate block, truncate hidden.
    '<div className={cn("flex truncate", open ? "block" : "hidden")}>{name}</div>',
    // A literal condition folds (r1 #5); a condition on a plain const is skipped (r2 #3).
    '<div className={cn("flex", false && "truncate")}>{name}</div>',
    'const enabled = false; const C = () => <div className={cn("flex", enabled && "truncate")}>{name}</div>;',
    // Skipped: two conditionals (r1 #5, r2 #3).
    '<div className={clsx(open && "flex", !open && "truncate")}>{name}</div>',
    '<div className={cn("flex", open && "truncate", open && "block")}>{name}</div>',
    // Skipped: a bare ternary, object and array arguments (r1 #5, r3 #1), names and members (r3 #2).
    '<div className={open ? "flex items-center" : "truncate"}>{name}</div>',
    '<div className={cn({ flex: open, truncate: !open })}>{name}</div>',
    'const parts = ["flex truncate"]; parts.push("block"); const X = () => <div className={cn(parts)} />;',
    'const flags = { truncate: true }; flags.truncate = false; const X = () => <div className={cn("flex", flags)} />;',
    'const key = "bad"; const variant = "ok"; const styles = { [key]: "flex truncate", ok: "block" } as const; const X = () => <div className={styles[variant]} />;',
    'const styles = { row: "flex truncate", ...override } as const; const X = () => <div className={styles.row} />;',
    'const chip = "inline-flex max-w-48 truncate"; const C = () => <span className={chip}>{code}</span>;',
    'const row = cn("flex"); const C = () => <div className={cn(row, "truncate")}>{name}</div>;',
    'const row = cn("flex truncate"); const C = () => <div className={cn(row, "block")}>{name}</div>;',
    'const row = cn("flex truncate"); const A = () => <div className={cn(row, "block")} />; const B = () => <p className={row} />;',
    '<div className={cn(rowClass, "flex truncate")}>{name}</div>',
    // Skipped: any interpolation (r2 #4), a renamed helper import, other calls.
    'const display = "flex"; const C = () => <div className={cn(`${display} block truncate`)}>{name}</div>;',
    'const display = "block"; const C = () => <div className={cn(`${display} flex truncate`)}>{name}</div>;',
    'const tone = "text-sm"; const C = () => <span className={`flex ${tone} max-w-40 truncate`}>{name}</span>;',
    'import { join as cn } from "@/lib/utils"; const C = () => <div className={cn("flex truncate")}>{name}</div>;',
    '<div className={classes("flex truncate")}>{name}</div>',
    // Skipped: cva, at use sites and definitions (r1 #4, #9; r2 #5; r3 #5).
    'const styles = cva("", { variants: { size: { sm: "flex", lg: "block" } } }); const X = () => <div className={cn(styles({ size: "lg" }), "truncate")} />;',
    'const chip = cva("flex", { variants: { size: { sm: "truncate" } } } as const);',
    'const chip = cva("flex", { variants: { size: { sm: "block!", lg: "flex" } }, compoundVariants: [{ size: "sm", className: "truncate" }] });',
    'const compounds = [{ size: "sm" as const, className: "block!" }]; export const styles = cva("flex", { variants: { size: { sm: "truncate", lg: "" } }, compoundVariants: compounds });',
    'const chip = cva("flex truncate", { variants: { size: { sm: "", lg: "" } }, compoundVariants: [{ className: "block!" }] });',
    // Skipped: a style prop or a spread may restyle the element (r2 #7, r3 #3); an arbitrary display wins.
    '<div className="flex truncate" style={{ display: "block" }}>{name}</div>',
    'const k = "display"; const A = () => <div className="flex truncate" style={{ [k]: "block" }} />;',
    '<div className="flex truncate" style={{ textOverflow: "clip" }} />',
    '<div className="flex truncate" style={{ whiteSpace: "normal", overflow: "visible" }} />',
    '<div className="flex truncate" style={{ color: "red" }}>{name}</div>',
    '<div {...props} className="flex truncate">{name}</div>',
    '<div className="flex truncate" {...props}>{name}</div>',
    '<div className="flex truncate [display:block]!">{name}</div>',
    // Only className is read.
    '<Item triggerClassName="flex truncate" />',
    // Only the imported UI primitives are inline-flex (r1 #10); a block override wins through cn().
    `${button}<Button className="block max-w-40 truncate">{label}</Button>`,
    'const Button = (props) => <span {...props} />; const A = () => <Button className="truncate">{label}</Button>;',
    '<Other.Button className="truncate">{label}</Other.Button>',
    `${button}function Row({ Button }) { return <Button className="truncate">{label}</Button>; }`,
    // asChild: the child's classes join the root, and its block! wins (r3 #4).
    `${button}const X = () => <Button asChild className="truncate"><a href="/" className="block!">Text</a></Button>;`,
    // asChild on any Slot parent (r4 #3).
    '<TooltipTrigger asChild className="flex truncate"><span className="block!">{name}</span></TooltipTrigger>',
    // Native form controls show the ellipsis even with display: flex (r4 #1).
    '<input readOnly value={url} className="flex h-10 w-full rounded-lg border px-3 truncate" />',
    '<select className="flex h-10 w-full truncate">{options}</select>',
  ],
  invalid: [
    { code: '<p className="flex items-center gap-1 truncate">{name}</p>', errors: [violation] },
    { code: '<p className={"flex truncate"}>{name}</p>', errors: [violation] },
    { code: '<p className={`flex truncate`}>{name}</p>', errors: [violation] },
    { code: '<p className="inline-grid overflow-hidden text-ellipsis whitespace-nowrap">{name}</p>', errors: [violation] },
    { code: '<p className="hidden sm:flex truncate">{name}</p>', errors: [violation] },
    { code: '<p className="pointer-coarse:flex truncate">{name}</p>', errors: [violation] },
    // A variant certainly beats the unqualified class it overrides (r1 #8).
    { code: '<p className="hidden max-md:flex max-md:truncate">{name}</p>', errors: [violation] },
    { code: '<p className="hidden pointer-coarse:flex pointer-coarse:truncate">{name}</p>', errors: [violation] },
    // cn() merges as at runtime (r1 #6): flex truncate.
    { code: '<div className={cn("block", "flex truncate")}>{name}</div>', errors: [violation] },
    // One conditional part: a prop, a ternary arm, and the CouponChip shape.
    { code: '<span className={cn("flex items-center", selected && "truncate")}>{name}</span>', errors: [violation] },
    { code: '<div className={cn("flex", open ? "truncate" : "block")}>{name}</div>', errors: [violation] },
    { code: '<span className={clsx("inline-flex truncate", dim ? "bg-muted" : "bg-gold/10")}>{code}</span>', errors: [violation] },
    { code: 'function Chip({ dim = false }) { return <span className={cn("inline-flex truncate", dim ? "bg-muted" : "bg-gold/10")} />; }', errors: [violation] },
    { code: '<div className={twMerge("flex", "truncate")} />', errors: [violation] },
    { code: '<div className={cn("flex", true && "truncate")} />', errors: [violation] },
    // Button, ButtonLink and Badge imported from the UI primitives, under any local name (r1 #10).
    { code: `${button}<Button variant="ghost" className="max-w-40 truncate">{label}</Button>`, errors: [violation] },
    { code: `${button}<ButtonLink href="/rooms" className="truncate">{label}</ButtonLink>`, errors: [violation] },
    { code: 'import { Button as UiButton } from "@/components/ui/button"; <UiButton className="truncate">{label}</UiButton>', errors: [violation] },
    { code: 'import { Badge } from "@/components/ui/badge"; <Badge className="truncate">{label}</Badge>', errors: [violation] },
    {
      code: 'import { Button } from "./button"; <Button className="truncate">{label}</Button>',
      filename: path.join(process.cwd(), 'src/components/ui/more-menu.tsx'),
      errors: [violation],
    },
  ],
});

const bare = (tokens: string, fixed: string) => ({ messageId: 'violation', data: { tokens, fixed } });

tester.run('no-bare-fr-track', layout.rules['no-bare-fr-track'], {
  valid: [
    '<div className="grid grid-cols-[minmax(0,1fr)_auto]" />',
    '<div className="grid lg:grid-cols-[22rem_minmax(0,1fr)]" />',
    '<div className="grid grid-cols-2 sm:grid-cols-[repeat(auto-fill,minmax(10rem,1fr))]" />',
    // Strings that can't style a grid: prose, types, an object key, a class cn() replaces (r1 #7).
    'export const label = "Avoid grid-cols-[1fr_auto] on mobile";',
    'type Template = "grid-cols-[1fr_auto]";',
    'const c = cn({ "grid-cols-[1fr_auto]": false });',
    '<div className={cn({ "grid-cols-[1fr_auto]": compact })} />',
    '<div className={cn("grid-cols-[1fr_auto]", "grid-cols-2")} />',
    // Exactly the two arms of a ternary, after merging (r2 #3).
    '<div className={cn("grid-cols-[1fr_auto]", open ? "grid-cols-1" : "grid-cols-2")} />',
    // Two unmerged column classes of the same rank: no certain winner.
    '<div className="grid grid-cols-[1fr_auto] grid-cols-2" />',
    // Skipped: interpolations (r2 #4), names (r2 #6), styles (r3 #3), cva.
    '<div className={`grid grid-cols-[${first}_1fr]`} />',
    'const cols = "grid-cols-[1fr_auto]"; const A = () => <div className={cn(`${cols} grid-cols-2`)} />;',
    'const cols = "grid-cols-[1fr_auto]"; const A = () => <div className={cn(`grid-cols-2 ${cols}`)} />;',
    'const COLS = "grid-cols-[1fr_auto]"; const A = () => <div className={cn("grid", COLS)} />;',
    'const grid = cn("grid-cols-[1fr_auto]"); const A = () => <div className={cn(grid, "grid-cols-2")} />;',
    '<div className="grid grid-cols-[1fr_auto]" style={{ gridTemplateColumns: "1fr" }} />',
    'const cols = "gridTemplateColumns"; const C = () => <div className="grid grid-cols-[1fr_auto]" style={{ [cols]: "auto auto" }} />;',
    'const table = cva("grid", { variants: { size: { sm: "grid-cols-[1fr_6rem]" } } });',
  ],
  invalid: [
    {
      code: '<div className="grid grid-cols-[1fr_auto]" />',
      errors: [bare('`grid-cols-[1fr_auto]` has a bare `1fr` track', '`grid-cols-[minmax(0,1fr)_auto]`')],
    },
    {
      code: '<div className="grid lg:grid-cols-[22rem_1fr]" />',
      errors: [bare('`lg:grid-cols-[22rem_1fr]` has a bare `1fr` track', '`lg:grid-cols-[22rem_minmax(0,1fr)]`')],
    },
    {
      code: '<div className="grid max-md:grid-cols-[1fr_1fr_1.7fr]" />',
      errors: [bare('`max-md:grid-cols-[1fr_1fr_1.7fr]` has bare `1fr`, `1.7fr` tracks', '`max-md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.7fr)]`')],
    },
    {
      code: '<div className="grid pointer-coarse:grid-cols-[repeat(2,1fr)]" />',
      errors: [bare('`pointer-coarse:grid-cols-[repeat(2,1fr)]` has a bare `1fr` track', '`pointer-coarse:grid-cols-[repeat(2,minmax(0,1fr))]`')],
    },
    // One diagnostic per attribute, naming every bare token of every outcome (r3 #9).
    {
      code: '<div className={cn("gap-2", wide ? "grid grid-cols-[1fr_auto]" : "grid grid-cols-[auto_1fr]")} />',
      errors: [bare('`grid-cols-[1fr_auto]` has a bare `1fr` track; `grid-cols-[auto_1fr]` has a bare `1fr` track', '`grid-cols-[minmax(0,1fr)_auto]`, `grid-cols-[auto_minmax(0,1fr)]`')],
    },
    { code: '<div className="grid sm:grid-cols-[1fr_2fr] lg:grid-cols-[1fr_3fr]" />', errors: [violation] },
    { code: '<div className={cn("grid gap-3", wide && "sm:grid-cols-[minmax(0,1fr)_1fr]")} />', errors: [violation] },
    { code: '<div className={cn("grid-cols-[1fr_auto]", open ? "grid-cols-1" : "gap-2")} />', errors: [violation] },
    { code: '<div className="grid grid-cols-[1fr_auto] md:grid-cols-3" />', errors: [violation] },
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
