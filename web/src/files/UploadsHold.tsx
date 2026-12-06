import { WAIT_FOR_UPLOADS, type Uploads } from './useUploads';

/**
 * Beside a page's Save: says why Save is held while an upload of the page is running, and is empty otherwise. It is there
 * from the start, so its text is announced when it appears.
 */
export function UploadsHold({ uploads }: { uploads: Uploads }) {
  return <p role="status" className="hint uploads-hold">{uploads.running ? WAIT_FOR_UPLOADS : ''}</p>;
}
