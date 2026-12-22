import { v, type GenericValidator, type PropertyValidators } from 'convex/values';
import { describe, expect, it } from 'vitest';
import { staffTaskRequest, TASKS } from '../../convex/concierge/staffTasks/registry';
import type { AnyStaffTask, StaffReadTool, TaskAnnotations } from '../../convex/concierge/staffTasks/task';

/**
 * Guard for the Ask AI task registry (plan rules 1–3 and the v1.1 MCP annotations). A task that fails here
 * would let the AI prepare a change the card can't explain, or one with no way back.
 */

const TOOL_SAFE = /^[a-z][a-z0-9_]{2,40}$/;
const ANNOTATIONS: (keyof TaskAnnotations)[] = ['destructiveHint', 'idempotentHint', 'openWorldHint', 'readOnlyHint'];

/** Stored args are a flat record of plain values (concierge/staffTasks/validators.ts taskArgs). */
function flatValue(validator: GenericValidator): boolean {
  switch (validator.kind) {
    case 'string': case 'float64': case 'boolean': case 'null': case 'literal': case 'id': return true;
    case 'union': return validator.members.every(flatValue);
    case 'array': return ['string', 'float64', 'id'].includes(validator.element.kind)
      || (validator.element.kind === 'union' && validator.element.members.every(member => ['string', 'float64', 'literal'].includes(member.kind)));
    default: return false;
  }
}

function toolProblems(name: string, fields: PropertyValidators, parameters: AnyStaffTask['toolParameters']) {
  const problems: string[] = [];
  const required = Object.entries(fields).filter(([, field]) => field.isOptional === 'required').map(([key]) => key).sort();
  if ([...(parameters.required ?? [])].sort().join() !== required.join()) problems.push(`${name}: toolParameters.required must be [${required.join(', ')}]`);
  if (Object.keys(parameters.properties).sort().join() !== Object.keys(fields).sort().join()) problems.push(`${name}: toolParameters.properties must list every arg`);
  if (parameters.additionalProperties !== false) problems.push(`${name}: toolParameters.additionalProperties must be false`);
  return problems;
}

function annotationProblems(name: string, annotations: TaskAnnotations) {
  const keys = Object.keys(annotations).sort();
  return keys.join() === ANNOTATIONS.join() && ANNOTATIONS.every(key => typeof annotations[key] === 'boolean')
    ? [] : [`${name}: set all four annotations explicitly`];
}

function readToolProblems(tool: StaffReadTool) {
  return [
    ...(TOOL_SAFE.test(tool.name) ? [] : [`${tool.name}: read tool name is not tool-safe`]),
    ...annotationProblems(tool.name, tool.annotations),
    ...(tool.annotations.readOnlyHint === true && tool.annotations.destructiveHint === false ? [] : [`${tool.name}: read tools are readOnlyHint true, destructiveHint false`]),
    ...toolProblems(tool.name, tool.args.fields, tool.toolParameters),
  ];
}

/** Everything the registry promises about one task. Empty means the task is safe to offer. */
function taskProblems(task: AnyStaffTask): string[] {
  const { kind } = task;
  const problems: string[] = [];
  if (!TOOL_SAFE.test(kind)) problems.push(`${kind}: kind is not tool-safe`);
  const reversible = task.reverse !== undefined;
  const irreversible = typeof task.irreversible === 'string' && task.irreversible.trim().length > 0;
  if (reversible === irreversible) problems.push(`${kind}: declare exactly one of reverse / irreversible`);
  if (task.op === 'delete' && !reversible) problems.push(`${kind}: a delete must have a reverse (delete means archive)`);
  if (task.impact === 'high') {
    // Confirm compares what the person types with this arg, so it must always be there as text.
    const typed: GenericValidator | undefined = task.args.fields[task.typedField];
    if (typed?.kind !== 'string' || typed.isOptional !== 'required') problems.push(`${kind}: high impact must name a required text args field to type`);
  }
  problems.push(...toolProblems(kind, task.args.fields, task.toolParameters));
  for (const [field, validator] of Object.entries(task.args.fields)) if (!flatValue(validator)) problems.push(`${kind}.${field}: args must be plain values`);
  problems.push(...annotationProblems(kind, task.annotations));
  if (task.annotations.readOnlyHint !== false) problems.push(`${kind}: tasks write (through a card), so readOnlyHint is false`);
  if (task.op === 'delete' && task.annotations.destructiveHint !== true) problems.push(`${kind}: a delete is destructiveHint true`);
  if (task.offeredToAi && task.annotations.openWorldHint !== false) problems.push(`${kind}: outside-world tasks are never offered to the AI in v1`);
  if (task.description.trim().length < 20) problems.push(`${kind}: describe the task for the AI`);
  for (const tool of task.readTools) problems.push(...readToolProblems(tool));
  return problems;
}

