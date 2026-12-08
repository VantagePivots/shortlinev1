import { StrictMode, useState } from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AttachmentValue } from '@shortline/shared';
import { ROLE_MESSAGES } from '@shortline/shared/roles';
import { ApiFailure } from '../api/client';
import { field } from '../tables/fixtures';
import { AttachmentInput } from './AttachmentInput';
import { fileValue, gateSends, picked, type Send } from './fakeSends';
import { prepareUpload, type Prepared } from './prepare';
import { useUploads, withUploadedFile } from './useUploads';

vi.mock('./transport', async (original) => ({ ...(await original<typeof import('./transport')>()), sendFile: vi.fn() }));
// Preparing is the real one unless a test holds it.
vi.mock('./prepare', async (original) => {
  const real = await original<typeof import('./prepare')>();
  return { ...real, prepareUpload: vi.fn(real.prepareUpload) };
});

let sends: Send[];
beforeEach(() => { sends = gateSends(); });

const photos = field('f_photos', 't1', 'Photos', 'attachment', null, 2);
const BUSY = 'Too many uploads at once. Try again in a moment.';

function Field({ start = [], readOnly = false }: { start?: AttachmentValue[]; readOnly?: boolean }) {
  const [value, setValue] = useState(start);
  // As the pages add a finished file: through withUploadedFile, in pick order.
  const uploads = useUploads('t1', (fieldId, file, laterIds) =>
    setValue((list) => withUploadedFile(fieldId, file, laterIds)({ [fieldId]: list })[fieldId] as AttachmentValue[]));
  return (
    <>
      <AttachmentInput field={photos} label="Photos" value={value} uploads={uploads} error={undefined} readOnly={readOnly} onChange={setValue} />
      <output aria-label="Running">{String(uploads.running)}</output>
      <button type="button" onClick={uploads.clear}>Next entry</button>
    </>
  );
}
const group = () => screen.getByRole('group', { name: 'Photos' });
const pick = (user: ReturnType<typeof userEvent.setup>, ...files: File[]) => user.upload(screen.getByLabelText('Add files to Photos'), files);
/** The names of the files listed as attached or uploaded, in order. */
const listed = () => within(group()).queryAllByRole('link').map((a) => a.getAttribute('aria-label'));

test('picked files upload two at a time, show their progress, and join the list as each finishes, in pick order', async () => {
  render(<Field />);
  const user = userEvent.setup();
  await pick(user, picked('a.jpg'), picked('b.jpg'), picked('c.pdf', 'application/pdf'));
  await vi.waitFor(() => expect(sends).toHaveLength(2));
  expect(sends.map((s) => [s.path, s.file.name])).toEqual([['/api/tables/t1/fields/f_photos/files', 'a.jpg'], ['/api/tables/t1/fields/f_photos/files', 'b.jpg']]);
  expect(within(group()).getByText('Waiting to upload')).toBeInTheDocument();
  expect(screen.getByLabelText('Running')).toHaveTextContent('true');
  sends[0]!.progress(900, 2000);
  const bar = await within(group()).findByRole('progressbar', { name: 'Uploading a.jpg' });
  await vi.waitFor(() => expect(bar).toHaveAttribute('value', '900'));
  expect(within(group()).getByText('45%')).toBeInTheDocument();
  sends[0]!.finish(fileValue(1, { name: 'a.jpg' }));
  await vi.waitFor(() => expect(sends).toHaveLength(3));
  expect(sends[2]!.file.name).toBe('c.pdf');
  expect(listed()).toEqual(['Open a.jpg']);
  sends[1]!.finish(fileValue(2, { name: 'b.jpg', hasThumb: false }));
  sends[2]!.finish(fileValue(3, { name: 'c.pdf', contentType: 'application/pdf', hasThumb: false, size: 2_516_582 }));
  await vi.waitFor(() => expect(listed()).toEqual(['Open a.jpg', 'Open b.jpg', 'Open c.pdf']));
  expect(screen.getByLabelText('Running')).toHaveTextContent('false');
  // A file with a thumbnail shows it; one without shows what kind it is; each opens in a new tab and says its size.
  const first = within(group()).getByRole('link', { name: 'Open a.jpg' });
  expect([first.getAttribute('href'), first.getAttribute('target'), first.getAttribute('rel'), first.querySelector('img')?.getAttribute('src')])
    .toEqual(['/api/files/file1', '_blank', 'noopener', '/api/files/file1/thumb']);
  for (const name of ['Open b.jpg', 'Open c.pdf']) expect(within(group()).getByRole('link', { name }).querySelector('img')).toBeNull();
  expect(within(group()).getByRole('link', { name: 'Open b.jpg' })).toHaveTextContent('Photo');
  expect(within(group()).getByRole('link', { name: 'Open c.pdf' })).toHaveTextContent('PDF');
  expect(group()).toHaveTextContent('2.4 MB');
});

