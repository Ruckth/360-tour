import type { Doc } from '../../_generated/dataModel';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { refuse } from '../../shared/refuse';
import { PRESET_ACTIVITIES, PRESET_FORMS, type ActivityConfig, type FormConfig, type FormQuestion } from '../../shared/visitActivities';

/** Saved activities and forms, archived ones included; Settings refuses to add more. */
export const SETTINGS_LIMIT = 100;

function overPresets<T extends { key: string; order: number }>(presets: readonly T[], saved: readonly T[]): T[] {
  const byKey = new Map([...presets, ...saved].map(item => [item.key, item]));
  return [...byKey.values()].sort((a, b) => a.order - b.order || a.key.localeCompare(b.key));
}

function activityOf({ _id, _creationTime, archivedAt, updatedAt, updatedBy, ...row }: Doc<'visitActivities'>): ActivityConfig {
  void _id; void _creationTime; void updatedAt; void updatedBy;
  return { ...row, archived: archivedAt !== undefined, saved: true };
}

/** Every activity as it works now: the built-in ones with the saved ones over them, archived ones too. */
export async function readActivities(ctx: QueryCtx): Promise<ActivityConfig[]> {
  const saved = await ctx.db.query('visitActivities').withIndex('by_key').take(SETTINGS_LIMIT + 1);
  if (saved.length > SETTINGS_LIMIT) refuse('too_many_activities', 'There are too many activities to open. Contact support.');
  return overPresets(PRESET_ACTIVITIES, saved.map(activityOf));
}

function versionRow(ctx: QueryCtx, formKey: string, version: number) {
  return ctx.db.query('visitFormVersions').withIndex('by_formKey_and_version', q => q.eq('formKey', formKey).eq('version', version)).unique();
}

/** The questions of one version, also of an old one; null when it never existed. */
export async function readFormVersion(ctx: QueryCtx, formKey: string, version: number): Promise<{ name: string; questions: FormQuestion[] } | null> {
  const row = await versionRow(ctx, formKey, version);
  if (row) return { name: row.name, questions: row.questions };
  const preset = PRESET_FORMS.find(form => form.key === formKey && form.version === version);
  return preset ? { name: preset.name, questions: preset.questions } : null;
}

/** Every form as it works now, with the questions of its current version, archived ones too. */
export async function readForms(ctx: QueryCtx): Promise<FormConfig[]> {
  const saved = await ctx.db.query('visitForms').withIndex('by_key').take(SETTINGS_LIMIT + 1);
  if (saved.length > SETTINGS_LIMIT) refuse('too_many_forms', 'There are too many forms to open. Contact support.');
  const rows = saved.map(({ _id, _creationTime, archivedAt, updatedAt, updatedBy, ...row }): FormConfig => {
    void _id; void _creationTime; void updatedAt; void updatedBy;
    return { ...row, archived: archivedAt !== undefined, saved: true, questions: [], locked: PRESET_FORMS.some(form => form.key === row.key && form.locked) };
  });
  return await Promise.all(overPresets(PRESET_FORMS, rows).map(async form => {
    const current = await readFormVersion(ctx, form.key, form.version);
    if (!current) throw new Error(`Form ${form.key} has no version ${form.version}`); // invariant-only: a saved form always has its version row
    return { ...form, questions: current.questions };
  }));
}

/** Keeps the questions of a version the moment a visit uses it, so a later release can't change what was asked. */
export async function freezeFormVersion(ctx: MutationCtx, form: Pick<FormConfig, 'key' | 'version' | 'name' | 'questions'>, by: string) {
  if (await versionRow(ctx, form.key, form.version)) return;
  await ctx.db.insert('visitFormVersions', { formKey: form.key, version: form.version, name: form.name, questions: form.questions, createdAt: Date.now(), createdBy: by });
}
