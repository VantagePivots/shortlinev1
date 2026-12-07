// What the person field shows and refuses, stated once. Imports nothing, so any module may use it.

export const PERSON_MESSAGES = {
  pick: 'Pick a person from the list',
  gone: 'That person is no longer in this app',
} as const;

/** What a person field can't be used for. */
export const PERSON_CANT = {
  nameRecords: "A person field can't name records",
  beLookedUp: "A person field can't be shown by a lookup",
  beRolledUp: "A person field can't be totalled by a rollup",
  beDefaulted: "A person field can't be hidden or given a default",
} as const;

export const personInFormula = (name: string): string => `"${name}" holds a person, so a formula can't use it`;
