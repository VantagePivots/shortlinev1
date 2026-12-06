import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useQuery } from '@tanstack/react-query';
import type { FileCounts } from '@shortline/shared';
import { attachedFilesText } from '@shortline/shared/files';
import { fetchFileCounts, fileCountsKey } from '../files/api';
import { FormAlert } from '../ui';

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
   * Set while the question is not known yet: the dialog has this title, says the files are being counted, and offers
   * only Cancel. The question then takes over the same dialog, so focus stays in it and goes back to what opened it.
   */
  waitingTitle?: string | undefined;
  busy?: boolean;
  error?: string | null;
  onConfirm(): void;
  onCancel(): void;
}

/** Asks before a delete. Focus starts on Cancel so a stray Enter never deletes. */
export function ConfirmDialog({ question, waitingTitle, busy = false, error = null, onConfirm, onCancel }: ConfirmProps) {
  const waiting = waitingTitle !== undefined;
  return (
    <Modal title={waiting ? waitingTitle : question} role={waiting ? 'dialog' : 'alertdialog'} onClose={onCancel}>
      {waiting ? <p role="status">Counting attached files...</p> : <FormAlert message={error} />}
      <div className="actions">
        {waiting ? null : <button type="button" className="danger" disabled={busy} onClick={onConfirm}>Delete</button>}
        <button type="button" autoFocus onClick={onCancel}>Cancel</button>
      </div>
    </Modal>
  );
}

interface ConfirmWithFilesProps extends Omit<ConfirmProps, 'question' | 'waitingTitle'> {
  /** The name of what is deleted: a field or a table. */
  name: string;
  /** The table whose files are counted. */
  tableId: string;
  /** How many of the table's files go with the delete. */
  filesOf(counts: FileCounts): number;
}

/**
 * Asks before deleting something that holds attached files, saying how many go with it. The files are counted while the
 * question is open, and whatever opens it calls `forgetFileCounts` first, so an earlier answer is never shown. Until the
 * answer only Cancel is offered; a count that cannot be had still warns that files go with it.
 */
export function ConfirmWithFilesDialog({ name, tableId, filesOf, ...rest }: ConfirmWithFilesProps) {
  const counts = useQuery({ queryKey: fileCountsKey(tableId), queryFn: () => fetchFileCounts(tableId), gcTime: 0 });
  const question = counts.data ? deleteQuestion(name, filesOf(counts.data)) : deleteWithFilesQuestion(name);
  return <ConfirmDialog {...rest} question={question} waitingTitle={counts.isPending ? `Delete ${name}` : undefined} />;
}

export const deleteQuestion = (name: string, files = 0) =>
  files > 0 ? `Delete "${name}" and ${attachedFilesText(files)}? This can't be undone.` : `Delete "${name}"? This can't be undone.`;

/** The question when the attached files could not be counted. */
export const deleteWithFilesQuestion = (name: string) => `Delete "${name}" and its attached files? This can't be undone.`;
