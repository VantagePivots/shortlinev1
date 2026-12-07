import { useId, useLayoutEffect, useRef, useState, type ChangeEvent, type FocusEvent } from 'react';
import type { AttachmentValue, FieldDef } from '@shortline/shared';
import { FILE_ACCEPT, FILE_KINDS, FILE_LIMITS, FILE_MARKS, fileExtension, fileKindOf, formatBytes } from '@shortline/shared/files';
import { filePath, thumbPath } from './api';
import { notUploaded, type UploadItem, type Uploads } from './useUploads';

export interface AttachmentInputProps {
  field: FieldDef;
  /** The group's name: the field's name. */
  label: string;
  /** The files the field holds: attached ones and uploaded ones not yet saved. */
  value: AttachmentValue[];
  /** The page's uploads; this field's are drawn after its files. */
  uploads: Uploads;
  error: string | undefined;
  /** Ids of what else describes the group (the field's `Required` mark), read before its message. */
  describedBy?: string;
  /** A save is out: every button says it is unavailable, keeping focus, and nothing changes. */
  readOnly?: boolean;
  /** Remove. */
  onChange(value: AttachmentValue[]): void;
}

/** True on a device with a touch screen, where a photo is usually taken there and then. */
export const isTouchDevice = (): boolean => typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0;

/** The word for a file's kind: from its stored type, else its name's extension. */
function markOf(file: AttachmentValue): string {
  const kind = fileKindOf(file.contentType) ?? FILE_KINDS.find((k) => k.extensions.includes(fileExtension(file.name)));
  return kind ? FILE_MARKS[kind.mark] : 'File';
}

/** The 72 px thumbnail, or the mark of the file's kind when it has none (a file without one is never asked for it). */
export function Thumb({ file }: { file: AttachmentValue }) {
  if (file.hasThumb) return <img className="file-thumb" src={thumbPath(file.id)} alt="" width={72} height={72} loading="lazy" />;
  return <span className="file-thumb file-mark">{markOf(file)}</span>;
}

/**
 * The files of an attachment field the reader may not change: each one opens, and nothing is added or removed. A field
 * with no files is not drawn here (the page shows it as an empty value).
 */
