// For the import tests: a person of the account who holds a role of the app made for them; and Loads, with a tick and
// a choice list as well, and last year's loads as an office kept them, for the check and import tests.
import type { TableRule } from '@shortline/shared';
import { ReadGate } from '../src/records/readGate.js';
import { type ColumnMatch, type ImportView } from '@shortline/shared/import';
import { setMemberRole } from '../src/accounts/people.js';
import type { AccessContext } from '../src/access/authorize.js';
import { cellText } from '../src/import/cells.js';
import { decodeText, readCsv } from '../src/import/csv.js';
import { createRole } from '../src/roles/service.js';
import { addField } from '../src/schema/service.js';
import { qualified } from '../src/tenant/names.js';
import type { Harness } from './harness.js';
import { buildHauling } from './hauling.js';
import { csvOf } from './sheets.js';

export const rule = (parts: Partial<TableRule> = {}): TableRule => ({ add: false, change: false, delete: false, export: false, fields: {}, records: null, ...parts });

/** A person of the account who holds a role of the app made for them, with these tables. */
export async function holder(h: Harness, owner: { cookie: string; ctx: AccessContext }, email: string, tables: Record<string, TableRule>) {
  const made = await h.invitedMember(owner.cookie, email);
  const role = await createRole(h.pool, owner.ctx, { name: email, tables }, new ReadGate());
  await setMemberRole(h.pool, owner.ctx, made.userId, { role: role.id });
  return { ...made, roleId: role.id };
}

export const NAMES = ['Ticket', 'Date', 'Farm Unit', 'Truck', 'Gross', 'Tare', 'Paid', 'Grade', 'Notes'];
/** Two good lines, five with something wrong, and a blank one. The numbers are the lines' own in the sheet, whose first line is the names. */
export const LINES: string[][] = [
  /* 2 */ ['T-1', '10/3/2025', 'North 40', 'Truck 1', '"80,140"', '30020', 'yes', 'no. 2', 'ok'],
  /* 3 */ ['T-2', '13/45/2025', 'North 40', 'Truck 1', '80000', '30000', '', '', ''],
  /* 4 */ ['T-3', '2025-10-04', 'North 4O', 'Truck 1', '80000', '30000', '', '', ''],
  /* 5 */ ['T-4', '2025-10-04', '', 'Truck 1', 'heavy', '30000', 'maybe', 'No. 9', ''],
  /* 6 */ ['', '', '', '', '', '', '', '', ''],
  /* 7 */ ['T-5', '3 Oct 2025', ' south 80 ', 'TRUCK 2', '(120)', '0.1234567', 'x', 'No. 1', "'=SUM(1)"],
  /* 8 */ ['T-6', '10/3/25', 'South 80', 'Truck 9', '1', '1', '', '', ''],
  /* 9 */ ['T-7', '2025-10-05', 'North 4O', 'Truck 1', '-120', '30000', '', '', '=SUM(1)'],
];

export async function importing(make: () => Promise<Harness>) {
  const s = await buildHauling(make);
  const paid = (await addField(s.h.pool, s.ctx, s.loads.id, { name: 'Paid', type: 'checkbox' })).id;
  const grade = (await addField(s.h.pool, s.ctx, s.loads.id, { name: 'Grade', type: 'choice', options: ['No. 1', 'No. 2'] })).id;
  await s.reload();
  const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object, cookie = s.cookie) =>
    s.h.app.inject({ method, url, headers: { cookie }, ...(payload ? { payload } : {}) });
  const upload = async (bytes: Buffer, name = 'loads 2025.csv', url = `/api/tables/${s.loads.id}/imports`, cookie = s.cookie) => {
    const form = new FormData();
    form.append('file', new File([new Uint8Array(bytes)], name));
    const res = await s.h.app.inject({ method: 'POST', url, headers: { cookie }, payload: form });
    expect(res.statusCode).toBe(201);
    return res.json() as ImportView;
  };
  const check = (view: ImportView, match: ColumnMatch[] | null = view.match, cookie = s.cookie) =>
    call('POST', `/api/imports/${view.id}/check`, { match, sourceVersion: view.sourceVersion }, cookie);
  const count = async () => (await s.h.pool.query<{ n: number }>(`select count(*)::int as n from ${qualified(s.ctx.accountId, s.loads.id)}`)).rows[0]!.n;
  /** The problem file of an import's last check: its answer, and its lines as cells, each as wide as its names (the reader leaves off empty cells at a line's end). */
  const problemLines = async (view: ImportView, cookie = s.cookie) => {
    const res = await call('GET', `/api/imports/${view.id}/problems`, undefined, cookie);
    expect(res.statusCode).toBe(200);
    const read = [...readCsv(decodeText(res.rawPayload))].map((l) => l.cells.map(cellText));
    const width = read[0]?.length ?? 0;
    return { res, lines: read.map((cells) => [...cells, ...Array<string>(Math.max(0, width - cells.length)).fill('')]) };
  };
  return { s, paid, grade, call, upload, check, count, problemLines, file: csvOf(NAMES, LINES) };
}
