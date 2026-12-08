import { equipment } from './equipment.js';
import type { TemplateDef } from './model.js';

/** The templates, in the order the new-app page offers them. */
export const TEMPLATES: readonly TemplateDef[] = [equipment];
export const templateOf = (id: unknown): TemplateDef | null => TEMPLATES.find((t) => t.id === id) ?? null;
