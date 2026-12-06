import { StrictMode, useState } from 'react';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider, useNavigate } from 'react-router-dom';
import { LEAVE_QUESTION, useLeaveGuard } from './useLeaveGuard';

/** A page with one box: typing in it makes it dirty; `Go` moves with navigate(); `Saved` lets the next move through. */
function Guarded() {
  const [text, setText] = useState('');
  const navigate = useNavigate();
  const leave = useLeaveGuard(text !== '');
  return (
    <>
      <label>Note <input value={text} onChange={(e) => setText(e.target.value)} /></label>
      <button type="button" onClick={() => void navigate('/next')}>Go</button>
      <button type="button" onClick={() => { leave.allowLeave(); void navigate('/next'); }}>Saved</button>
      {leave.prompt}
    </>
  );
}

function renderGuarded() {
  const router = createMemoryRouter([
    { path: '/form', element: <Guarded /> },
    { path: '/before', element: <p>Before</p> },
    { path: '/next', element: <p>Next</p> },
  ], { initialEntries: ['/before', '/form'], initialIndex: 1 });
  const view = render(<StrictMode><RouterProvider router={router} /></StrictMode>);
  return { router, view };
}

const ask = () => screen.findByRole('alertdialog', { name: LEAVE_QUESTION });

test('the back button is held while the page asks; Stay keeps the page and focus, and the next try asks again', async () => {
  const { router } = renderGuarded();
  const user = userEvent.setup();
  const note = screen.getByLabelText('Note');
  await user.type(note, 'x');
  await act(() => router.navigate(-1));
  const dialog = await ask();
  expect(dialog).toContainElement(document.activeElement as HTMLElement);
  await user.click(within(dialog).getByRole('button', { name: 'Stay' }));
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  expect(router.state.location.pathname).toBe('/form');
  expect(note).toHaveFocus();
  expect(note).toHaveValue('x');
  await act(() => router.navigate(-1));
  await user.click(within(await ask()).getByRole('button', { name: 'Leave' }));
  expect(await screen.findByText('Before')).toBeInTheDocument();
});

test('navigate() is held too, and Escape answers Stay', async () => {
  const { router } = renderGuarded();
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Note'), 'x');
  await user.click(screen.getByRole('button', { name: 'Go' }));
  await ask();
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  expect(router.state.location.pathname).toBe('/form');
  expect(screen.getByRole('button', { name: 'Go' })).toHaveFocus();
  await user.click(screen.getByRole('button', { name: 'Go' }));
  await user.click(within(await ask()).getByRole('button', { name: 'Leave' }));
  expect(await screen.findByText('Next')).toBeInTheDocument();
});

test('nothing typed, or a move let through after a save, goes without asking', async () => {
  renderGuarded();
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Go' }));
  expect(await screen.findByText('Next')).toBeInTheDocument();
});

test('allowLeave lets the move it is given for through unasked', async () => {
  renderGuarded();
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Note'), 'x');
  await user.click(screen.getByRole('button', { name: 'Saved' }));
  expect(await screen.findByText('Next')).toBeInTheDocument();
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
});

test('the tab-close listener is there only while something is typed, and goes when the page does', async () => {
  const added = vi.spyOn(window, 'addEventListener');
  const removed = vi.spyOn(window, 'removeEventListener');
  try {
    const { view } = renderGuarded();
    const user = userEvent.setup();
    const unloads = (spy: typeof added) => spy.mock.calls.filter(([type]) => type === 'beforeunload').length;
    expect(unloads(added)).toBe(0);
    await user.type(screen.getByLabelText('Note'), 'x');
    expect(unloads(added) - unloads(removed)).toBe(1);
    await user.clear(screen.getByLabelText('Note'));
    expect(unloads(added) - unloads(removed)).toBe(0);
    const closing = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(closing);
    expect(closing.defaultPrevented).toBe(false);
    await user.type(screen.getByLabelText('Note'), 'y');
    expect(unloads(added) - unloads(removed)).toBe(1);
    view.unmount();
    expect(unloads(added) - unloads(removed)).toBe(0);
  } finally {
    added.mockRestore();
    removed.mockRestore();
  }
});
