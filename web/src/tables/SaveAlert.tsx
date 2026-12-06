import { useEffect, useRef } from 'react';
import type { SaveOffer } from './saveFailure';

/** A page's reload as offered after a failed save: its button text and what it does. */
export interface ReloadAction { label: string; run(): Promise<void> }

/**
 * Brings a message to the person: into the middle of the screen, and focus on it so it is read out. While a dialog is
 * over the page (a session that ended) focus stays in the dialog; the message is in view when it closes.
 */
export function bringIntoView(el: HTMLElement): void {
  if (typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'center' });
  if (!document.querySelector('[aria-modal="true"]')) el.focus({ preventScroll: true });
}

/**
 * The alert beside the buttons of a page that saves a whole record, after a failed save, with `Try again` and the page's
 * reload when the offer has them. A failure with no message under an input to go to is brought into view and focused
 * as it arrives; one with such a message leaves focus to the page, which puts it on that input.
 */
export function SaveAlert({ offer, message, busy, onTryAgain, reload }: {
  offer: SaveOffer;
  /** Shown in place of the offer's alert (a reload that failed). */
  message?: string | null;
  busy: boolean;
  onTryAgain(): void;
  reload?: ReloadAction | null;
}) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (offer.alert !== null && Object.keys(offer.fields).length === 0 && box.current) bringIntoView(box.current);
  }, [offer]);
  const text = message ?? offer.alert;
  if (text === null) return null;
  return (
    <div ref={box} role="alert" tabIndex={-1} className="form-alert grid-alert save-alert">
      <span>{text}</span>
      {offer.tryAgain ? <button type="button" className="tap" disabled={busy} onClick={onTryAgain}>Try again</button> : null}
      {reload ? <button type="button" className="tap" onClick={() => void reload.run()}>{reload.label}</button> : null}
    </div>
  );
}
