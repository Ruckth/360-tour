import { v } from 'convex/values';
import { customerMutation, customerQuery } from '../auth/model';
import { refuse } from '../shared/refuse';
import { formConfig, formFields, formQuestion, type FormQuestion } from '../shared/visitActivities';
import { builtInForm, checkForm, newSettingsKey, formRow } from './private/editSettings';
import { freezeFormVersion, readForms } from './private/settings';

/** Settings › Forms. readForms (visits/model) gives the list the rest of the page works from. */

const listResult = v.array(formConfig);

/** Every form with its current questions. Archived ones only for people with `setup`. */
export const list = customerQuery({
  permission: 'any',
  /** `history`: archived forms too, for reading what was answered on them. */
  args: { history: v.optional(v.boolean()) },
  returns: listResult,
  handler: async (ctx, args) => {
    const forms = await readForms(ctx);
    return args.history || ctx.customerStaff.permissions.includes('setup') ? forms : forms.filter(form => !form.archived);
  },
});

const same = (a: readonly FormQuestion[], b: readonly FormQuestion[]) => {
  const canonical = (questions: readonly FormQuestion[]) =>
    JSON.stringify(questions.map(question => Object.fromEntries(Object.entries(question).sort(([x], [y]) => x.localeCompare(y)))));
  return canonical(a) === canonical(b);
};

const saveResult = v.object({ key: v.string(), revision: v.number(), version: v.number() });
/** Saves a form; `key` null makes a new one. Changed questions make a new version; old answers keep theirs. */
export const save = customerMutation({
  permission: 'setup',
  args: { key: v.union(v.string(), v.null()), expectedRevision: v.number(), form: v.object(formFields), questions: v.array(formQuestion) },
  returns: saveResult,
  handler: async (ctx, args) => {
    const key = args.key ?? newSettingsKey('form');
    const row = args.key === null ? null : await formRow(ctx, key);
    if ((row?.revision ?? 0) !== args.expectedRevision) refuse('settings_changed', 'Someone else changed this form. Check it and save again.');
    const { fields, questions, current } = await checkForm(ctx, args.key, args.form, args.questions);
    const by = ctx.customerStaff.email;
    // Keep what the old version asked before anything points past it.
    if (current) await freezeFormVersion(ctx, current, by);
    const changed = !current || !same(current.questions, questions);
    const version = current ? current.version + (changed ? 1 : 0) : 1;
    await freezeFormVersion(ctx, { key, version, name: fields.name, questions }, by);
    const revision = args.expectedRevision + 1, meta = { version, revision, updatedAt: Date.now(), updatedBy: by };
    if (row) await ctx.db.patch(row._id, { ...fields, ...meta });
    else await ctx.db.insert('visitForms', { key, ...fields, ...meta });
    return { key, revision, version };
  },
});

const archiveResult = v.object({ revision: v.number() });
/** Hides an added form, or brings it back. Filled-in forms keep their answers and questions. */
export const archive = customerMutation({
  permission: 'setup',
  args: { key: v.string(), expectedRevision: v.number(), archived: v.boolean() },
  returns: archiveResult,
  handler: async (ctx, args) => {
    if (builtInForm(args.key)) refuse('built_in', 'Built-in forms stay. Take them out of an activity instead.');
    const row = await formRow(ctx, args.key);
    if (!row) refuse('not_found', 'This form is no longer there.');
    if (row.revision !== args.expectedRevision) refuse('settings_changed', 'Someone else changed this form. Check it and try again.');
    const revision = row.revision + 1;
    await ctx.db.patch(row._id, { archivedAt: args.archived ? Date.now() : undefined, revision, updatedAt: Date.now(), updatedBy: ctx.customerStaff.email });
    return { revision };
  },
});