test('a failed upload stays in the list and Try again sends the same file', async () => {
  render(<Field start={[fileValue(9, { name: 'kept.jpg' })]} />);
  const user = userEvent.setup();
  const photo = picked('ticket.jpg', 'image/jpeg', 20 * 1024);
  await pick(user, photo);
  await vi.waitFor(() => expect(sends).toHaveLength(1));
  sends[0]!.progress(19_456, 20_480);
  expect(await within(group()).findByText('95%')).toBeInTheDocument();
  sends[0]!.fail(new ApiFailure('invalid', "Can't reach Shortline. Check your connection and try again."));
  expect(await within(group()).findByText("Not uploaded. Can't reach Shortline. Check your connection and try again.")).toBeInTheDocument();
  expect(screen.getByLabelText('Running')).toHaveTextContent('false');
  expect(listed()).toEqual(['Open kept.jpg']);
  await user.click(within(group()).getByRole('button', { name: 'Try again ticket.jpg' }));
  await vi.waitFor(() => expect(sends).toHaveLength(2));
  expect(sends[1]!.file).toBe(sends[0]!.file);
  expect(within(group()).queryByText(/Not uploaded/)).not.toBeInTheDocument();
  sends[1]!.finish(fileValue(1, { name: 'ticket.jpg' }));
  await vi.waitFor(() => expect(listed()).toEqual(['Open kept.jpg', 'Open ticket.jpg']));
  expect(sends).toHaveLength(2);
});

