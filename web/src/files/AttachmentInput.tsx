import { useId, useRef, type ChangeEvent } from 'react';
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
      <div role="group" aria-label={label} aria-describedby={description || undefined} className="attachments">
        {value.length > 0 || mine.length > 0 ? (
          <ul className="file-list">
            {value.map((file) => (
              <li key={file.id} className="file-line">
                <a className="file-open" href={filePath(file.id)} target="_blank" rel="noopener" aria-label={`Open ${file.name}`}>
                  <Thumb file={file} />
                  <span className="file-name">{file.name}</span>
                </a>
                <span className="file-size">{formatBytes(file.size)}</span>
                <button type="button" aria-label={`Remove ${file.name}`} aria-disabled={unavailable}
                  onClick={press(() => onChange(value.filter((f) => f.id !== file.id)))}>Remove</button>
              </li>
            ))}
            {mine.map((item) => (
              <li key={item.key} className="file-line upload-line">
                <span className="file-name">{item.name}</span>
                {item.state === 'waiting' ? <span className="upload-status">Waiting to upload</span> : null}
                {item.state === 'sending' ? (
                  <span className="upload-status">
                    <progress aria-label={`Uploading ${item.name}`} max={item.total > 0 ? item.total : 1} value={item.total > 0 ? Math.min(item.sent, item.total) : 0} />
                    <span>{`${percent(item)}%`}</span>
                  </span>
                ) : null}
                {item.state === 'failed' ? <span className="upload-status field-error">{notUploaded(item.message ?? '')}</span> : null}
                {item.state === 'failed' ? (
                  <>
                    {item.canRetry ? (
                      <button type="button" aria-label={`Try again ${item.name}`} aria-disabled={unavailable} onClick={press(() => uploads.retry(item.key, room))}>Try again</button>
                    ) : null}
                    <button type="button" aria-label={`Remove ${item.name}`} aria-disabled={unavailable} onClick={press(() => uploads.remove(item.key))}>Remove</button>
                  </>
                ) : (
                  <button type="button" aria-label={`Cancel ${item.name}`} aria-disabled={unavailable} onClick={press(() => uploads.cancel(item.key))}>Cancel</button>
                )}
              </li>
            ))}
          </ul>
        ) : null}
        <div className="file-actions">
          <button type="button" aria-disabled={unavailable} onClick={press(() => filesInput.current?.click())}>Add files</button>
          {touch ? <button type="button" aria-disabled={unavailable} onClick={press(() => cameraInput.current?.click())}>Take photo</button> : null}
          {/* After the buttons, so `Add files` is the group's first control; hidden, as the buttons open them. */}
          <input ref={filesInput} type="file" hidden multiple accept={FILE_ACCEPT} aria-label={`Add files to ${label}`}
            onChange={picked} />
          {touch ? (
            <input ref={cameraInput} type="file" hidden accept="image/*" capture="environment" aria-label={`Take a photo for ${label}`} onChange={picked} />
          ) : null}
        </div>
      </div>
      {error ? <p id={errorId} className="field-error cell-error">{error}</p> : null}
    </div>
  );
}
