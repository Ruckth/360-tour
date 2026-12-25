/** Reading and changing a row by paths: `a.b`, and `[]` for every item of a list. */
import type { TableNames } from '../../../_generated/dataModel';
import schema from '../../../schema';

export type Row = Record<string, unknown> & { _id: string; _creationTime: number };
type Holder = Record<string, unknown>;

export const parts = (path: string) => path.split('.');
export const without = <T extends object>(value: T, ...keys: string[]) => Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key))) as T;

/** A line of a bill, or a saved copy of one, whose name staff typed: not a membership or a fee, which the resort names. */
export const isCustom = (line: Record<string, unknown>) => line.kind === 'extra' && line.membershipPlanId === undefined && line.fee === undefined && line.feeKind === undefined;

/** Every value at `path`, through lists; none for an empty one. */
export function valuesAt(value: unknown, path: string[]): unknown[] {
  if (Array.isArray(value)) return value.flatMap(item => valuesAt(item, path));
  if (!path.length) return value === undefined || value === null || value === '' ? [] : [value];
  if (!value || typeof value !== 'object') return [];
  const [head, ...rest] = path;
  return valuesAt((value as Holder)[head.replaceAll('[]', '')], rest);
}
/** Calls `change` on every object that holds the last step of `path`. */
export function eachAt(value: unknown, path: string[], change: (holder: Holder, key: string, at: string[]) => void, at: string[] = []) {
  if (Array.isArray(value)) { for (const item of value) eachAt(item, path, change, at); return; }
  if (!value || typeof value !== 'object') return;
  const [head, ...rest] = path, key = head.replaceAll('[]', '');
  if (!rest.length) { if ((value as Holder)[key] !== undefined) change(value as Holder, key, [...at, key]); return; }
  eachAt((value as Holder)[key], rest, change, [...at, key]);
}
/** Every string in a value, rewritten. */
export function words(value: unknown, change: (text: string) => string): unknown {
  if (typeof value === 'string') return change(value);
  if (Array.isArray(value)) return value.map(item => words(item, change));
  if (!value || typeof value !== 'object' || value instanceof ArrayBuffer) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, words(item, change)]));
}
/** Every string in a value. */
export function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (!value || typeof value !== 'object' || value instanceof ArrayBuffer) return [];
  return (Array.isArray(value) ? value : Object.values(value)).flatMap(strings);
}

export const differs = (a: unknown, b: unknown): boolean => {
  if (a === b) return false;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return true;
  const keys = Object.keys(a);
  return keys.length !== Object.keys(b).length || keys.some(key => differs((a as Holder)[key], (b as Holder)[key]));
};

// ---------------------------------------------------------------- what the schema says

type Shape = { kind: string; isOptional: string; fields?: Record<string, Shape>; element?: Shape; members?: Shape[] };
const shapeOf = (table: TableNames) => (schema.tables[table] as unknown as { validator: Shape }).validator;

/** Whether the schema lets the field at `path` be left out. */
function optionalAt(table: TableNames, path: string[]): boolean {
  let shapes: Shape[] = [shapeOf(table)];
  let optional = false;
  for (const key of path) {
    const objects: Shape[] = [];
    const open = (shape: Shape) => {
      if (shape.kind === 'union') shape.members!.forEach(open);
      else if (shape.kind === 'array') open(shape.element!);
      else if (shape.kind === 'object') objects.push(shape);
    };
    shapes.forEach(open);
    shapes = objects.flatMap(shape => shape.fields![key] ? [shape.fields![key]] : []);
    optional = shapes.some(shape => shape.isOptional === 'optional');
  }
  return optional;
}

const blank = (value: unknown) => Array.isArray(value) ? [] : typeof value === 'object' && value ? {} : '';
/** Leaves the field out, or empties it where the row needs it. */
export function clear(table: TableNames, row: Holder, path: string) {
  eachAt(row, parts(path), (holder, key, at) => {
    if (optionalAt(table, at)) delete holder[key];
    else holder[key] = blank(holder[key]);
  });
}

/** Leaves out the value at `path`, with as much around it as the row needs it in. */
export function drop(table: TableNames, row: Holder, path: string) {
  const at = parts(path);
  while (at.length && !optionalAt(table, at)) at.pop();
  if (at.length) clear(table, row, at.join('.'));
}

/** Every field of a table that can hold words. */
export function textPaths(table: TableNames): string[] {
  const found = new Set<string>();
  const walk = (shape: Shape, path: string) => {
    if (['string', 'any', 'record'].includes(shape.kind)) found.add(path);
    else if (shape.kind === 'object') for (const [key, field] of Object.entries(shape.fields!)) walk(field, path ? `${path}.${key}` : key);
    else if (shape.kind === 'array') walk(shape.element!, `${path}[]`);
    else if (shape.kind === 'union') for (const member of shape.members!) walk(member, path);
  };
  walk(shapeOf(table), '');
  return [...found];
}
