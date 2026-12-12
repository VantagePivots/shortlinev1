import { describe, expect, test } from 'vitest';
import { BULK_LIMIT, changesInBulk, linkedFromManyText, selectedText, stoppedAt } from '../src/bulk.js';
import type { FieldDef, FieldType } from '../src/types.js';

const field = (type: FieldType): FieldDef => ({ id: 'f', tableId: 't', name: 'F', type, required: false, position: 0, options: null, config: null });

describe('bulk', () => {
  test('a request holds at most 500 records', () => {
    expect(BULK_LIMIT).toBe(500);
  });

  test('the bar counts what is selected', () => {
    expect([selectedText(1), selectedText(12)]).toEqual(['1 selected', '12 selected']);
  });

  test('a person can give a value to many records for every kind of field but calculated ones, automatic numbers and files', () => {
    const changes = (['text', 'number', 'date', 'checkbox', 'choice', 'link', 'user'] as FieldType[]).map((t) => changesInBulk(field(t)));
    expect(changes.every(Boolean)).toBe(true);
    expect(changesInBulk(field('attachment'))).toBe(false);
    expect(changesInBulk(field('autonumber'))).toBe(false);
    expect(changesInBulk(field('formula'))).toBe(false);
  });

  test('the words for records in the way of a delete name how many and where', () => {
    expect(linkedFromManyText(2, 4, 'Work Orders', 0)).toBe('2 of the ticked records are linked from other records, so none of them was deleted. 4 records in Work Orders link to them. Remove those links first.');
    expect(linkedFromManyText(1, 1, 'Work Orders', 2)).toBe("1 of the ticked records is linked from other records, so none of them was deleted. 1 record in Work Orders and 2 other records you can't see link to it. Remove those links first.");
    expect(linkedFromManyText(3, 0, null, 2)).toBe("3 of the ticked records are linked from other records, so none of them was deleted. 2 records you can't see link to them.");
  });

  test('a change that was stopped says nothing changed and which record stopped it', () => {
    expect(stoppedAt('Tractor 2', 'Enter a number')).toBe('Nothing was changed. Tractor 2: Enter a number');
  });
});
