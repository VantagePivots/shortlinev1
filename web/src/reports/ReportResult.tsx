import { useId, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { FieldDef, ListGroupHead, ListResult, RecordDto, ReportBody, ReportResult, SummaryGroup, SummaryLine, SummaryResult, TableDef, TotalFn, TotalValue } from '@tabulary/shared';
import { FIELD_GONE_NAME } from '@tabulary/shared/filter';
import { REPORT_MESSAGES, TOTAL_NAMES } from '@tabulary/shared/reports';
import { usePhone } from '../usePhone';
import { HeadTick, RowTick, tickNames } from '../tables/Ticks';
import type { Selection } from '../tables/selection';
import { displayText, namesWithNumbers } from '../tables/values';
import { chartModel } from './chartModel';
import { ChartView } from './Charts';

const counted = new Intl.NumberFormat('en-US');
const count = (n: number) => counted.format(n);

/** The records on the page out of all that match: `1–100 of 2,340`; empty when no record is on the page. */
export function rangeText(result: ListResult): string {
  if (result.records.length === 0) return '';
  const first = (result.page - 1) * result.pageSize + 1;
  return `${count(first)}–${count(first + result.records.length - 1)} of ${count(result.total)}`;
}

const pageOf = (result: ListResult) => `${count(result.page)} of ${count(result.pages)}`;
/** Which page this is of how many: `Page 3 of 24`. */
export const pageText = (result: ListResult): string => `Page ${pageOf(result)}`;
/**
 * What a page of a list holds when it is not the whole report, for the paper a browser prints of it:
 * `Records 1–100 of 2,100, page 1 of 21. Use Print on the report to print every record.`, the last sentence only for
 * someone who may print (`printable`), who is offered Print. Empty when the page holds every record. The figures are
 * the server's, in the words of the range and page lines.
 */
export function listPartText(result: ListResult, printable: boolean): string {
  if (result.records.length === 0 || result.records.length >= result.total) return '';
  const part = `Records ${rangeText(result)}, page ${pageOf(result)}.`;
  return printable ? `${part} Use Print on the report to print every record.` : part;
}

/** A count of records in words: `1 record`, `2,340 records`. */
export const recordsText = (n: number) => `${count(n)} ${n === 1 ? 'record' : 'records'}`;
const groupName = (group: ListGroupHead) => (group.continued ? `${group.label} (continued)` : group.label);
/** A function's name, `Sum`; a function Tabulary does not know (a stored report never checked) is named as stored. */
const fnName = (fn: TotalFn): string => TOTAL_NAMES[fn] ?? String(fn);
/**
 * A summary's value or a list's total in words, the way every report names one: `Sum of Net weight`, with a field no
 * longer in the table named as gone.
 */
export const valueName = (value: { fieldId: string; fn: TotalFn }, table: TableDef): string =>
  `${fnName(value.fn)} of ${table.fields.find((f) => f.id === value.fieldId)?.name ?? FIELD_GONE_NAME}`;
/** A total as it arrived, with the name of what it is: `Sum 1250.7`, `Average —` when there was nothing to total. */
export const totalText = (total: TotalValue) => `${fnName(total.fn)} ${total.value ?? '—'}`;
/** A total with the field it totals: `Sum of Cost 1550.6`; `Average of Cost —` when there was nothing to total. */
export const totalWords = (total: TotalValue, table: TableDef): string => `${valueName(total, table)} ${total.value ?? '—'}`;
/** The address of a record of the report's table. */
export const recordPath = (table: TableDef, record: { id: string }): string => `/tables/${encodeURIComponent(table.id)}/records/${encodeURIComponent(record.id)}`;

/** A group of the page's records, or every record on the page when the report is not grouped. */
interface Part { group: ListGroupHead | null; records: RecordDto[] }

function partsOf(result: ListResult): Part[] {
  if (!result.groups) return [{ group: null, records: result.records }];
  return result.groups.map((group) => ({ group, records: result.records.slice(group.start, group.start + group.size) }));
}

/**
 * A list report's page of records, read-only: on a desktop one table, each group a block of it headed by its name and
 * count and closed by its totals, with the report's totals at the foot; on a phone each group a section of cards, one
 * card per record. Values are shown as the grid shows them and totals as the text they arrived as; a record opens its
 * record page. `name` names the table for a screen reader (the report's name where there is one).
 */
export function ListResultView({ table, result, name, selection }: { table: TableDef; result: ListResult; name?: string; selection?: Selection }) {
  const phone = usePhone();
  if (result.records.length === 0) return <p className="report-empty">{REPORT_MESSAGES.noRecords}</p>;
  const fields = result.columns.map((id) => table.fields.find((f) => f.id === id)).filter((f): f is FieldDef => f !== undefined);
  const names = namesWithNumbers(result.records);
  const nameOf = (record: RecordDto) => names.get(record.id) ?? record.label;
  const parts = partsOf(result);
  // Ticking: each record's box is named for it, and the header's box covers the records of this page.
  const ticks = selection ? { selection, shown: result.records.map((r) => r.id), names: tickNames(result.records) } : undefined;
  const view = { table, fields, nameOf, parts, totals: result.totals, ticks };
  return phone ? <ReportCards {...view} /> : <ReportTable {...view} name={name ?? table.name} />;
}

/** What a list needs to draw tick boxes: the selection, the ids of the records on the page in order, and each record's name for its box. */
interface Ticks { selection: Selection; shown: string[]; names: Map<string, string> }

interface ViewProps {
  table: TableDef;
  fields: FieldDef[];
  nameOf(record: RecordDto): string;
  parts: Part[];
  totals: TotalValue[];
  ticks?: Ticks | undefined;
}

function ReportTable({ table, fields, nameOf, parts, totals, name, ticks }: ViewProps & { name: string }) {
  const width = fields.length + 1 + (ticks ? 1 : 0);
  return (
    <div className="report-scroll">
      <table className="report-table">
        <caption className="sr-only">{name}</caption>
        <thead>
          <tr>
            {ticks ? <th scope="col" className="select-col"><HeadTick state={ticks.selection.stateOf(ticks.shown)} onToggle={() => ticks.selection.toggleAll(ticks.shown)} /></th> : null}
            <th scope="col" className="open-col">Open</th>
            {fields.map((f) => <th key={f.id} scope="col">{f.name}</th>)}
          </tr>
        </thead>
        {parts.map(({ group, records }, n) => (
          <tbody key={group ? `${n}:${String(group.value)}` : 'all'}>
            {group ? (
              <tr className="group-row">
                <th scope="rowgroup" colSpan={width}>
                  <span className="group-name">{groupName(group)}</span> <span className="group-count">{recordsText(group.count)}</span>
                </th>
              </tr>
            ) : null}
            {records.map((record) => (
              <tr key={record.id}>
                {ticks ? (
                  <td className="select-col">
                    <RowTick name={ticks.names.get(record.id) ?? record.id} checked={ticks.selection.has(record.id)} onToggle={(range) => ticks.selection.toggle(record.id, ticks.shown, range)} />
                  </td>
                ) : null}
                <td className="open-col">
                  <Link className="record-link" to={recordPath(table, record)} aria-label={`Open ${nameOf(record)}`}>Open</Link>
                </td>
                {fields.map((f) => <td key={f.id}>{displayText(record.values[f.id] ?? null, f)}</td>)}
              </tr>
            ))}
            {group && group.totals.length > 0 ? <TotalRow heading={`Total for ${group.label}`} fields={fields} totals={group.totals} ticked={ticks !== undefined} /> : null}
          </tbody>
        ))}
        {totals.length > 0 ? (
          <tfoot>
            <TotalRow heading="Total" fields={fields} totals={totals} ticked={ticks !== undefined} />
          </tfoot>
        ) : null}
      </table>
    </div>
  );
}

/**
 * A line of totals: its heading in the first cell, then each field's totals under that field's heading. On paper the
 * heading is a line of its own above it (hidden from a screen reader, which hears the heading cell on screen).
 */
function TotalRow({ heading, fields, totals, ticked = false }: { heading: string; fields: FieldDef[]; totals: TotalValue[]; ticked?: boolean }) {
  return (
    <>
      <tr className="print-row total-head-row" aria-hidden="true">
        <td colSpan={Math.max(1, fields.length)}>{heading}</td>
      </tr>
      <tr className="total-row">
        {ticked ? <td className="select-col" /> : null}
        <th scope="row" className="total-head">{heading}</th>
        {fields.map((f) => (
          <td key={f.id}>
            {totals.filter((t) => t.fieldId === f.id).map((t) => <div key={t.fn}>{totalText(t)}</div>)}
          </td>
        ))}
      </tr>
    </>
  );
}

function ReportCards({ table, fields, nameOf, parts, totals, ticks }: ViewProps) {
  const fieldName = (id: string) => table.fields.find((f) => f.id === id)?.name ?? FIELD_GONE_NAME;
  return (
    <div className="report-cards">
      {parts.map(({ group, records }, n) => {
        const cards = <RecordCards table={table} fields={fields} nameOf={nameOf} records={records} ticks={ticks} />;
        if (!group) return <div key="all">{cards}</div>;
        return (
          <GroupSection key={`${n}:${String(group.value)}`} heading={groupName(group)} count={recordsText(group.count)}
            totals={group.totals.map((t) => `${totalText(t)} of ${fieldName(t.fieldId)}`)}>
            {cards}
          </GroupSection>
        );
      })}
      {totals.length > 0 ? <GroupSection heading="Total" totals={totals.map((t) => `${totalText(t)} of ${fieldName(t.fieldId)}`)} /> : null}
    </div>
  );
}

/** A group on a phone: a section named by its heading, with its count and totals in one block above its cards. */
function GroupSection({ heading, count: countText, totals, children }: { heading: string; count?: string; totals: string[]; children?: ReactNode }) {
  const id = useId();
  return (
    <section className="report-group" aria-labelledby={id}>
      <div className="report-group-head">
        <h2 id={id}>{heading}</h2>
        {countText ? <p className="group-count">{countText}</p> : null}
        {totals.length > 0 ? <ul className="report-totals">{totals.map((t, n) => <li key={n}>{t}</li>)}</ul> : null}
      </div>
      {children}
    </section>
  );
}

function RecordCards({ table, fields, nameOf, records, ticks }: { table: TableDef; fields: FieldDef[]; nameOf(record: RecordDto): string; records: RecordDto[]; ticks?: Ticks | undefined }) {
  return (
    <ul className="record-cards">
      {records.map((record) => <RecordCard key={record.id} table={table} fields={fields} name={nameOf(record)} record={record} ticks={ticks} />)}
    </ul>
  );
}

/** One link per record: its name, then each field shown and its value, which a screen reader hears as the link's description. */
function RecordCard({ table, fields, name, record, ticks }: { table: TableDef; fields: FieldDef[]; name: string; record: RecordDto; ticks?: Ticks | undefined }) {
  const id = useId();
  return (
    <li className={ticks ? 'ticked-card' : undefined}>
      {ticks ? <RowTick name={ticks.names.get(record.id) ?? record.id} checked={ticks.selection.has(record.id)} onToggle={() => ticks.selection.toggle(record.id, ticks.shown)} /> : null}
      <Link className="record-card" to={recordPath(table, record)} aria-label={`Open ${name}`} aria-describedby={id}>
        <span className="record-card-name">{name}</span>
        <dl id={id}>
          {fields.map((f) => (
            <div key={f.id}>
              <dt>{f.name}</dt>
              <dd>{displayText(record.values[f.id] ?? null, f)}</dd>
            </div>
          ))}
        </dl>
      </Link>
    </li>
  );
}

/** A count as text with thousands separated by commas. */
export const countText = (n: number | string): string => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
/** A value as it arrived (nothing parsed or rounded); `—` for none. */
export const valueText = (v: string | null): string => v ?? '—';

/**
 * A summary report's result, read-only, as one table on every screen: each first-level group a line with its count and
 * values, its second-level groups after it (indented, and named for their group to a screen reader), the grand total
 * last. `groupNames` and `valueNames` are the headings, as the report as run names them. A result cut off by the group
 * limit says so after its last group: on screen and on paper with two groupings, on paper only with one (the page's
 * status line says it on screen). `name` names the table for a screen reader.
 */
export function SummaryResultView({ result, groupNames, valueNames, name }: { result: SummaryResult; groupNames: string[]; valueNames: string[]; name?: string }) {
  if (result.groups.length === 0) return <p className="report-empty">{REPORT_MESSAGES.noRecords}</p>;
  const width = valueNames.length + 2;
  const cells = (line: SummaryLine) => (
    <>
      <td>{countText(line.count)}</td>
      {valueNames.map((_, n) => <td key={n}>{valueText(line.values[n] ?? null)}</td>)}
    </>
  );
  const row = (group: SummaryGroup, parent: SummaryGroup | null, n: number) => (
    <tr key={n} className={parent ? 'level-2' : undefined}>
      <th scope="row" aria-label={parent ? `${group.label}, in ${parent.label}` : undefined}>{group.label}</th>
      {cells(group)}
    </tr>
  );
  return (
    <div className="report-scroll">
      <table className="report-table summary-table">
        {name ? <caption className="sr-only">{name}</caption> : null}
        <thead>
          <tr>
            <th scope="col">{groupNames.length > 0 ? groupNames.join(', then ') : 'Group'}</th>
            <th scope="col">Count</th>
            {valueNames.map((v, n) => <th key={n} scope="col">{v}</th>)}
          </tr>
        </thead>
        {result.groups.map((group, n) => (
          <tbody key={n}>
            {row(group, null, 0)}
            {(group.groups ?? []).map((inner, i) => row(inner, group, i + 1))}
            {/* With two groupings the last group says on screen and on paper that its groups are not all shown. With one,
                the page's status line says so on screen, and this line says it on paper. */}
            {result.truncated && n === result.groups.length - 1 ? (
              <tr className={group.groups !== null ? 'level-2 cut-off' : 'cut-off print-row'}><td colSpan={width}>{REPORT_MESSAGES.truncated}</td></tr>
            ) : null}
          </tbody>
        ))}
        <tfoot>
          <tr className="total-row">
            <th scope="row">Total</th>
            {cells(result.total)}
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

/**
 * A summary's headings as the report as run names them: its groupings' fields, then each value as `Sum of Net weight`. The
 * table and the chart of one result are named by the same words.
 */
export function summaryNames(body: ReportBody, table: TableDef): { groups: string[]; values: string[] } {
  if (body.kind !== 'summary') return { groups: [], values: [] };
  const fieldName = (id: string) => table.fields.find((f) => f.id === id)?.name ?? FIELD_GONE_NAME;
  return { groups: body.groups.map((g) => fieldName(g.fieldId)), values: body.values.map((v) => valueName(v, table)) };
}

/**
 * How many records the report holds and, for a list, each of its totals, in words: drawn near the top of a report so
 * they are read before its records. A summary's count is its grand total's. Nothing when the report holds no record.
 * `heading` words the count otherwise (a cut print's `All 2,100 records`).
 */
export function ReportTotals({ table, result, heading }: { table: TableDef; result: ReportResult; heading?: string }) {
  const records = result.kind === 'list' ? result.total : result.total.count;
  if (records === 0) return null;
  const totals = result.kind === 'list' ? result.totals : [];
  return (
    <div className="report-totals-block">
      <p className="report-count">{heading ?? recordsText(records)}</p>
      {totals.length > 0 ? (
        <ul className="report-totals" aria-label="Totals">
          {totals.map((t) => <li key={`${t.fieldId}:${t.fn}`}>{totalWords(t, table)}</li>)}
        </ul>
      ) : null}
    </div>
  );
}

/**
 * A report's result as its kind draws it; a summary's headings come from the report as run, and a summary with a chart
 * draws the chart above its table from the same result. `name` names the table and the chart for a screen reader (the
 * report's name; the table's when not given, as in the designer's preview). The chart decides for itself whether it is drawn narrow.
 */
export function ReportResultView({ table, body, result, name, selection }: { table: TableDef; body: ReportBody; result: ReportResult; name?: string; selection?: Selection }) {
  if (result.kind === 'list') return <ListResultView table={table} result={result} name={name} {...(selection ? { selection } : {})} />;
  const names = summaryNames(body, table);
  const shownName = name ?? table.name;
  const chart = body.kind === 'summary' ? body.chart : undefined;
  return (
    <>
      {chart ? <ChartView model={chartModel(result, chart, names)} name={shownName} /> : null}
      <SummaryResultView result={result} name={shownName} groupNames={names.groups} valueNames={names.values} />
    </>
  );
}
