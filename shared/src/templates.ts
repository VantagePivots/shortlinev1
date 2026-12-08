export type TemplateId = 'equipment' | 'farm-units' | 'load-sheets';
export const TEMPLATE_IDS: readonly TemplateId[] = ['equipment', 'farm-units', 'load-sheets'];

/** A template as the new-app page shows it. `makes` is one line for each kind of thing it makes, in the order tables, forms, reports, automations (when it makes any), example records. */
export interface TemplateSummary { id: TemplateId; name: string; about: string; appName: string; makes: string[] }

/** How many records of the app are still marked as a template's examples. */
export interface ExamplesState { count: number }
/** What `Remove the example records` did: how many it deleted, and how many it kept because they were changed or because other records link to them. */
export interface ExamplesRemoved { removed: number; changed: number; linked: number }

export const TEMPLATE_MESSAGES = {
  unknown: 'Choose one of the templates, or start empty',
  unread: "The templates couldn't be read, so only an empty app can be made right now.",
  intro: 'This app came with example records, so its forms and reports have something to show.',
  question: 'Remove the example records? Any you have changed are kept.',
  removing: 'Removing the example records...',
} as const;

const records = (n: number): string => `${n.toLocaleString('en-US')} example ${n === 1 ? 'record' : 'records'}`;

/** What a removal says once it is done: `Removed 14 example records. 2 were kept because they were changed. 1 was kept because other records link to it.` */
export function examplesRemovedText(r: ExamplesRemoved): string {
  const kept = (n: number, why: string): string => (n === 0 ? '' : ` ${n.toLocaleString('en-US')} ${n === 1 ? 'was' : 'were'} kept because ${why}.`);
  const first = r.removed === 0 ? 'No example records were removed.' : `Removed ${records(r.removed)}.`;
  return `${first}${kept(r.changed, r.changed === 1 ? 'it was changed' : 'they were changed')}`
    + `${kept(r.linked, r.linked === 1 ? 'other records link to it' : 'other records link to them')}`;
}
