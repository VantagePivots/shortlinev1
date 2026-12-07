import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { holdTick } from './hold';

/** A tick box whose design says ticked, held, counting the changes made to the design. */
function Held({ onChange }: { onChange(): void }) {
  const [on, setOn] = useState(true);
  const held = true;
  return (
    <label className="check">
      <input type="checkbox" checked={on} {...holdTick(held)} onChange={(e) => { if (!held) setOn(e.target.checked); else onChange(); }} />
      Show
    </label>
  );
}

test('a held tick box keeps showing what the design holds after a click and a Space, keeps focus, and changes nothing', async () => {
  let asked = 0;
  render(<Held onChange={() => { asked += 1; }} />);
  const user = userEvent.setup();
  const box = screen.getByRole('checkbox', { name: 'Show' });
  box.focus();
  expect(box).toHaveAttribute('aria-disabled', 'true');
  await user.click(box);
  expect([box, document.activeElement]).toEqual([box, box]);
  expect(box).toBeChecked();
  await user.keyboard(' ');
  expect(box).toBeChecked();
  expect(box).toHaveFocus();
  // The press reached the change handler, which took nothing.
  expect(asked).toBe(2);
});

test('not held, it adds nothing', () => {
  expect(holdTick(false)).toEqual({});
});

test('a held tick box clicked from elsewhere leaves focus where it was', async () => {
  render(<><button type="button">Save</button><Held onChange={() => undefined} /></>);
  const user = userEvent.setup();
  const save = screen.getByRole('button', { name: 'Save' });
  save.focus();
  await user.click(screen.getByRole('checkbox', { name: 'Show' }));
  expect(save).toHaveFocus();
  expect(screen.getByRole('checkbox', { name: 'Show' })).toBeChecked();
});
