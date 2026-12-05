import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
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
  busy?: boolean;
  error?: string | null;
  onConfirm(): void;
  onCancel(): void;
}

/** Asks before a delete. Focus starts on Cancel so a stray Enter never deletes. */
export function ConfirmDialog({ question, busy = false, error = null, onConfirm, onCancel }: ConfirmProps) {
  return (
    <Modal title={question} role="alertdialog" onClose={onCancel}>
      <FormAlert message={error} />
      <div className="actions">
        <button type="button" className="danger" disabled={busy} onClick={onConfirm}>Delete</button>
        <button type="button" autoFocus onClick={onCancel}>Cancel</button>
      </div>
    </Modal>
  );
}

export const deleteQuestion = (name: string) => `Delete "${name}"? This can't be undone.`;