describe('Ask AI task registry', () => {
  it('has unique, tool-safe names and one prepare-request member per task, with its own args validator', () => {
    const kinds = TASKS.map(task => task.kind);
    // Tasks may share a read tool (the marketing tasks' find_campaigns), never two different ones under one name.
    const shared = [...new Set(TASKS.flatMap(task => task.readTools))];
    const readTools = shared.map(tool => tool.name);
    expect(kinds.length).toBeGreaterThan(0);
    expect(new Set([...kinds, ...readTools]).size).toBe(kinds.length + readTools.length);
    const members = staffTaskRequest.members;
    const literal = (member: (typeof members)[number]) => (member.fields.kind.kind === 'literal' ? member.fields.kind.value : null);
    expect(members.map(literal).sort()).toEqual([...kinds].sort());
    for (const member of members) expect(member.fields.args, String(literal(member))).toBe(TASKS.find(task => task.kind === literal(member))?.args);
  });

  it.each(TASKS.map(task => [task.kind, task] as const))('%s keeps every registry rule', (_kind, task) => {
    expect(taskProblems(task)).toEqual([]);
  });

  it('catches each broken rule (so the checks above cannot pass vacuously)', () => {
    const [pilot] = TASKS;
    const broken = (overrides: Record<string, unknown>) => ({ ...pilot, ...overrides }) as AnyStaffTask;
    const reverse = { preview: async () => ({ rows: [], expect: {} }), run: async () => ({ result: { rows: [] }, undo: { type: 'fields' as const, targets: [] } }) };
    const allFlags = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };
    expect(taskProblems(broken({ kind: 'Resume-Email' }))).toEqual(['Resume-Email: kind is not tool-safe']);
    expect(taskProblems(broken({ reverse }))).toEqual(['resume_waiting_email: declare exactly one of reverse / irreversible']);
    expect(taskProblems(broken({ irreversible: ' ' }))).toEqual(['resume_waiting_email: declare exactly one of reverse / irreversible']);
    expect(taskProblems(broken({ op: 'delete', annotations: { ...allFlags, destructiveHint: true } }))).toEqual(['resume_waiting_email: a delete must have a reverse (delete means archive)']);
    expect(taskProblems(broken({ impact: 'high', typedField: 'reference' }))).toEqual(['resume_waiting_email: high impact must name a required text args field to type']);
    const typedArgs = (reference: GenericValidator) => ({
      impact: 'high', typedField: 'reference', args: v.object({ reference }),
      toolParameters: { type: 'object', properties: { reference: { type: 'string' } }, required: reference.isOptional === 'required' ? ['reference'] : [], additionalProperties: false },
    });
    expect(taskProblems(broken(typedArgs(v.optional(v.string()))))).toEqual(['resume_waiting_email: high impact must name a required text args field to type']);
    expect(taskProblems(broken(typedArgs(v.number())))).toEqual(['resume_waiting_email: high impact must name a required text args field to type']);
    expect(taskProblems(broken(typedArgs(v.string())))).toEqual([]);
    expect(taskProblems(broken({ args: v.object({ sku: v.string() }) }))).toEqual([
      'resume_waiting_email: toolParameters.required must be [sku]', 'resume_waiting_email: toolParameters.properties must list every arg']);
    expect(taskProblems(broken({ args: v.object({}), toolParameters: { ...pilot.toolParameters, additionalProperties: true } }))).toEqual(['resume_waiting_email: toolParameters.additionalProperties must be false']);
    expect(taskProblems(broken({ args: v.object({ nested: v.object({ a: v.string() }) }), toolParameters: { type: 'object', properties: { nested: { type: 'object' } }, required: ['nested'], additionalProperties: false } })))
      .toEqual(['resume_waiting_email.nested: args must be plain values']);
    // A missing openWorldHint is not "false": the task is also kept from the AI.
    expect(taskProblems(broken({ annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true } }))).toEqual([
      'resume_waiting_email: set all four annotations explicitly', 'resume_waiting_email: outside-world tasks are never offered to the AI in v1']);
    expect(taskProblems(broken({ annotations: { ...allFlags, readOnlyHint: true } }))).toEqual(['resume_waiting_email: tasks write (through a card), so readOnlyHint is false']);
    expect(taskProblems(broken({ annotations: { ...allFlags, openWorldHint: true } }))).toEqual(['resume_waiting_email: outside-world tasks are never offered to the AI in v1']);
    expect(taskProblems(broken({ annotations: { ...allFlags, openWorldHint: true }, offeredToAi: false }))).toEqual([]);
    const readTool: StaffReadTool = {
      name: 'find_waiting_email', description: 'Lists waiting inbound emails.', annotations: { ...allFlags, readOnlyHint: true },
      args: v.object({ limit: v.number() }), toolParameters: { type: 'object', properties: { limit: { type: 'number' } }, required: ['limit'], additionalProperties: false },
    };
    expect(taskProblems(broken({ readTools: [readTool] }))).toEqual([]);
    expect(taskProblems(broken({ readTools: [{ ...readTool, annotations: allFlags }] }))).toEqual(['find_waiting_email: read tools are readOnlyHint true, destructiveHint false']);
  });
});
