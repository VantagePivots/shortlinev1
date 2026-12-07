import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from 'react';
import { createPortal } from 'react-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { FileCounts } from '@shortline/shared';
import { attachedFilesText } from '@shortline/shared/files';
import { fetchFileCounts, fileCountsKey, forgetFileCounts } from '../files/api';
import { FormAlert } from '../ui';
import { holdProps } from './hold';
import { listNames } from './saveFailure';

const FOCUSABLE = 'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])';

interface ModalProps {
  title: string;
  role?: 'dialog' | 'alertdialog';
  onClose(): void;
  children: ReactNode;
}

/**
 * A small in-page dialog: Escape closes it, Tab stays inside it, and focus goes back to what opened it. It is drawn at
 * the end of the page, so a sticky grid cell that opens it cannot keep it under the cells after it.
 */
export function Modal({ title, role = 'dialog', onClose, children }: ModalProps) {
  const titleId = useId();
  const box = useRef<HTMLDivElement>(null);
  const [opener] = useState(() => document.activeElement);

  useEffect(() => {
    const el = box.current;
    if (el && !el.contains(document.activeElement)) el.focus();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, [opener]);

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key !== 'Tab' || !box.current) return;
    const items = Array.from(box.current.querySelectorAll<HTMLElement>(FOCUSABLE));
    const first = items[0];
    const last = items[items.length - 1];
    if (!first || !last) return;
    if (e.shiftKey && (document.activeElement === first || document.activeElement === box.current)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }

  return createPortal(
    <div className="modal-backdrop">
      <div ref={box} className="modal" role={role} aria-modal="true" aria-labelledby={titleId} tabIndex={-1} onKeyDown={onKeyDown}>
        <h2 id={titleId}>{title}</h2>
        {children}
      </div>
    </div>,
    document.body,
  );
}

interface ConfirmProps {
  /** The whole question, e.g. `Delete "Tractors"? This can't be undone.` */
  question: string;
  /**
   * For a question that waits for a count. While `waiting`, the dialog is titled `waitingTitle`, says the files are being
   * counted, and offers only Cancel. The question then takes over the same dialog, and the same status line, there all
   * along, changes to it, so it is announced (it is hidden from sight then, as the heading shows it).
   */
  counting?: { waiting: boolean; waitingTitle: string };
  busy?: boolean;
  error?: string | null;
  /** The button that goes ahead: `Delete` unless given. */
  confirmLabel?: string;
  /** When given, a status line is there from the first draw, and says this while `busy`. */
  busyText?: string;
  /** Changes with each failure, so the same words said again are a new alert. */
  errorKey?: number;
  /** A `Try again` under the alert (or alone), for a failure that a read (not the step itself) settles; held while that read is out. */
  retry?: { held: boolean; onRetry(): void };
  /** The button that goes ahead, for a caller that puts focus back on it. */
  confirmRef?: Ref<HTMLButtonElement>;
  onConfirm(): void;
  onCancel(): void;
}

/**
 * Asks before a delete (or another step that removes records). Focus starts on Cancel so a stray Enter never deletes.
 * While the delete is out, its button and Cancel are held rather than disabled (a press does nothing) and Escape does
 * nothing, so focus never leaves the dialog and the dialog stays until the answer: a refusal is seen in it, as a new alert
 * each time.
 */
export function ConfirmDialog({
  question, counting, busy = false, error = null, confirmLabel = 'Delete', busyText, errorKey, retry, confirmRef, onConfirm, onCancel,
}: ConfirmProps) {
  const waiting = counting?.waiting === true;
  return (
    <Modal title={waiting ? counting!.waitingTitle : question} role={waiting ? 'dialog' : 'alertdialog'} onClose={() => { if (!busy) onCancel(); }}>
      {counting ? <p role="status" className={waiting ? undefined : 'sr-only'}>{waiting ? 'Counting attached files...' : question}</p> : null}
      {busyText === undefined ? null : <p role="status" className="confirm-status">{busy ? busyText : ''}</p>}
      {waiting || busy ? null : <FormAlert key={errorKey} message={error} />}
      {retry && !waiting && !busy ? (
        <button type="button" className="confirm-retry" onClick={() => { if (!retry.held) retry.onRetry(); }} {...holdProps(retry.held)}>Try again</button>
      ) : null}
      <div className="actions">
        {waiting ? null : <button ref={confirmRef} type="button" className="danger" aria-disabled={busy || undefined} onClick={() => { if (!busy) onConfirm(); }}>{confirmLabel}</button>}
        <button type="button" autoFocus aria-disabled={busy || undefined} onClick={() => { if (!busy) onCancel(); }}>Cancel</button>
      </div>
    </Modal>
  );
}

interface ConfirmWithFilesProps extends Omit<ConfirmProps, 'question' | 'counting'> {
  /** The name of what is deleted: a field or a table. */
  name: string;
  /** The table whose files are counted. */
  tableId: string;
  /** How many of the table's files go with the delete. */
  filesOf(counts: FileCounts): number;
  /** The reports the delete takes it off, named in the question (`takenOffReports`). */
  reports?: readonly string[];
}

/**
 * Asks before deleting something that holds attached files, saying how many go with it. Each time it opens it first
 * drops every count of the table held so far (an answer kept from before, or one still on its way) and then counts
 * afresh, so an earlier answer is never shown. Until the answer only Cancel is offered; a count that cannot be had still
 * warns that files go with it.
 */
export function ConfirmWithFilesDialog({ name, tableId, filesOf, reports = [], ...rest }: ConfirmWithFilesProps) {
  const queryClient = useQueryClient();
  // The count is asked for only once the old ones are dropped. Dropping them in an effect, before any request of this
  // dialog's own, keeps a second pass of the effect (strict mode) from cancelling that request.
  const [cleared, setCleared] = useState(false);
  useEffect(() => {
    forgetFileCounts(queryClient, tableId);
    setCleared(true);
  }, [queryClient, tableId]);
  const counts = useQuery({ queryKey: fileCountsKey(tableId), queryFn: () => fetchFileCounts(tableId), enabled: cleared, gcTime: 0 });
  const waiting = !cleared || counts.isPending;
  const question = !waiting && counts.data ? deleteQuestion(name, filesOf(counts.data), reports) : deleteWithFilesQuestion(name, reports);
  return <ConfirmDialog {...rest} question={question} counting={{ waiting, waitingTitle: `Delete ${name}` }} />;
}

/** What a field delete does to the lists that show it: nothing to say when there are none. */
export function takenOffReports(names: readonly string[]): string {
  if (names.length === 0) return '';
  const quoted = names.map((n) => `"${n}"`);
  return names.length === 1 ? ` It is also taken off the report ${quoted[0]}.` : ` It is also taken off the reports ${listNames(quoted)}.`;
}

export const deleteQuestion = (name: string, files = 0, reports: readonly string[] = []) =>
  `Delete "${name}"${files > 0 ? ` and ${attachedFilesText(files)}` : ''}?${takenOffReports(reports)} This can't be undone.`;

/** The question when the attached files could not be counted. */
export const deleteWithFilesQuestion = (name: string, reports: readonly string[] = []) =>
  `Delete "${name}" and its attached files?${takenOffReports(reports)} This can't be undone.`;
