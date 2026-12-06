import { Link } from 'react-router-dom';
import type { AttachmentValue } from '@shortline/shared';
import { filesCountText } from '@shortline/shared/files';
import { Thumb } from './AttachmentInput';

/** How many files a grid cell draws; the count says how many there are in all. */
const SHOWN = 2;

/**
 * An attachment field's files in a grid cell: the first two and how many there are. Nothing in it is changed here. With
 * `to` it is one link to the record's page, named `<label>: <count>`; without it (on a phone, where a tap on the row
 * opens the record) it has no link of its own. With no files it draws nothing.
 */
export function AttachmentCell({ files, to, label }: { files: AttachmentValue[]; to: string | null; label: string }) {
  if (files.length === 0) return null;
  const count = filesCountText(files.length);
  const content = (
    <>
      {files.slice(0, SHOWN).map((file) => <Thumb key={file.id} file={file} />)}
      <span className="grid-files-count">{count}</span>
    </>
  );
  if (to === null) return <span className="grid-files">{content}</span>;
  return <Link className="grid-files" to={to} aria-label={`${label}: ${count}`}>{content}</Link>;
}