export function AttachmentFiles({ files, label }: { files: AttachmentValue[]; label: string }) {
  return (
    <div className="cell attachment-cell">
      <div role="group" aria-label={label} className="attachments">
        <ul className="file-list">
          {files.map((file) => (
            <li key={file.id} className="file-line">
              <a className="file-open" href={filePath(file.id)} target="_blank" rel="noopener" aria-label={`Open ${file.name}`}>
                <Thumb file={file} />
                <span className="file-name">{file.name}</span>
              </a>
              <span className="file-size">{formatBytes(file.size)}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/** What the announcement line says of one upload that failed. */
const failedLine = (item: UploadItem) => `${item.name} not uploaded. ${item.message ?? ''}`;
/** Several things said at once, each ended so they do not run together. */
const joined = (said: readonly string[]) => (said.length === 1 ? said[0]! : said.map((s) => (/[.!?]$/.test(s) ? s : `${s}.`)).join(' '));

const percent = (item: UploadItem) => (item.total > 0 ? Math.floor((Math.min(item.sent, item.total) / item.total) * 100) : 0);

/** The files of one attachment field, its uploads under way or failed, and the buttons that add more. */
export function AttachmentInput({ field, label, value, uploads, error, describedBy, readOnly = false, onChange }: AttachmentInputProps) {
  const errorId = `${useId()}-error`;
  const description = [describedBy, error ? errorId : undefined].filter(Boolean).join(' ');
  const filesInput = useRef<HTMLInputElement>(null);
  const cameraInput = useRef<HTMLInputElement>(null);
  const touch = isTouchDevice();
  const mine = uploads.items.filter((item) => item.fieldId === field.id);
  const room = FILE_LIMITS.maxFilesPerField - value.length - mine.filter((item) => item.state !== 'failed').length;
  const unavailable = readOnly ? true : undefined;
  const groupRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const addFiles = useRef<HTMLButtonElement>(null);
  // What was last said, numbered so that words repeating the last ones are drawn anew and announced again.
  const [said, setSaid] = useState({ text: '', n: 0 });
  const say = (text: string) => setSaid((last) => ({ text, n: last.n + 1 }));

  // The control of the group that has focus, and its line; null once focus has gone elsewhere.
  const focused = useRef<{ el: Element; line: string | null } | null>(null);
  // The lines and the field's uploads as last drawn, and the uploaded files already said to be uploaded.
  const lines = [...value.map((f) => `file:${f.id}`), ...mine.map((i) => `upload:${i.key}`)];
  const drawn = useRef<{ lines: string[]; uploads: Map<string, UploadItem> } | null>(null);
  const toldUploaded = useRef(new Set<string>());

  function focusIn(e: FocusEvent<HTMLDivElement>) {
    focused.current = { el: e.target, line: e.target.closest('li[data-line]')?.getAttribute('data-line') ?? null };
  }
  function focusOut(e: FocusEvent<HTMLDivElement>) {
    const left = e.target;
    if (e.relatedTarget instanceof Node && groupRef.current?.contains(e.relatedTarget)) return;
    // A control that leaves the page loses focus without anyone moving it; one still on the page was left on purpose.
    queueMicrotask(() => {
      if (left.isConnected && focused.current?.el === left) focused.current = null;
    });
  }

  useLayoutEffect(() => {
    const before = drawn.current;
    const now = { lines, uploads: new Map(mine.map((i) => [i.key, i])) };
    drawn.current = now;
    if (!before) return;

    // Focus on a control this drawing removed goes to the next line still shown, else to Add files; focus elsewhere stays.
    const had = focused.current;
    const active = document.activeElement;
    if (had && !had.el.isConnected && (!active || active === document.body)) {
      const from = had.line === null ? -1 : before.lines.indexOf(had.line);
      const next = from < 0 ? undefined : before.lines.slice(from).find((line) => lines.includes(line));
      const li = next ? [...(listRef.current?.children ?? [])].find((el) => el.getAttribute('data-line') === next) : undefined;
      (li?.querySelector('button') ?? addFiles.current)?.focus();
    }

    // What changed of this field's uploads since the last drawing: a file they handed on is in the list, once.
    const news: string[] = [];
    const handedOn = new Set(uploads.delivered(field.id));
    for (const file of value) {
      if (!handedOn.has(file.id) || toldUploaded.current.has(file.id)) continue;
      toldUploaded.current.add(file.id);
      news.push(`${file.name} uploaded`);
    }
    for (const item of mine) {
      const was = before.uploads.get(item.key);
      if (item.state === 'failed' && (was?.state !== 'failed' || was.message !== item.message)) news.push(failedLine(item));
    }
    if (news.length > 0) say(joined(news));
  });

  /** A press that drops a file or an upload from the list, said aloud. */
  const dropping = (name: string, act: () => void) => () => {
    if (readOnly) return;
    say(`${name} removed`);
    act();
  };
  /** A button's press, which does nothing while read-only. */
  const press = (act: () => void) => () => {
    if (!readOnly) act();
  };

  function picked(e: ChangeEvent<HTMLInputElement>) {
    const files = [...(e.currentTarget.files ?? [])];
    // Emptied so the same file can be picked again.
    e.currentTarget.value = '';
    if (!readOnly && files.length > 0) uploads.add(field.id, files, room);
  }

  return (
    <div className="cell attachment-cell">
      <div ref={groupRef} role="group" aria-label={label} aria-describedby={description || undefined} className="attachments"
        onFocus={focusIn} onBlur={focusOut}>
        {value.length > 0 || mine.length > 0 ? (
          <ul ref={listRef} className="file-list">
            {value.map((file) => (
              <li key={file.id} data-line={`file:${file.id}`} className="file-line">
                <a className="file-open" href={filePath(file.id)} target="_blank" rel="noopener" aria-label={`Open ${file.name}`}>
                  <Thumb file={file} />
                  <span className="file-name">{file.name}</span>
                </a>
                <span className="file-size">{formatBytes(file.size)}</span>
                <button type="button" aria-label={`Remove ${file.name}`} aria-disabled={unavailable}
                  onClick={dropping(file.name, () => onChange(value.filter((f) => f.id !== file.id)))}>Remove</button>
              </li>
            ))}
            {mine.map((item) => {
              const failed = item.state === 'failed';
              // One first button per line, kept while its word changes (Cancel, Try again, Remove), so focus stays on it.
              const [word, act] = !failed ? ['Cancel', dropping(item.name, () => uploads.cancel(item.key))] as const
                : item.canRetry ? ['Try again', press(() => uploads.retry(item.key, room))] as const
                  : ['Remove', dropping(item.name, () => uploads.remove(item.key))] as const;
              return (
                <li key={item.key} data-line={`upload:${item.key}`} className="file-line upload-line">
                  <span className="file-name">{item.name}</span>
                  {item.state === 'waiting' ? <span className="upload-status">Waiting to upload</span> : null}
                  {item.state === 'sending' ? (
                    <span className="upload-status">
                      <progress aria-label={`Uploading ${item.name}`} max={item.total > 0 ? item.total : 1} value={item.total > 0 ? Math.min(item.sent, item.total) : 0} />
                      <span>{`${percent(item)}%`}</span>
                    </span>
                  ) : null}
                  {failed ? <span className="upload-status field-error">{notUploaded(item.message ?? '')}</span> : null}
                  <button type="button" aria-label={`${word} ${item.name}`} aria-disabled={unavailable} onClick={act}>{word}</button>
                  {failed && item.canRetry ? (
                    <button type="button" aria-label={`Remove ${item.name}`} aria-disabled={unavailable}
                      onClick={dropping(item.name, () => uploads.remove(item.key))}>Remove</button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : null}
        <div className="file-actions">
          <button ref={addFiles} type="button" aria-disabled={unavailable} onClick={press(() => filesInput.current?.click())}>Add files</button>
          {touch ? <button type="button" aria-disabled={unavailable} onClick={press(() => cameraInput.current?.click())}>Take photo</button> : null}
          {/* After the buttons, so `Add files` is the group's first control; hidden, as the buttons open them. */}
          <input ref={filesInput} type="file" hidden multiple accept={FILE_ACCEPT} aria-label={`Add files to ${label}`}
            onChange={picked} />
          {touch ? (
            <input ref={cameraInput} type="file" hidden accept="image/*" capture="environment" aria-label={`Take a photo for ${label}`} onChange={picked} />
          ) : null}
        </div>
      </div>
      {/* Says what happened to a file of this field; empty until something does. */}
      <p role="status" className="sr-only">{said.text ? <span key={said.n}>{said.text}</span> : null}</p>
      {error ? <p id={errorId} className="field-error cell-error">{error}</p> : null}
    </div>
  );
}
