import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { staffCapabilities } from '../../convex/shared/staffTypes';
import { TASKS } from '../../convex/concierge/staffTasks/registry';
import { assistantToolsFor, buildToolset, toolTask, writeToolName } from '../../convex/concierge/staffTasks/tools';
import type { ChatMessage, LlmResponse } from '../../convex/concierge/llm';
import { assistantOutputTokens, runAssistantLoop } from '../../convex/concierge/staffAssistantLoop';
import { staffAssistantSystemPrompt } from '../../convex/concierge/staffAssistantPrompt';

/**
 * Guard for the Ask AI chat's tools (plan safety rule 1): no tool name reaches anything that writes business data.
 * Write tools only prepare a card (prepareForThread, prepareUndo); reads run in queries; there is no confirm tool.
 * A future task or tool that breaks this fails here before the AI can call it.
 */

const owner = { role: 'owner' as const, capabilities: staffCapabilities('owner') };
const TURN = 'convex/concierge/staffAssistantTurn.ts';
const CHAT_FILES = [TURN, 'convex/concierge/staffAssistantLoop.ts', 'convex/concierge/staffTasks/tools.ts', 'convex/concierge/staffAssistantPrompt.ts'];
const turnSource = readFileSync(TURN, 'utf8');
const limitsSource = readFileSync('convex/concierge/staffTasks/limits.ts', 'utf8');
const changesSource = readFileSync('convex/concierge/staffTasks/changes.ts', 'utf8');

/**
 * Every use of the generated `api`/`internal` objects in a file, whatever name they were imported under. A value use must be a
 * whole function path passed straight to ctx.runQuery/ctx.runMutation, so a stored alias, a spread or a computed key fails here.
 */
function backendReferences(path: string) {
  const file = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
  const roots = new Map<string, string>();
  const imports: string[] = [];
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const from = statement.moduleSpecifier.text;
    const clause = statement.importClause;
    const typeOnly = !!clause?.isTypeOnly;
    if (clause?.namedBindings && ts.isNamespaceImport(clause.namedBindings)) imports.push(`${from} * as ${clause.namedBindings.name.text}`);
    if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
      for (const binding of clause.namedBindings.elements) {
        const original = (binding.propertyName ?? binding.name).text;
        if (!typeOnly && !binding.isTypeOnly) imports.push(`${from} ${original}`);
        if (from.endsWith('_generated/api')) roots.set(binding.name.text, original);
      }
    }
  }
  const calls: string[] = [];
  const loose: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isIdentifier(node) && roots.has(node.text) && !ts.isImportSpecifier(node.parent)) {
      let top: ts.Node = node;
      const parts = [roots.get(node.text)!];
      while (ts.isPropertyAccessExpression(top.parent) && top.parent.expression === top) { parts.push(top.parent.name.text); top = top.parent; }
      const path = parts.join('.');
      const typeUse = !!ts.findAncestor(node, ancestor => ts.isTypeQueryNode(ancestor) || ts.isTypeReferenceNode(ancestor));
      const call = top.parent;
      const method = ts.isCallExpression(call) && call.arguments[0] === top && ts.isPropertyAccessExpression(call.expression) && ts.isIdentifier(call.expression.expression)
        && call.expression.expression.text === 'ctx' ? call.expression.name.text : undefined;
      if (method === 'runQuery' || method === 'runMutation') calls.push(`${method} ${path}`);
      else if (!typeUse) loose.push(path);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return { imports, roots: [...roots.values()].sort(), calls: calls.sort(), loose };
}

