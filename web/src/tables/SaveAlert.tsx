import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { holdProps } from './hold';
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
 * as it arrives; one with such a message leaves focus to the page, which puts it on that input. When the alert is removed
 * while it holds focus (the save went through, or its reload did) and the page stays, focus goes to `landing`, the element
 * the page names for it (its status line, or its heading), rather than falling to the top of the page.
 */
export function SaveAlert({ offer, message, busy, onTryAgain, reload, landing }: {
  offer: SaveOffer;
  /** Shown in place of the offer's alert (a reload that failed). */
  message?: string | null;
  busy: boolean;
  onTryAgain(): void;
  reload?: ReloadAction | null;
  /** Where focus goes when this alert is removed while it holds focus; the page names it and makes it focusable. */
  landing: RefObject<HTMLElement | null>;
}) {
  const box = useRef<HTMLDivElement | null>(null);
  // While a reload is out its button is held (it keeps focus) and a press of either button does nothing.
  const [reloading, setReloading] = useState(false);
  const held = busy || reloading;
  // Set while the alert is going away holding focus; read once the page has drawn without it.
  const lostFocus = useRef(false);
  const attach = useCallback((el: HTMLDivElement | null) => {
    // React detaches a removed element's ref before taking the element out, so focus is still on it here.
    if (el === null && box.current?.contains(document.activeElement)) {
      lostFocus.current = true;
    }
    box.current = el;
  }, []);
  useEffect(() => {
    if (offer.alert !== null && Object.keys(offer.fields).length === 0 && box.current) bringIntoView(box.current);
  }, [offer]);
  const text = message ?? offer.alert;
  /** Only when focus really fell: a page that already put it somewhere (the first empty input) keeps it there. */
  const land = useCallback(() => {
    const target = landing.current;
    if (!lostFocus.current || !target?.isConnected) return;
    lostFocus.current = false;
    if (document.activeElement && document.activeElement !== document.body) return;
    if (document.querySelector('[aria-modal="true"]')) return;
    target.focus({ preventScroll: true });
  }, [landing]);
  useEffect(() => {
    if (text !== null) lostFocus.current = false;
    else land();
  }, [text, land]);
  // The page drew the alert's owner afresh (a reload that starts a new form) or left: focus goes only where the page stays.
  useEffect(() => () => queueMicrotask(land), [land]);
  async function runReload() {
    if (held || !reload) return;
    setReloading(true);
    try {
      await reload.run();
    } finally {
      setReloading(false);
    }
  }

  if (text === null) return null;
  return (
    <div ref={attach} role="alert" tabIndex={-1} className="form-alert grid-alert save-alert">
      <span>{text}</span>
      {offer.tryAgain ? <button type="button" className="tap" {...holdProps(held)} onClick={() => { if (!held) onTryAgain(); }}>Try again</button> : null}
      {reload ? <button type="button" className="tap" {...holdProps(held)} onClick={() => void runReload()}>{reload.label}</button> : null}
    </div>
  );
}