test('a busy answer and a session that ended can be tried again; a refusal the server would repeat offers only Remove', async () => {
  render(<Field />);
  const user = userEvent.setup();
  await pick(user, picked('a.jpg'), picked('b.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(2));
  sends[0]!.fail(new ApiFailure('busy', BUSY, undefined, 503));
  sends[1]!.fail(new ApiFailure('unauthenticated', 'Sign in to continue', undefined, 401));
  expect(await within(group()).findByText(`Not uploaded. ${BUSY}`)).toBeInTheDocument();
  expect(await within(group()).findByText('Not uploaded. Your session ended. Sign in, then try again.')).toBeInTheDocument();
  expect(within(group()).getByRole('button', { name: 'Try again a.jpg' })).toBeInTheDocument();
  expect(within(group()).getByRole('button', { name: 'Try again b.jpg' })).toBeInTheDocument();
  await user.click(within(group()).getByRole('button', { name: 'Remove a.jpg' }));
  await user.click(within(group()).getByRole('button', { name: 'Remove b.jpg' }));
  expect(within(group()).queryByText(/Not uploaded/)).not.toBeInTheDocument();
  await pick(user, picked('c.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(3));
  sends[2]!.fail(new ApiFailure('invalid', "That kind of file can't be attached", undefined, 422));
  expect(await within(group()).findByText("Not uploaded. That kind of file can't be attached")).toBeInTheDocument();
  expect(within(group()).queryByRole('button', { name: 'Try again c.jpg' })).not.toBeInTheDocument();
  expect(within(group()).getByRole('button', { name: 'Remove c.jpg' })).toBeInTheDocument();
});

test('Cancel stops an upload and drops it, and the next one waiting starts', async () => {
  render(<Field />);
  const user = userEvent.setup();
  await pick(user, picked('a.jpg'), picked('b.jpg'), picked('c.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(2));
  await user.click(within(group()).getByRole('button', { name: 'Cancel a.jpg' }));
  expect(sends[0]!.signal.aborted).toBe(true);
  expect(within(group()).queryByText('a.jpg')).not.toBeInTheDocument();
  await vi.waitFor(() => expect(sends).toHaveLength(3));
  await user.click(within(group()).getByRole('button', { name: 'Cancel c.jpg' }));
  sends[1]!.finish(fileValue(2, { name: 'b.jpg' }));
  await vi.waitFor(() => expect(listed()).toEqual(['Open b.jpg']));
  expect(screen.getByLabelText('Running')).toHaveTextContent('false');
});

test('a kind that cannot be attached, a file over 25 MB and a file past the twentieth are refused without being sent', async () => {
  const nineteen = Array.from({ length: 19 }, (_, i) => fileValue(i + 1));
  render(<Field start={nineteen} />);
  const user = userEvent.setup({ applyAccept: false });
  await pick(user, picked('setup.exe', 'application/octet-stream'));
  expect(await within(group()).findByText("Not uploaded. That kind of file can't be attached")).toBeInTheDocument();
  await pick(user, picked('survey.pdf', 'application/pdf', 26_214_401));
  expect(await within(group()).findByText('Not uploaded. That file is larger than 25 MB')).toBeInTheDocument();
  expect(sends).toHaveLength(0);
  for (const name of ['setup.exe', 'survey.pdf']) {
    expect(within(group()).queryByRole('button', { name: `Try again ${name}` })).not.toBeInTheDocument();
    await user.click(within(group()).getByRole('button', { name: `Remove ${name}` }));
  }
  await pick(user, picked('twentieth.jpg'), picked('one-too-many.jpg'));
  expect(await within(group()).findByText('Not uploaded. A field can hold up to 20 files')).toBeInTheDocument();
  await vi.waitFor(() => expect(sends).toHaveLength(1));
  expect(sends[0]!.file.name).toBe('twentieth.jpg');
});

test('Remove takes a file off the list; while a save is out nothing changes; a new entry starts with no uploads', async () => {
  const start = [fileValue(1), fileValue(2)];
  const { rerender } = render(<Field start={start} />);
  const user = userEvent.setup();
  await user.click(within(group()).getByRole('button', { name: 'Remove photo1.jpg' }));
  expect(listed()).toEqual(['Open photo2.jpg']);
  await pick(user, picked('late.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(1));
  sends[0]!.fail(new ApiFailure('busy', BUSY, undefined, 503));
  await within(group()).findByText(`Not uploaded. ${BUSY}`);
  rerender(<Field start={start} readOnly />);
  for (const name of ['Remove photo2.jpg', 'Try again late.jpg', 'Remove late.jpg', 'Add files']) {
    const button = within(group()).getByRole('button', { name });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    await user.click(button);
  }
  await pick(user, picked('ignored.jpg'));
  expect(listed()).toEqual(['Open photo2.jpg']);
  expect(within(group()).getByText(`Not uploaded. ${BUSY}`)).toBeInTheDocument();
  expect(sends).toHaveLength(1);
  rerender(<Field start={start} />);
  await user.click(screen.getByRole('button', { name: 'Next entry' }));
  expect(within(group()).queryByText(/Not uploaded/)).not.toBeInTheDocument();
});

test('Take photo is offered on a touch device, and asks for the camera', async () => {
  const had = Object.getOwnPropertyDescriptor(navigator, 'maxTouchPoints');
  render(<Field />);
  expect(within(group()).getByRole('button', { name: 'Add files' })).toBeInTheDocument();
  expect(within(group()).queryByRole('button', { name: 'Take photo' })).not.toBeInTheDocument();
  expect(screen.getByLabelText('Add files to Photos')).toHaveAttribute('multiple');
  Object.defineProperty(navigator, 'maxTouchPoints', { value: 5, configurable: true });
  try {
    render(<Field />);
    expect(screen.getByRole('button', { name: 'Take photo' })).toBeInTheDocument();
    const camera = screen.getByLabelText('Take a photo for Photos');
    expect([camera.getAttribute('accept'), camera.getAttribute('capture')]).toEqual(['image/*', 'environment']);
    await userEvent.setup().upload(camera, picked('IMG_0042.jpg'));
    await vi.waitFor(() => expect(sends).toHaveLength(1));
    expect(sends[0]!.file.name).toBe('IMG_0042.jpg');
  } finally {
    if (had) Object.defineProperty(navigator, 'maxTouchPoints', had);
    else delete (navigator as { maxTouchPoints?: number }).maxTouchPoints;
  }
});

/** A field whose page hands finished uploads to `heard`, as given on each render. */
function Heard({ heard, readOnly = false }: { heard: (fieldId: string, file: AttachmentValue, laterIds: readonly string[]) => void; readOnly?: boolean }) {
  const [value, setValue] = useState<AttachmentValue[]>([]);
  const uploads = useUploads('t1', (fieldId, file, laterIds) => {
    heard(fieldId, file, laterIds);
    setValue((list) => withUploadedFile(fieldId, file, laterIds)({ [fieldId]: list })[fieldId] as AttachmentValue[]);
  });
  return (
    <>
      <AttachmentInput field={photos} label="Photos" value={value} uploads={uploads} error={undefined} readOnly={readOnly} onChange={setValue} />
      <button type="button" onClick={uploads.clear}>Next entry</button>
    </>
  );
}

test('under strict mode each file is sent once; leaving the page stops its uploads and hands nothing on', async () => {
  const heard = vi.fn();
  const { unmount } = render(<StrictMode><Heard heard={heard} /></StrictMode>);
  const user = userEvent.setup();
  await pick(user, picked('a.jpg'), picked('b.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(2));
  sends[0]!.finish(fileValue(1, { name: 'a.jpg' }));
  await vi.waitFor(() => expect(listed()).toEqual(['Open a.jpg']));
  expect(heard).toHaveBeenCalledTimes(1);
  unmount();
  expect(sends[1]!.signal.aborted).toBe(true);
  sends[1]!.finish(fileValue(2, { name: 'b.jpg' }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(heard).toHaveBeenCalledTimes(1);
  expect(sends).toHaveLength(2);
});

test('the page\'s latest handler is the one called, and nothing is handed on after a new entry starts', async () => {
  const first = vi.fn();
  const latest = vi.fn();
  const { rerender } = render(<Heard heard={first} />);
  const user = userEvent.setup();
  await pick(user, picked('a.jpg'), picked('b.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(2));
  rerender(<Heard heard={latest} />);
  sends[0]!.finish(fileValue(1, { name: 'a.jpg' }));
  await vi.waitFor(() => expect(latest).toHaveBeenCalledWith('f_photos', fileValue(1, { name: 'a.jpg' }), []));
  expect(first).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Next entry' }));
  expect(sends[1]!.signal.aborted).toBe(true);
  sends[1]!.finish(fileValue(2, { name: 'b.jpg' }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(latest).toHaveBeenCalledTimes(1);
  expect(within(group()).queryByText('b.jpg')).not.toBeInTheDocument();
});

test('no more than two are sent at once, a failure frees its slot, and a finish and a pick together still keep to two', async () => {
  render(<Field />);
  const user = userEvent.setup();
  await pick(user, picked('a.jpg'), picked('b.jpg'), picked('c.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(2));
  sends[0]!.fail(new ApiFailure('busy', BUSY, undefined, 503));
  await vi.waitFor(() => expect(sends).toHaveLength(3));
  sends[1]!.finish(fileValue(2, { name: 'b.jpg' }));
  await pick(user, picked('d.jpg'), picked('e.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(4));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(sends.map((s) => s.file.name)).toEqual(['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg']);
  expect(within(group()).getAllByRole('progressbar')).toHaveLength(2);
  expect(within(group()).getByText('Waiting to upload')).toBeInTheDocument();
});

test('the same file picked twice is two uploads, and the room counts uploads still under way', async () => {
  const eighteen = Array.from({ length: 18 }, (_, i) => fileValue(i + 1));
  render(<Field start={eighteen} />);
  const user = userEvent.setup();
  const photo = picked('same.jpg');
  await pick(user, photo);
  expect((screen.getByLabelText('Add files to Photos') as HTMLInputElement).value).toBe('');
  await pick(user, photo);
  await vi.waitFor(() => expect(sends).toHaveLength(2));
  expect(sends.map((s) => s.file)).toEqual([photo, photo]);
  await pick(user, picked('twenty-first.jpg'));
  expect(await within(group()).findByText('Not uploaded. A field can hold up to 20 files')).toBeInTheDocument();
  expect(sends).toHaveLength(2);
});

test('pictures are prepared one at a time, in their turn, and one cancelled while waiting to be prepared is never sent', async () => {
  const held: { file: File; done(p: Prepared): void }[] = [];
  vi.mocked(prepareUpload).mockImplementation((file) => new Promise<Prepared>((resolve) => { held.push({ file, done: resolve }); }));
  try {
    render(<Field />);
    const user = userEvent.setup();
    await pick(user, picked('a.jpg'), picked('b.jpg'), picked('c.jpg'));
    await vi.waitFor(() => expect(held).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(held).toHaveLength(1);
    await user.click(within(group()).getByRole('button', { name: 'Cancel b.jpg' }));
    held[0]!.done({ file: held[0]!.file, thumb: null });
    await vi.waitFor(() => expect(held).toHaveLength(2));
    expect(held.map((h) => h.file.name)).toEqual(['a.jpg', 'c.jpg']);
    held[1]!.done({ file: held[1]!.file, thumb: null });
    await vi.waitFor(() => expect(sends.map((s) => s.file.name)).toEqual(['a.jpg', 'c.jpg']));
  } finally {
    const real = await vi.importActual<typeof import('./prepare')>('./prepare');
    vi.mocked(prepareUpload).mockImplementation(real.prepareUpload);
  }
});

test('while read-only, an upload already under way still finishes into the field', async () => {
  const heard = vi.fn();
  const { rerender } = render(<Heard heard={heard} />);
  const user = userEvent.setup();
  await pick(user, picked('a.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(1));
  rerender(<Heard heard={heard} readOnly />);
  expect(within(group()).getByRole('button', { name: 'Cancel a.jpg' })).toHaveAttribute('aria-disabled', 'true');
  await user.click(within(group()).getByRole('button', { name: 'Cancel a.jpg' }));
  expect(sends[0]!.signal.aborted).toBe(false);
  sends[0]!.finish(fileValue(1, { name: 'a.jpg' }));
  await vi.waitFor(() => expect(listed()).toEqual(['Open a.jpg']));
});

test('the group is described by what the page gives, such as its Required mark, and then by its message', () => {
  function Described({ error }: { error: string | undefined }) {
    const uploads = useUploads('t1', () => undefined);
    return (
      <>
        <span id="photos-required">Required</span>
        <AttachmentInput field={photos} label="Photos" value={[]} uploads={uploads} error={error} describedBy="photos-required" onChange={() => undefined} />
      </>
    );
  }
  const { rerender } = render(<Described error={undefined} />);
  expect(group()).toHaveAccessibleDescription('Required');
  rerender(<Described error="This field is required" />);
  expect(group()).toHaveAccessibleDescription('Required This field is required');
});

test('Try again cannot take a field past twenty files: with no room left the upload is refused and offers only Remove', async () => {
  const nineteen = Array.from({ length: 19 }, (_, i) => fileValue(i + 1));
  render(<Field start={nineteen} />);
  const user = userEvent.setup();
  await pick(user, picked('x.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(1));
  sends[0]!.fail(new ApiFailure('busy', BUSY, undefined, 503));
  await within(group()).findByText(`Not uploaded. ${BUSY}`);
  await pick(user, picked('y.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(2));
  sends[1]!.finish(fileValue(20, { name: 'y.jpg' }));
  await vi.waitFor(() => expect(listed()).toHaveLength(20));
  await user.click(within(group()).getByRole('button', { name: 'Try again x.jpg' }));
  expect(await within(group()).findByText('Not uploaded. A field can hold up to 20 files')).toBeInTheDocument();
  expect(within(group()).queryByRole('button', { name: 'Try again x.jpg' })).not.toBeInTheDocument();
  expect(within(group()).getByRole('button', { name: 'Remove x.jpg' })).toBeInTheDocument();
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(sends).toHaveLength(2);
  expect(listed()).toHaveLength(20);
  // With room again, a retry sends the same prepared file once.
  await user.click(within(group()).getByRole('button', { name: 'Remove photo1.jpg' }));
  await user.click(within(group()).getByRole('button', { name: 'Remove x.jpg' }));
  await pick(user, picked('z.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(3));
  sends[2]!.fail(new ApiFailure('busy', BUSY, undefined, 503));
  await within(group()).findByText(`Not uploaded. ${BUSY}`);
  await user.click(within(group()).getByRole('button', { name: 'Try again z.jpg' }));
  await vi.waitFor(() => expect(sends).toHaveLength(4));
  expect(sends[3]!.file).toBe(sends[2]!.file);
  sends[3]!.finish(fileValue(21, { name: 'z.jpg' }));
  await vi.waitFor(() => expect(listed()).toHaveLength(20));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(sends).toHaveLength(4);
});

test('a failure that may go through again keeps the prepared file, so Try again sends it without preparing again', async () => {
  vi.mocked(prepareUpload).mockClear();
  render(<Field />);
  const user = userEvent.setup();
  await pick(user, picked('ticket.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(1));
  sends[0]!.fail(new ApiFailure('busy', BUSY, undefined, 503));
  await user.click(await within(group()).findByRole('button', { name: 'Try again ticket.jpg' }));
  await vi.waitFor(() => expect(sends).toHaveLength(2));
  expect(sends[1]!.file).toBe(sends[0]!.file);
  expect(prepareUpload).toHaveBeenCalledTimes(1);
});

/** The input's own announcement line. */
const announced = () => group().closest('.attachment-cell')!.querySelector('p[role="status"]')!;
/** Focus is on a button of the group. */
const focusInGroup = () => {
  const active = document.activeElement;
  expect(active?.tagName).toBe('BUTTON');
  expect(group().contains(active)).toBe(true);
};

test('Remove of a held file moves focus to the next file\'s Remove, and from the last to Add files', async () => {
  render(<Field start={[fileValue(1), fileValue(2)]} />);
  const user = userEvent.setup();
  await user.click(within(group()).getByRole('button', { name: 'Remove photo1.jpg' }));
  expect(document.activeElement).toBe(within(group()).getByRole('button', { name: 'Remove photo2.jpg' }));
  await user.keyboard('{Enter}');
  expect(listed()).toEqual([]);
  expect(document.activeElement).toBe(within(group()).getByRole('button', { name: 'Add files' }));
});

test('Cancel, Try again and Remove of an upload keep focus inside the group', async () => {
  render(<Field />);
  const user = userEvent.setup();
  await pick(user, picked('a.jpg'), picked('b.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(2));
  await user.click(within(group()).getByRole('button', { name: 'Cancel a.jpg' }));
  expect(document.activeElement).toBe(within(group()).getByRole('button', { name: 'Cancel b.jpg' }));
  sends[1]!.fail(new ApiFailure('busy', BUSY, undefined, 503));
  const again = await within(group()).findByRole('button', { name: 'Try again b.jpg' });
  // The line's first button is the same node throughout: Cancel became Try again and becomes Cancel again.
  expect(document.activeElement).toBe(again);
  await user.keyboard('{Enter}');
  await vi.waitFor(() => expect(sends).toHaveLength(3));
  expect(document.activeElement).toBe(again);
  expect(again).toHaveAccessibleName('Cancel b.jpg');
  sends[2]!.fail(new ApiFailure('busy', BUSY, undefined, 503));
  await within(group()).findByRole('button', { name: 'Try again b.jpg' });
  await user.click(within(group()).getByRole('button', { name: 'Remove b.jpg' }));
  expect(within(group()).queryByText('b.jpg')).not.toBeInTheDocument();
  expect(document.activeElement).toBe(within(group()).getByRole('button', { name: 'Add files' }));
});

test('an upload that finishes or fails with focus on its Cancel leaves focus inside the group, read-only too', async () => {
  const heard = vi.fn();
  const { rerender } = render(<Heard heard={heard} />);
  const user = userEvent.setup();
  await pick(user, picked('a.jpg'), picked('b.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(2));
  within(group()).getByRole('button', { name: 'Cancel a.jpg' }).focus();
  sends[0]!.finish(fileValue(1, { name: 'a.jpg' }));
  await vi.waitFor(() => expect(listed()).toEqual(['Open a.jpg']));
  focusInGroup();
  rerender(<Heard heard={heard} readOnly />);
  within(group()).getByRole('button', { name: 'Cancel b.jpg' }).focus();
  sends[1]!.fail(new ApiFailure('invalid', "That kind of file can't be attached", undefined, 422));
  await within(group()).findByText("Not uploaded. That kind of file can't be attached");
  expect(document.activeElement).toBe(within(group()).getByRole('button', { name: 'Remove b.jpg' }));
});

test('an upload that finishes while focus is outside the group leaves focus where it was', async () => {
  render(<Field />);
  const user = userEvent.setup();
  await pick(user, picked('a.jpg'), picked('b.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(2));
  const elsewhere = screen.getByRole('button', { name: 'Next entry' });
  elsewhere.focus();
  sends[0]!.finish(fileValue(1, { name: 'a.jpg' }));
  await vi.waitFor(() => expect(listed()).toEqual(['Open a.jpg']));
  expect(document.activeElement).toBe(elsewhere);
  // Focus that was in the group and left it, to nowhere, is not pulled back by a later finish.
  within(group()).getByRole('button', { name: 'Cancel b.jpg' }).focus();
  (document.activeElement as HTMLElement).blur();
  await Promise.resolve();
  sends[1]!.finish(fileValue(2, { name: 'b.jpg' }));
  await vi.waitFor(() => expect(listed()).toEqual(['Open a.jpg', 'Open b.jpg']));
  expect(document.activeElement).toBe(document.body);
});

test('the input says when a file is uploaded, not uploaded or removed, and says nothing at first of files already held', async () => {
  render(<Field start={[fileValue(9, { name: 'kept.jpg' })]} />);
  expect(announced()).toBeInTheDocument();
  expect(announced()).toHaveClass('sr-only');
  expect(announced().textContent).toBe('');
  const user = userEvent.setup();
  await pick(user, picked('a.jpg'), picked('b.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(2));
  sends[0]!.finish(fileValue(1, { name: 'a.jpg' }));
  await vi.waitFor(() => expect(announced().textContent).toBe('a.jpg uploaded'));
  sends[1]!.fail(new ApiFailure('busy', BUSY, undefined, 503));
  await vi.waitFor(() => expect(announced().textContent).toBe(`b.jpg not uploaded. ${BUSY}`));
  await user.click(within(group()).getByRole('button', { name: 'Remove kept.jpg' }));
  expect(announced().textContent).toBe('kept.jpg removed');
  await user.click(within(group()).getByRole('button', { name: 'Remove b.jpg' }));
  expect(announced().textContent).toBe('b.jpg removed');
});

test('files picked together and finishing 2, 3, 1 are handed on with the later picks already in, and end as 1, 2, 3', async () => {
  const heard = vi.fn();
  render(<Heard heard={heard} />);
  const user = userEvent.setup();
  await pick(user, picked('a.jpg'), picked('b.jpg'), picked('c.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(2));
  sends[1]!.finish(fileValue(2, { name: 'b.jpg' }));
  await vi.waitFor(() => expect(sends).toHaveLength(3));
  sends[2]!.finish(fileValue(3, { name: 'c.jpg' }));
  await vi.waitFor(() => expect(listed()).toEqual(['Open b.jpg', 'Open c.jpg']));
  sends[0]!.finish(fileValue(1, { name: 'a.jpg' }));
  await vi.waitFor(() => expect(listed()).toEqual(['Open a.jpg', 'Open b.jpg', 'Open c.jpg']));
  expect(heard.mock.calls.map(([, file, later]) => [(file as AttachmentValue).id, later])).toEqual([['file2', []], ['file3', []], ['file1', ['file2', 'file3']]]);
});

test('a retried upload keeps its place among the files picked with it', async () => {
  const heard = vi.fn();
  render(<Heard heard={heard} />);
  const user = userEvent.setup();
  await pick(user, picked('a.jpg'), picked('b.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(2));
  sends[0]!.fail(new ApiFailure('busy', BUSY, undefined, 503));
  sends[1]!.finish(fileValue(2, { name: 'b.jpg' }));
  await vi.waitFor(() => expect(listed()).toEqual(['Open b.jpg']));
  await user.click(within(group()).getByRole('button', { name: 'Try again a.jpg' }));
  await vi.waitFor(() => expect(sends).toHaveLength(3));
  sends[2]!.finish(fileValue(1, { name: 'a.jpg' }));
  await vi.waitFor(() => expect(listed()).toEqual(['Open a.jpg', 'Open b.jpg']));
});

test('a file finishing after a later pick was removed goes at the end; files held before stay in front', async () => {
  render(<Field start={[fileValue(9, { name: 'kept.jpg' })]} />);
  const user = userEvent.setup();
  await pick(user, picked('a.jpg'), picked('b.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(2));
  sends[1]!.finish(fileValue(2, { name: 'b.jpg' }));
  await vi.waitFor(() => expect(listed()).toEqual(['Open kept.jpg', 'Open b.jpg']));
  await user.click(within(group()).getByRole('button', { name: 'Remove b.jpg' }));
  sends[0]!.finish(fileValue(1, { name: 'a.jpg' }));
  await vi.waitFor(() => expect(listed()).toEqual(['Open kept.jpg', 'Open a.jpg']));
});

test('withUploadedFile puts a file in front of the first later pick still listed, skipping those removed, else at the end', () => {
  const [a, b, c, kept] = [fileValue(1), fileValue(2), fileValue(3), fileValue(9)];
  const ids = (values: Record<string, unknown>) => (values.f as AttachmentValue[]).map((f) => f.id);
  expect(ids(withUploadedFile('f', a, ['file2', 'file3'])({ f: [kept, b, c] }))).toEqual(['file9', 'file1', 'file2', 'file3']);
  expect(ids(withUploadedFile('f', a, ['file2', 'file3'])({ f: [kept, c] }))).toEqual(['file9', 'file1', 'file3']);
  expect(ids(withUploadedFile('f', a, ['file2'])({ f: [kept] }))).toEqual(['file9', 'file1']);
  expect(ids(withUploadedFile('f', a, [])({ f: [kept, b] }))).toEqual(['file9', 'file2', 'file1']);
  expect(ids(withUploadedFile('f', a, [])({}))).toEqual(['file1']);
});

/** Counts the changes made to the input's announcement line, which stays the same node throughout. */
function watchAnnounced() {
  const line = announced();
  let changes = 0;
  const observer = new MutationObserver((records) => { changes += records.length; });
  observer.observe(line, { childList: true, characterData: true, subtree: true });
  return { line, changes: async () => { await Promise.resolve(); return changes; }, stop: () => observer.disconnect() };
}

test('an announcement whose words repeat the last one is made again: uploads, failures and removals of files of one name', async () => {
  render(<Field />);
  const user = userEvent.setup();
  const watch = watchAnnounced();
  try {
    await pick(user, picked('image.jpg'));
    await vi.waitFor(() => expect(sends).toHaveLength(1));
    sends[0]!.finish(fileValue(1, { name: 'image.jpg' }));
    await vi.waitFor(() => expect(announced().textContent).toBe('image.jpg uploaded'));
    const first = await watch.changes();
    await pick(user, picked('image.jpg'));
    await vi.waitFor(() => expect(sends).toHaveLength(2));
    sends[1]!.finish(fileValue(2, { name: 'image.jpg' }));
    await vi.waitFor(() => expect(listed()).toEqual(['Open image.jpg', 'Open image.jpg']));
    expect(announced().textContent).toBe('image.jpg uploaded');
    const second = await watch.changes();
    expect(second).toBeGreaterThan(first);
    for (const n of [3, 4]) {
      await pick(user, picked('image.jpg'));
      await vi.waitFor(() => expect(sends).toHaveLength(n));
      const before = await watch.changes();
      sends[n - 1]!.fail(new ApiFailure('busy', BUSY, undefined, 503));
      await vi.waitFor(async () => expect(await watch.changes()).toBeGreaterThan(before));
      expect(announced().textContent).toBe(`image.jpg not uploaded. ${BUSY}`);
    }
    for (let i = 0; i < 2; i++) {
      const before = await watch.changes();
      await user.click(within(group()).getAllByRole('button', { name: 'Remove image.jpg' })[0]!);
      expect(announced().textContent).toBe('image.jpg removed');
      expect(await watch.changes()).toBeGreaterThan(before);
    }
    expect(announced()).toBe(watch.line);
  } finally {
    watch.stop();
  }
});

test('only the files this input uploaded are announced as uploaded, not others the page puts in the field in the same draw', async () => {
  const other = fileValue(8, { name: 'theirs.jpg' });
  function Reloaded() {
    const [value, setValue] = useState<AttachmentValue[]>([]);
    // The page puts in a file someone else added, in the same update that adds the finished upload.
    const uploads = useUploads('t1', (fieldId, file, laterIds) => setValue((list) =>
      [other, ...(withUploadedFile(fieldId, file, laterIds)({ [fieldId]: list })[fieldId] as AttachmentValue[])]));
    return <AttachmentInput field={photos} label="Photos" value={value} uploads={uploads} error={undefined} onChange={setValue} />;
  }
  render(<Reloaded />);
  const user = userEvent.setup();
  await pick(user, picked('mine.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(1));
  sends[0]!.finish(fileValue(1, { name: 'mine.jpg' }));
  await vi.waitFor(() => expect(listed()).toEqual(['Open theirs.jpg', 'Open mine.jpg']));
  expect(announced().textContent).toBe('mine.jpg uploaded');
});

test('an upload refused because the app is being seen as a role says why, and offers no Try again: sent again it is refused again', async () => {
  render(<Field />);
  const user = userEvent.setup();
  await pick(user, picked('ticket.jpg'));
  await vi.waitFor(() => expect(sends).toHaveLength(1));
  sends[0]!.fail(new ApiFailure('forbidden', ROLE_MESSAGES.seeingAs, undefined, 403));
  expect(await within(group()).findByText(`Not uploaded. ${ROLE_MESSAGES.seeingAs}`)).toBeInTheDocument();
  expect(within(group()).queryByRole('button', { name: 'Try again ticket.jpg' })).not.toBeInTheDocument();
  expect(within(group()).getByRole('button', { name: 'Remove ticket.jpg' })).toBeInTheDocument();
  expect(screen.getByLabelText('Running')).toHaveTextContent('false');
  expect(sends).toHaveLength(1);
});
