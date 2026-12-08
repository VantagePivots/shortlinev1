import { BY_RECORD_NAME, IMPORT_MESSAGES as M, linkProblem, type ImportField, type ImportView } from '@shortline/shared/import';

const field = (id: string, name: string, type: ImportField['type'], extra: Partial<ImportField> = {}): ImportField =>
  ({ id, name, type, required: false, options: null, link: null, ...extra });
const LOAD_FIELDS = ['f_ticket', 'f_date', 'f_unit', 'f_truck', 'f_gross', 'f_tare'];

/** `loads 2025.xlsx` for the table Loads: 4,000 lines, the first six columns matched by name, Net and Unit skipped. */
export const loadsImport: ImportView = {
  id: 'imp1', appId: 'app1', state: 'uploaded', sourceVersion: 1,
  target: { kind: 'table', tableId: 't12', tableName: 'Loads', fields: [
    field('f_ticket', 'Ticket', 'text'), field('f_date', 'Date', 'date'),
    field('f_unit', 'Farm unit', 'link', { required: true, link: { tableName: 'Farm Units', by: [{ fieldId: null, name: BY_RECORD_NAME }, { fieldId: 'f_unit_name', name: 'Name' }] } }),
    field('f_truck', 'Truck', 'link', { required: true, link: { tableName: 'Trucks', by: [{ fieldId: null, name: BY_RECORD_NAME }] } }),
    field('f_gross', 'Gross', 'number'), field('f_tare', 'Tare', 'number'), field('f_notes', 'Notes', 'text'), field('f_paid', 'Paid', 'checkbox')],
  cannot: [{ name: 'Net', why: M.calculated }, { name: 'Ticket photo', why: M.files }] },
  source: { format: 'xlsx', fileName: 'loads 2025.xlsx', size: 412_337, sheets: ['Loads', 'Notes'], sheet: 0, firstLineNames: true, separator: null,
    columns: ['Ticket', 'Date', 'Farm Unit', 'Truck', 'Gross', 'Tare', 'Net', 'Unit'],
    sample: [['T-1001', '10/3/2025', 'North 40', 'Truck 1', '80140', '30020', '50120', ''],
      ['T-1002', '10/3/2025', 'South 80', 'Truck 2', '79260', '29880', '49380', ''],
      ['T-1003', '10/4/2025', 'North 40', 'Truck 1', '81020', '30010', '51010', '']],
    lines: 4000 },
  match: [...LOAD_FIELDS.map((fieldId, column) => ({ column, fieldId, by: null })), { column: 6, fieldId: null, by: null }, { column: 7, fieldId: null, by: null }],
  newTable: null, check: null, result: null, problemsKeptUntil: null,
};

/** `Deliveries 2025.csv` made a new table: 3 lines separated by commas, five columns with their guessed kinds. */
export const newImport: ImportView = {
  id: 'imp2', appId: 'app1', state: 'uploaded', sourceVersion: 1, target: { kind: 'new' },
  source: { format: 'csv', fileName: 'Deliveries 2025.csv', size: 160, sheets: [], sheet: 0, firstLineNames: true, separator: ',',
    columns: ['Ticket', 'Hauled', 'Crop', 'Tons', 'Paid'],
    sample: [['00123', '2025-10-03', 'Potatoes', '25.06', 'yes'], ['00124', '2025-10-03', 'Sweet corn', '15.69', 'no'], ['00125', '2025-10-04', 'Potatoes', '24.9', 'yes']],
    lines: 3 },
  match: null,
  newTable: { name: 'Deliveries 2025', fields: [
    { column: 0, skip: false, name: 'Ticket', kind: 'text' }, { column: 1, skip: false, name: 'Hauled', kind: 'date' }, { column: 2, skip: false, name: 'Crop', kind: 'choice' },
    { column: 3, skip: false, name: 'Tons', kind: 'number' }, { column: 4, skip: false, name: 'Paid', kind: 'checkbox' }] },
  check: null, result: null, problemsKeptUntil: null,
};

/** `loads 2025.xlsx` checked: 3,988 lines ready and 12 with problems, of which the first three are listed. */
export const checkedImport: ImportView = { ...loadsImport, state: 'checked', check: { ready: 3988, problemLines: 12, monthFirst: true, rounded: 3, automationCount: 0, automations: [], first: [
  { line: 17, column: 'Date', text: '13/45/2025', message: M.notDate },
  { line: 301, column: 'Farm Unit', text: 'North 4O', message: linkProblem(0, 'Farm Units') },
  { line: 302, column: 'Gross', text: null, message: 'This field is required' }] } };
/** The same, imported: 3,988 records added to Loads; its 12 lines with problems can be downloaded until the time the server gives. */
export const doneImport: ImportView = { ...checkedImport, state: 'imported', result: { added: 3988, tableId: 't12', tableName: 'Loads' }, problemsKeptUntil: '2026-12-09 14:05' };
/** The same, while its run is out: the server says it is importing. */
export const importingImport: ImportView = { ...checkedImport, state: 'importing' };