describe('Ask AI chat tools', () => {
  const tools = assistantToolsFor(owner);

  it('names each tool once, tool-safe, and offers no confirm, approve or run-now tool', () => {
    const names = tools.defs.map(def => def.function.name);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) expect(name).toMatch(/^[a-z][a-z0-9_]{2,63}$/);
    expect(names.filter(name => /confirm|approve|execute|apply|force/.test(name))).toEqual([]);
    expect([...tools.byName.keys()].sort()).toEqual([...names].sort());
  });

  it('maps every write tool to one AI-offered registry task, and every read tool to a read-only lookup', () => {
    for (const [name, tool] of tools.byName) {
      if (tool.type === 'write') {
        const task = TASKS.find(candidate => candidate.kind === tool.kind)!;
        expect(task, name).toBeDefined();
        expect(name).toBe(writeToolName(task));
        expect(task.offeredToAi && !task.annotations.openWorldHint, name).toBe(true);
      } else if (tool.type === 'read') {
        const read = TASKS.flatMap(task => task.readTools).find(candidate => candidate.name === tool.name);
        expect(read?.read, name).toBeTypeOf('function');
        expect(read?.annotations.readOnlyHint, name).toBe(true);
      } else {
        expect(['recent', 'undo', 'ask'], name).toContain(tool.type);
      }
    }
    expect(tools.defs.filter(def => tools.byName.get(def.function.name)?.type === 'write')).toHaveLength(tools.tasks.length);
  });

  it('never offers a task that is kept from the AI or reaches the outside world', () => {
    const flags = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };
    const [pilot] = TASKS;
    const hidden = [
      { ...pilot, kind: 'email_guests', offeredToAi: false, annotations: { ...flags, openWorldHint: true } },
      { ...pilot, kind: 'outside_world', offeredToAi: true, annotations: { ...flags, openWorldHint: true } },
      { ...pilot, kind: 'menu_only', offeredToAi: false },
    ] as typeof TASKS[number][];
    const names = assistantToolsFor(owner, [...TASKS, ...hidden]).defs.map(def => def.function.name);
    expect(names.filter(name => /email_guests|outside_world|menu_only/.test(name))).toEqual([]);
    // A read tool with no handler cannot run, so it is never offered.
    expect(toolTask({ ...pilot, readTools: [{ name: 'find_x', description: 'x', annotations: { ...flags, readOnlyHint: true }, args: pilot.args, toolParameters: pilot.toolParameters }] }).readTools).toEqual([]);
    expect(() => buildToolset([toolTask(pilot), toolTask(pilot)])).toThrow('Duplicate Ask AI tool name');
  });

  it('lists a read tool that several tasks share once, and still refuses two different tools under one name', () => {
    const [pilot] = TASKS;
    const find = { name: 'find_things', description: 'Finds things.', toolParameters: pilot.toolParameters };
    const sharing = (kind: string, tool = find) => ({ ...toolTask(pilot), kind, readTools: [tool] });
    const shared = buildToolset([sharing('first_task'), sharing('second_task')]);
    expect(shared.defs.filter(def => def.function.name === 'find_things')).toHaveLength(1);
    expect(shared.byName.get('find_things')).toEqual({ type: 'read', kind: 'first_task', name: 'find_things' });
    expect(() => buildToolset([sharing('first_task'), sharing('second_task', { ...find, description: 'Finds other things.' })])).toThrow('Duplicate Ask AI tool name: find_things');
  });

  it('names in its descriptions only tools the AI has, and each task lists the read tools it names', () => {
    // A word that starts like a tool name (find_…, create_…) or is a bare task kind (change_coupon) is meant as a tool.
    const prefixes = new Set(tools.defs.map(def => def.function.name.split('_')[0]));
    const kinds = new Set(tools.tasks.map(task => task.kind));
    const toolNames = (text: string) => (text.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? []).filter(word => prefixes.has(word.split('_')[0]) || kinds.has(word));
    for (const def of tools.defs) {
      for (const name of toolNames(def.function.description)) expect(tools.byName.has(name), `${def.function.name} names ${name}`).toBe(true);
    }
    // A task's own description names only read tools it brings, so it never leans on another task being offered.
    for (const task of tools.tasks) {
      const own = new Set(task.readTools.map(tool => tool.name));
      const reads = toolNames(`${task.description} ${task.notFor ?? ''}`).filter(name => tools.byName.get(name)?.type === 'read');
      for (const name of reads) expect(own.has(name), `${task.kind} names ${name}`).toBe(true);
    }
  });

  it('runs tools only through prepare-card mutations and read queries, however the references are written', () => {
    const turn = backendReferences(TURN);
    expect(turn.roots).toEqual(['internal']);
    expect(turn.calls).toEqual([
      'runMutation internal.concierge.staffAssistantTurn.finish',
      'runMutation internal.concierge.staffAssistantTurn.prepareUndoForThread',
      'runMutation internal.concierge.staffTasks.changes.prepareForThread',
      'runQuery internal.concierge.staffAssistantTurn.load',
      'runQuery internal.concierge.staffAssistantTurn.readTool',
      'runQuery internal.concierge.staffAssistantTurn.recentChanges',
    ]);
    expect(turn.loose).toEqual([]);
    expect(turnSource).not.toMatch(/ctx\.(runAction|scheduler)|makeFunctionReference|anyApi|createFunctionHandle/);
    for (const path of CHAT_FILES.slice(1)) {
      const { roots, imports } = backendReferences(path);
      expect(roots, path).toEqual([]);
      expect(imports.filter(spec => /_generated\/(api|server)|convex\/server|\bmodel\b.*\b(internal|api)\b/.test(spec)), path).toEqual([]);
      expect(readFileSync(path, 'utf8'), path).not.toMatch(/ctx\.|runMutation|runQuery|runAction|makeFunctionReference|anyApi/);
    }
  });

  it('sends each tool type to its own backend function, and counts AI cards against their own limit', () => {
    const executeTool = turnSource.slice(turnSource.indexOf('async function executeTool'), turnSource.indexOf('type Reply ='));
    const cases = [...executeTool.matchAll(/case '(\w+)':[\s\S]*?ctx\.(runQuery|runMutation)\(internal\.([\w.]+)/g)].map(match => `${match[1]} ${match[2]} ${match[3]}`);
    expect(cases).toEqual([
      'read runQuery concierge.staffAssistantTurn.readTool',
      'recent runQuery concierge.staffAssistantTurn.recentChanges',
      'write runMutation concierge.staffTasks.changes.prepareForThread',
      'undo runMutation concierge.staffAssistantTurn.prepareUndoForThread',
    ]);
    for (const tool of assistantToolsFor(owner).byName.values()) expect(['read', 'recent', 'write', 'undo', 'ask']).toContain(tool.type);
    expect(changesSource).toMatch(/prepareChange\(ctx, actor, \{ \.\.\.request, threadId, source: 'assistant' \}\)/);
    expect(limitsSource).toMatch(/source === 'assistant'\s*\?\s*spend\(ctx, 'askAiAssistantPrepare'/);
  });

  it('writes in the turn only its own reply and only prepares the undo card', () => {
    const sections = turnSource.split(/\nexport const /);
    const writers = sections.filter(section => /ctx\.db\.(insert|patch|replace|delete)\(/.test(section)).map(section => section.split(' ')[0]);
    expect(writers).toEqual(['finish']);
    const finish = sections.find(section => section.startsWith('finish '))!;
    expect([...finish.matchAll(/ctx\.db\.(insert|patch|replace|delete)\(\s*([^,]+),/g)].map(match => `${match[1]} ${match[2]}`)).toEqual([
      "insert 'staffAssistantMessages'", 'patch threadId',
    ]);
    const undo = sections.find(section => section.startsWith('prepareUndoForThread '))!;
    expect(undo).toMatch(/return await prepareUndo\(ctx, actor, \{ changeId: id, threadId, source: 'assistant' \}\)/);
  });
});

describe('Ask AI reply length', () => {
  it('caps Chat Completions replies short, and gives Responses models room, because their reasoning counts', () => {
    expect(assistantOutputTokens('openai/gpt-6-luna')).toBe(600);
    expect(assistantOutputTokens('openai/gpt-6.1-sol')).toBe(4096);
    expect(assistantOutputTokens('openai/gpt-6.2-sol')).toBe(4096);
  });
});

describe('Ask AI tool descriptions', () => {
  it('tells the model what a task is not for, in its tool and in the job list', () => {
    const tools = assistantToolsFor(owner);
    const resume = tools.defs.find(def => def.function.name === 'run_resume_waiting_email')!;
    const notFor = 'Not for: Only restarts emails guests already sent that are waiting; it never sends or drafts an email to anyone.';
    expect(resume.function.description).toContain(notFor);
    const prompt = staffAssistantSystemPrompt(tools.tasks, Date.UTC(2026, 11, 19, 3));
    expect(prompt).toContain(`- run_resume_waiting_email: Restart inbound emails`);
    expect(prompt).toContain(notFor);
    expect(prompt).toMatch(/Example: a request to send the spa's new promotion to last year's guests is sending a message.*prepare no card/);
  });
});

describe('Ask AI loop', () => {
  it('replays a malformed call to the provider with "{}" arguments, on the Responses path too', async () => {
    const tools = assistantToolsFor(owner);
    const bad = '{"everyone": tr';
    const first: LlmResponse = {
      content: null, finishReason: 'tool_calls',
      tool_calls: [{ id: 'c1', type: 'function', function: { name: 'list_recent_changes', arguments: bad } }],
      responsesOutput: [
        { type: 'reasoning', summary: [] },
        { type: 'function_call', call_id: 'c1', name: 'list_recent_changes', arguments: bad, status: 'completed' },
      ],
    };
    const seen: ChatMessage[][] = [];
    const replies = [first, { content: 'Done looking.', finishReason: 'stop' } as LlmResponse];
    const result = await runAssistantLoop({
      messages: [{ role: 'system', content: 'test' }, { role: 'user', content: 'undo that' }], tools, deadlineAt: Date.now() + 10_000,
      request: async (messages) => { seen.push(structuredClone(messages)); return replies.shift()!; },
      execute: async () => ({ content: '{"changes":[]}' }),
    });
    expect(result.text).toBe('Done looking.');
    const replayed = seen[1].find(message => message.role === 'assistant')!;
    expect(replayed.role === 'assistant' && replayed.tool_calls?.[0].function.arguments).toBe('{}');
    expect(replayed.role === 'assistant' && replayed.responsesOutput).toEqual([
      { type: 'reasoning', summary: [] },
      { type: 'function_call', call_id: 'c1', name: 'list_recent_changes', arguments: '{}', status: 'completed' },
    ]);
    expect(JSON.parse((seen[1].at(-1) as { content: string }).content)).toMatchObject({ ok: false, error: 'invalid_args' });
  });
});
