import { inDoubt, mayCheck, mayRead, mayReadRun, next, starting, type Asked, type Effect, type Held, type Run, type SourceEvent, type SourceState, type Step } from './sourceState';

const A: Held = { source: 'A', version: 1 };
const B: Held = { source: 'B', version: 2 };
/** A source no state below holds. */
const C: Held = { source: 'C', version: 3 };
const ASKED: Asked = { sheet: 1, firstLineNames: true, separator: null };

const sure = starting(A);
const check = (source: string, orphan = false) => ({ what: 'check' as const, source, orphan });
const discard = (orphan = false) => ({ what: 'discard' as const, orphan });
const common = { run: 'none' as const, failed: 0, source: 'A', version: 1, seen: 'A', out: null };

/** Every state a page can be in, by name. Each holds source A, except where its check was made for A and it now holds B. */
const STATES = {
  'sure': sure,
  'sure, check out': { ...sure, out: check('A') },
  'sure, check out for another source': { ...sure, ...B, seen: 'B', out: check('A') },
  'sure, discard out': { ...sure, out: discard() },
  'sure, an earlier visit\'s check out': { ...sure, out: check('A', true) },
  'sure, an earlier visit\'s check out for another source': { ...sure, ...B, seen: 'B', out: check('A', true) },
  'sure, an earlier visit\'s discard out': { ...sure, out: discard(true) },
  'reading the file': { ...common, phase: 'reading', read: 'file', asked: ASKED, doubt: false },
  'reading the file, in doubt': { ...common, failed: 1, phase: 'reading', read: 'file', asked: ASKED, doubt: true },
  'waiting to sign in': { ...common, phase: 'reading', read: 'signIn', asked: ASKED, doubt: false },
  'waiting to sign in, in doubt': { ...common, failed: 1, phase: 'reading', read: 'signIn', asked: ASKED, doubt: true },
  'reading the import, asked for': { ...common, phase: 'reading', read: 'import', retried: true, doubt: false },
  'reading the import, in doubt': { ...common, phase: 'reading', read: 'import', retried: false, doubt: true },
  'reading the import, in doubt, asked for': { ...common, failed: 1, phase: 'reading', read: 'import', retried: true, doubt: true },
  'unsure': { ...common, failed: 1, phase: 'unsure' },
} satisfies Record<string, SourceState>;
type StateName = keyof typeof STATES;
const stateNames = Object.keys(STATES) as StateName[];

/** Every event, by name, as it reaches a state. */
const EVENTS = {
  'a page is drawn': (): SourceEvent => ({ type: 'mounted', ...C }),
  'the page is left': (): SourceEvent => ({ type: 'left' }),
  'a view of the source seen arrives': (s: SourceState): SourceEvent => ({ type: 'viewArrived', source: s.seen, version: s.version }),
  'a view of another source arrives': (): SourceEvent => ({ type: 'viewArrived', ...C }),
  'the file is asked to be read again': (): SourceEvent => ({ type: 'fileAsked', asked: ASKED }),
  'the file was read again': (): SourceEvent => ({ type: 'fileRead', ...C }),
  'reading the file was refused (4xx)': (): SourceEvent => ({ type: 'fileRefused' }),
  'reading the file failed': (): SourceEvent => ({ type: 'fileFailed' }),
  'reading the file: the session ended': (): SourceEvent => ({ type: 'fileSessionEnded' }),
  'the session is back': (): SourceEvent => ({ type: 'sessionBack' }),
  'Try again is pressed': (): SourceEvent => ({ type: 'tryAgain' }),
  'the import was read: the same source': (s: SourceState): SourceEvent => ({ type: 'importRead', source: s.source, version: s.version }),
  'the import was read: another source': (): SourceEvent => ({ type: 'importRead', ...C }),
  'reading the import failed': (): SourceEvent => ({ type: 'importFailed' }),
  'Check is pressed': (s: SourceState): SourceEvent => ({ type: 'checkPressed', shown: s.source }),
  'Check is pressed on a page showing an older source': (): SourceEvent => ({ type: 'checkPressed', shown: 'older' }),
  'the check passed (200)': (): SourceEvent => ({ type: 'checkPassed' }),
  'the check: the file was read again since (409)': (): SourceEvent => ({ type: 'checkConflict' }),
  'the check was refused (422)': (): SourceEvent => ({ type: 'checkRefused' }),
  'the check failed': (): SourceEvent => ({ type: 'checkFailed' }),
  'Choose another file is pressed': (): SourceEvent => ({ type: 'discardPressed' }),
  'the import was let go': (): SourceEvent => ({ type: 'discarded' }),
  'letting the import go failed': (): SourceEvent => ({ type: 'discardFailed' }),
  'the run is out': (): SourceEvent => ({ type: 'runOut' }),
  'the run ended': (): SourceEvent => ({ type: 'runEnded' }),
  'the run\'s end is not known': (): SourceEvent => ({ type: 'runUnsure' }),
  'a read settled the run': (): SourceEvent => ({ type: 'runSettled' }),
} satisfies Record<string, (s: SourceState) => SourceEvent>;
type EventName = keyof typeof EVENTS;
const eventNames = Object.keys(EVENTS) as EventName[];

const step = (state: SourceState, ...effects: Effect[]): Step => ({ state, effects });
const at = (name: StateName, to: Partial<SourceState> = {}): SourceState => ({ ...STATES[name], ...to } as SourceState);
const atC = { ...C, seen: 'C' };
const adopt = (announce: boolean): Effect => ({ do: 'adopt', announce });
const readImport: Effect = { do: 'readImport' };
const readFile: Effect = { do: 'readFile', asked: ASKED, version: 1 };
const reportFile: Effect = { do: 'report', of: 'file' };
const reportCheck = (current: boolean): Effect => ({ do: 'report', of: 'check', current });

/**
 * The transition table: for each state, what each event that has a place in it leads to. A pair not listed changes
 * nothing and calls for nothing.
 */
const TABLE: { [S in StateName]: { [E in EventName]?: Step } } = {
  'sure': {
    // The run changes only the run: the same state, the run out / its end not known; 'the run ended' and 'a read settled
    // the run' have no place here (no run).
    'the run is out': step(at('sure', { run: 'out' })),
    'the run\'s end is not known': step(at('sure', { run: 'unsure' })),
    'a page is drawn': step(at('sure', atC)),
    'a view of another source arrives': step(at('sure', atC), adopt(true)),
    'the file is asked to be read again': step(at('reading the file'), readFile),
    'Try again is pressed': step(at('reading the import, asked for'), readImport),
    'Check is pressed': step(at('sure, check out'), { do: 'check', source: 'A', version: 1 }),
    'Choose another file is pressed': step(at('sure, discard out'), { do: 'discard' }),
  },
  'sure, check out': {
    'the run is out': step(at('sure, check out', { run: 'out' })),
    'the run\'s end is not known': step(at('sure, check out', { run: 'unsure' })),
    'a page is drawn': step(at('sure, check out', atC)),
    'the page is left': step(at('sure, an earlier visit\'s check out')),
    'a view of another source arrives': step(at('sure, check out', atC), adopt(true)),
    'the check passed (200)': step(at('sure'), { do: 'keep' }, { do: 'go', to: 'check' }),
    'the check: the file was read again since (409)': step(at('reading the import, in doubt'), readImport, reportCheck(false)),
    'the check was refused (422)': step(at('sure'), reportCheck(true)),
    // An answer that is not the server's own refusal: the check may have been made, so which source it holds is read.
    'the check failed': step(at('reading the import, in doubt'), readImport, reportCheck(true)),
  },
  'sure, check out for another source': {
    'the run is out': step(at('sure, check out for another source', { run: 'out' })),
    'the run\'s end is not known': step(at('sure, check out for another source', { run: 'unsure' })),
    'a page is drawn': step(at('sure, check out for another source', atC)),
    'the page is left': step(at('sure, an earlier visit\'s check out for another source')),
    'a view of another source arrives': step(at('sure, check out for another source', atC), adopt(true)),
    // The older answer is not put over the newer view, and the page stays: the import is read again.
    'the check passed (200)': step(at('reading the import, in doubt', { ...B, seen: 'B' }), readImport, reportCheck(false)),
    'the check: the file was read again since (409)': step(at('reading the import, in doubt', { ...B, seen: 'B' }), readImport, reportCheck(false)),
    'the check was refused (422)': step(at('sure', { ...B, seen: 'B' }), reportCheck(false)),
    'the check failed': step(at('reading the import, in doubt', { ...B, seen: 'B' }), readImport, reportCheck(false)),
  },
  'sure, discard out': {
    'the run is out': step(at('sure, discard out', { run: 'out' })),
    'the run\'s end is not known': step(at('sure, discard out', { run: 'unsure' })),
    'a page is drawn': step(at('sure, discard out', atC)),
    'the page is left': step(at('sure, an earlier visit\'s discard out')),
    'a view of another source arrives': step(at('sure, discard out', atC), adopt(true)),
    'the import was let go': step(at('sure'), { do: 'forget' }, { do: 'go', to: 'choose' }),
    'letting the import go failed': step(at('sure'), { do: 'report', of: 'discard' }),
  },
  'sure, an earlier visit\'s check out': {
    'the run is out': step(at('sure, an earlier visit\'s check out', { run: 'out' })),
    'the run\'s end is not known': step(at('sure, an earlier visit\'s check out', { run: 'unsure' })),
    // The page drawn takes the check over: it is told the answer as if it had pressed.
    'a page is drawn': step(at('sure, check out', atC)),
    'a view of another source arrives': step(at('sure, an earlier visit\'s check out', atC), adopt(true)),
    // Nobody is moved, and nothing is said, by the answer to a check whose page was left.
    'the check passed (200)': step(at('sure'), { do: 'keep' }),
    'the check: the file was read again since (409)': step(at('reading the import, in doubt'), readImport),
    'the check was refused (422)': step(at('sure')),
    'the check failed': step(at('reading the import, in doubt'), readImport),
  },
  'sure, an earlier visit\'s check out for another source': {
    'the run is out': step(at('sure, an earlier visit\'s check out for another source', { run: 'out' })),
    'the run\'s end is not known': step(at('sure, an earlier visit\'s check out for another source', { run: 'unsure' })),
    'a page is drawn': step(at('sure, check out for another source', atC)),
    'a view of another source arrives': step(at('sure, an earlier visit\'s check out for another source', atC), adopt(true)),
    'the check passed (200)': step(at('reading the import, in doubt', { ...B, seen: 'B' }), readImport),
    'the check: the file was read again since (409)': step(at('reading the import, in doubt', { ...B, seen: 'B' }), readImport),
    'the check was refused (422)': step(at('sure', { ...B, seen: 'B' })),
    'the check failed': step(at('reading the import, in doubt', { ...B, seen: 'B' }), readImport),
  },
  'sure, an earlier visit\'s discard out': {
    'the run is out': step(at('sure, an earlier visit\'s discard out', { run: 'out' })),
    'the run\'s end is not known': step(at('sure, an earlier visit\'s discard out', { run: 'unsure' })),
    'a page is drawn': step(at('sure, discard out', atC)),
    'a view of another source arrives': step(at('sure, an earlier visit\'s discard out', atC), adopt(true)),
    'the import was let go': step(at('sure'), { do: 'forget' }),
    'letting the import go failed': step(at('sure')),
  },
  'reading the file': {
    'the run is out': step(at('reading the file', { run: 'out' })),
    'the run\'s end is not known': step(at('reading the file', { run: 'unsure' })),
    'a page is drawn': step(at('reading the file', atC)),
    'a view of another source arrives': step(at('reading the file', atC), adopt(true)),
    // The page's own read is taken ahead of the import's other readers: `seen` follows when the answer is put there.
    'the file was read again': step(at('sure', C), adopt(false), { do: 'keep' }),
    'reading the file was refused (4xx)': step(at('sure'), reportFile),
    'reading the file failed': step(at('reading the import, in doubt'), reportFile, readImport),
    'reading the file: the session ended': step(at('waiting to sign in')),
  },
  'reading the file, in doubt': {
    'the run is out': step(at('reading the file, in doubt', { run: 'out' })),
    'the run\'s end is not known': step(at('reading the file, in doubt', { run: 'unsure' })),
    'a page is drawn': step(at('reading the file, in doubt', atC)),
    'a view of another source arrives': step(at('reading the file, in doubt', atC), adopt(true)),
    'the file was read again': step(at('sure', C), adopt(false), { do: 'keep' }),
    // A refusal says only that this read was not made: the one whose answer was lost may have been.
    'reading the file was refused (4xx)': step(at('reading the import, in doubt', { failed: 1 }), reportFile, readImport),
    'reading the file failed': step(at('reading the import, in doubt', { failed: 1 }), reportFile, readImport),
    'reading the file: the session ended': step(at('waiting to sign in, in doubt')),
  },
  'waiting to sign in': {
    'the run is out': step(at('waiting to sign in', { run: 'out' })),
    'the run\'s end is not known': step(at('waiting to sign in', { run: 'unsure' })),
    // The read was asked for on a page since left (its refusal came after): it was never made, and is not sent again.
    'a page is drawn': step(at('sure', atC)),
    'the page is left': step(at('sure')),
    'a view of another source arrives': step(at('waiting to sign in', atC), adopt(true)),
    'the session is back': step(at('reading the file'), readFile),
  },
  'waiting to sign in, in doubt': {
    'the run is out': step(at('waiting to sign in, in doubt', { run: 'out' })),
    'the run\'s end is not known': step(at('waiting to sign in, in doubt', { run: 'unsure' })),
    'a page is drawn': step(at('reading the import, in doubt', { ...atC, failed: 1 }), readImport),
    'the page is left': step(at('unsure')),
    'a view of another source arrives': step(at('waiting to sign in, in doubt', atC), adopt(true)),
    'the session is back': step(at('reading the file, in doubt'), readFile),
  },
  'reading the import, asked for': {
    'the run is out': step(at('reading the import, asked for', { run: 'out' })),
    'the run\'s end is not known': step(at('reading the import, asked for', { run: 'unsure' })),
    'a page is drawn': step(at('reading the import, asked for', atC)),
    'a view of another source arrives': step(at('reading the import, asked for', atC), adopt(true)),
    'the import was read: the same source': step(at('sure'), { do: 'focus' }),
    'the import was read: another source': step(at('sure', atC), adopt(true), { do: 'focus' }),
    // Nothing was in doubt: the read that failed is said by the page, and Check stays free.
    'reading the import failed': step(at('sure')),
  },
  'reading the import, in doubt': {
    'the run is out': step(at('reading the import, in doubt', { run: 'out' })),
    'the run\'s end is not known': step(at('reading the import, in doubt', { run: 'unsure' })),
    'a page is drawn': step(at('reading the import, in doubt', atC)),
    'a view of another source arrives': step(at('reading the import, in doubt', atC), adopt(true)),
    'the import was read: the same source': step(at('sure')),
    'the import was read: another source': step(at('sure', atC), adopt(true)),
    'reading the import failed': step(at('unsure')),
  },
  'reading the import, in doubt, asked for': {
    'the run is out': step(at('reading the import, in doubt, asked for', { run: 'out' })),
    'the run\'s end is not known': step(at('reading the import, in doubt, asked for', { run: 'unsure' })),
    'a page is drawn': step(at('reading the import, in doubt, asked for', atC)),
    'a view of another source arrives': step(at('reading the import, in doubt, asked for', atC), adopt(true)),
    'the import was read: the same source': step(at('sure'), { do: 'focus' }),
    'the import was read: another source': step(at('sure', atC), adopt(true), { do: 'focus' }),
    'reading the import failed': step(at('unsure', { failed: 2 })),
  },
  'unsure': {
    'the run is out': step(at('unsure', { run: 'out' })),
    'the run\'s end is not known': step(at('unsure', { run: 'unsure' })),
    // A page drawn while the source is unknown reads the import itself: nothing is checked on a remembered view.
    'a page is drawn': step(at('reading the import, in doubt', { ...atC, failed: 1 }), readImport),
    // A view from elsewhere may be older than the answer that was lost: it is drawn, and Check stays held.
    'a view of another source arrives': step(at('unsure', atC), adopt(true)),
    'the file is asked to be read again': step(at('reading the file, in doubt'), readFile),
    'Try again is pressed': step(at('reading the import, in doubt, asked for'), readImport),
    // A read of the import answered by a session that ended is made again, by itself, once the person is signed in.
    'the session is back': step(at('reading the import, in doubt, asked for'), readImport),
  },
};

describe.each(stateNames)('%s', (stateName) => {
  const state: SourceState = STATES[stateName];

  test.each(eventNames)('%s', (eventName) => {
    const event = EVENTS[eventName](state);
    const stepped = next(state, event);
    const expected = TABLE[stateName][eventName];
    if (expected) expect(stepped).toEqual(expected);
    else {
      // The pair has no place in the table: the very same state, and nothing to do.
      expect(stepped.state).toBe(state);
      expect(stepped.effects).toEqual([]);
    }
    // A check goes out only from a page that is sure with nothing out, pressed on the source it holds, and is made for
    // that source and its version.
    const sent = stepped.effects.filter((e) => e.do === 'check');
    if (sent.length > 0) {
      expect([mayCheck(state), event.type, sent]).toEqual([true, 'checkPressed', [{ do: 'check', source: state.source, version: state.version }]]);
      expect((event as { shown: string }).shown).toBe(state.source);
    }
    // One read at a time: none is sent while another is out (one that waits for a sign-in is not), except the read of
    // the import that follows the answer to a read of the file.
    const readOut = state.phase === 'reading' && state.read !== 'signIn';
    const answersARead = ['fileRefused', 'fileFailed'].includes(event.type);
    if (stepped.effects.some((e) => e.do === 'readFile' || e.do === 'readImport')) expect(!readOut || answersARead).toBe(true);
    // A discard goes out only where a check may.
    if (stepped.effects.some((e) => e.do === 'discard')) expect(mayCheck(state)).toBe(true);
  });

  test('what the page may do there', () => {
    const held = ['sure'];
    const free = ['sure', 'unsure'];
    expect([mayCheck(state), mayRead(state)]).toEqual([held.includes(stateName), free.includes(stateName)]);
    expect(next(state, { type: 'checkPressed', shown: state.source }).effects.some((e) => e.do === 'check')).toBe(stateName === 'sure');
  });
});

/**
 * The run's columns in a state whose run is out or not known, whatever else the state is: only the run changes. Written
 * cell by cell for each fact; `·` (no cell) changes nothing.
 */
const RUN_TABLE: Record<Exclude<Run, 'none'>, Partial<Record<'the run is out' | 'the run ended' | 'the run\'s end is not known' | 'a read settled the run', Run>>> = {
  out: { 'the run ended': 'none', 'the run\'s end is not known': 'unsure' },
  unsure: { 'the run is out': 'out', 'a read settled the run': 'none' },
};
const RUN_EVENTS = ['the run is out', 'the run ended', 'the run\'s end is not known', 'a read settled the run'] as const;

describe.each(['out', 'unsure'] as const)('every state, with the run %s', (run) => {
  test.each(stateNames)('%s: the run\'s four columns', (stateName) => {
    const state: SourceState = { ...STATES[stateName], run };
    for (const name of RUN_EVENTS) {
      const to = RUN_TABLE[run][name];
      const stepped = next(state, EVENTS[name]());
      if (to === undefined) expect([name, stepped.state === state, stepped.effects]).toEqual([name, true, []]);
      else expect([name, stepped]).toEqual([name, step({ ...state, run: to } as SourceState)]);
    }
  });
});

/** A state as the walk tells states apart: counts past two are as two, since nothing depends on how many failures were said. */
const told = (s: SourceState): string => JSON.stringify({ ...s, failed: Math.min(s.failed, 2) });

/** Every state reachable from a page that starts sure, by any order of events (sources A, B and C, and pages drawn for each). */
function reachable(): SourceState[] {
  const events = (s: SourceState): SourceEvent[] => [
    ...eventNames.map((name) => EVENTS[name](s)),
    ...[A, B].flatMap((held): SourceEvent[] => [{ type: 'mounted', ...held }, { type: 'viewArrived', ...held }, { type: 'fileRead', ...held }, { type: 'importRead', ...held }]),
  ];
  const found = new Map<string, SourceState>([[told(sure), sure]]);
  const queue = [sure];
  for (let state = queue.shift(); state; state = queue.shift()) {
    for (const event of events(state)) {
      const after = next(state, event).state;
      if (found.has(told(after))) continue;
      found.set(told(after), after);
      queue.push(after);
    }
  }
  return [...found.values()];
}

/** The table's row a state belongs to: what it knows and what is out, whatever source it holds. */
function rowOf(s: SourceState): string {
  const knowing = s.phase === 'sure' ? 'sure' : s.phase === 'unsure' ? 'unsure'
    : s.read === 'import' ? `reading the import${s.doubt ? ', in doubt' : ''}${s.retried ? ', asked for' : ''}`
      : `${s.read === 'file' ? 'reading the file' : 'waiting to sign in'}${s.doubt ? ', in doubt' : ''}`;
  if (!s.out) return knowing;
  const whose = s.out.orphan ? 'an earlier visit\'s ' : '';
  return `${knowing}, ${whose}${s.out.what}${s.out.what === 'check' && s.out.source !== s.source ? ' out for another source' : ' out'}`;
}

test('the table has a row for every state a page can reach, and no other', () => {
  expect([...new Set(reachable().map(rowOf))].sort()).toEqual([...stateNames].sort());
  for (const name of stateNames) expect(rowOf(STATES[name])).toBe(name);
});

test('while a run is out or its end is not known, nothing about the source is sent: no check, no discard, no read of the file; and every other event does what it does with no run, except the presses, which do nothing', () => {
  const presses = ['checkPressed', 'discardPressed', 'fileAsked'];
  let seen = 0;
  for (const state of reachable()) {
    if (state.run === 'none') continue;
    seen += 1;
    expect([mayCheck(state), mayRead(state)]).toEqual([false, false]);
    const twin: SourceState = { ...state, run: 'none' };
    for (const name of eventNames) {
      if ((RUN_EVENTS as readonly string[]).includes(name)) continue;
      const event = EVENTS[name](state);
      const stepped = next(state, event);
      expect(stepped.effects.filter((e) => e.do === 'check' || e.do === 'discard' || e.do === 'readFile')).toEqual([]);
      // Try again goes only as the read offered while the run's end is not known.
      const inert = presses.includes(event.type) || (event.type === 'tryAgain' && !mayReadRun(state));
      if (inert) expect(stepped).toEqual({ state, effects: [] });
      else if (event.type === 'sessionBack' && state.phase === 'reading' && state.read === 'signIn') {
        // The read of the file that waited for the sign-in is dropped, as on leaving, not sent.
        const { run, failed, source, version, seen, out } = state;
        const kept = { run, failed, source, version, seen, out };
        expect(stepped).toEqual({ state: state.doubt ? { ...kept, phase: 'unsure' } : { ...kept, failed: 0, phase: 'sure' }, effects: [] });
      } else {
        const without = next(twin, event);
        expect(stepped).toEqual({ state: without.state === twin ? state : { ...without.state, run: state.run }, effects: without.effects });
      }
    }
  }
  expect(seen).toBeGreaterThan(0);
});

test('while a run\'s end is not known, Try again reads the import, and only that, whenever nothing else is out; while a run is out it does nothing', () => {
  let offered = 0;
  for (const state of reachable()) {
    if (state.run === 'none') continue;
    const stepped = next(state, { type: 'tryAgain' });
    if (state.run === 'unsure' && state.phase !== 'reading' && state.out === null) {
      offered += 1;
      expect(stepped.effects).toEqual([{ do: 'readImport' }]);
      expect(stepped.state).toMatchObject({ phase: 'reading', read: 'import', run: 'unsure' });
    } else {
      expect(stepped).toEqual({ state, effects: [] });
    }
  }
  expect(offered).toBeGreaterThan(0);
});

test('in every state a page can reach: a check or discard is out only while the page is sure, doubt is never forgotten without a read, and a check that goes out is for the source held', () => {
  for (const state of reachable()) {
    if (state.out) expect(state.phase).toBe('sure');
    if (state.phase === 'sure') expect(state.failed).toBe(0);
    if (state.phase === 'unsure') expect(state.failed).toBeGreaterThan(0);
    for (const name of eventNames) {
      const event = EVENTS[name](state);
      const stepped = next(state, event);
      for (const effect of stepped.effects) {
        if (effect.do === 'check') expect([mayCheck(state), effect.source, effect.version]).toEqual([true, state.source, state.version]);
      }
      // Only an answer that gives the import ends doubt: of the page's read of the file, or of its read of the import.
      if (inDoubt(state) && !inDoubt(stepped.state)) expect(['fileRead', 'importRead']).toContain(event.type);
    }
  }
});

test('nothing is held for ever: from every state a page can reach, answers to what is out (and Try again) lead to one where Check may go out', () => {
  // What can happen without the person doing anything but press Try again, or sign in: each request out is answered.
  const onward: EventName[] = ['the run ended', 'a read settled the run', 'the file was read again', 'the session is back', 'Try again is pressed', 'the import was read: the same source',
    'the check was refused (422)', 'letting the import go failed'];
  for (const start of reachable()) {
    let state = start;
    // A run whose end is not known is settled only by a read of the import that answered since: the walk takes `a read
    // settled the run` only after `the import was read`, which only the read the state offers can bring.
    let answered = false;
    // One step more where a run is out or not known: its end comes first.
    for (let steps = 0; steps < 4 + (start.run === 'none' ? 0 : 1) && !mayCheck(state); steps += 1) {
      const moved = onward.filter((name) => name !== 'a read settled the run' || answered)
        .map((name) => ({ name, after: next(state, EVENTS[name](state)).state })).find(({ after }) => after !== state);
      expect(moved, `no way on from ${rowOf(state)}`).toBeDefined();
      if (moved!.name === 'the import was read: the same source') answered = true;
      state = moved!.after;
    }
    expect(mayCheck(state), `from ${rowOf(start)}`).toBe(true);
  }
});

test('each read of the import that fails while the source is unknown is counted, so it is said again; a read that answers forgets the count', () => {
  const failedTwice = next(next(STATES.unsure, { type: 'tryAgain' }).state, { type: 'importFailed' }).state;
  expect([failedTwice.phase, failedTwice.failed]).toEqual(['unsure', 2]);
  const read = next(next(failedTwice, { type: 'tryAgain' }).state, { type: 'importRead', ...A }).state;
  expect([read.phase, read.failed]).toEqual(['sure', 0]);
});

test('a view under the import\'s key is taken once: the page\'s own read is ahead of it, and the view it replaced does not come back', () => {
  // The page read the file again (now C) before the import's other readers saw it: they still show A.
  const ahead = next(STATES['reading the file'], { type: 'fileRead', ...C }).state;
  expect([ahead.source, ahead.seen]).toEqual(['C', 'A']);
  expect(next(ahead, { type: 'viewArrived', ...A })).toEqual({ state: ahead, effects: [] });
  // Its own answer arriving there is not another source.
  const caughtUp = next(ahead, { type: 'viewArrived', ...C });
  expect(caughtUp).toEqual({ state: { ...ahead, seen: 'C' }, effects: [] });
  // Anything else is.
  expect(next(ahead, { type: 'viewArrived', ...B })).toEqual({ state: { ...ahead, ...B, seen: 'B' }, effects: [adopt(true)] });
});

test('unsure, then a new read of the file out, then Try again pressed: nothing is read and Check stays held, until the read of the import that follows', () => {
  let state: SourceState = STATES.unsure;
  state = next(state, { type: 'fileAsked', asked: ASKED }).state;
  expect(next(state, { type: 'tryAgain' })).toEqual({ state, effects: [] });
  expect(next(state, { type: 'checkPressed', shown: state.source })).toEqual({ state, effects: [] });
  // Its answer is lost too: the import is read, and Check is still held while that read is out.
  const lost = next(state, { type: 'fileFailed' });
  expect(lost.effects).toEqual([reportFile, readImport]);
  expect(next(lost.state, { type: 'checkPressed', shown: lost.state.source }).effects).toEqual([]);
  const read = next(lost.state, { type: 'importRead', ...B });
  expect(next(read.state, { type: 'checkPressed', shown: 'B' }).effects).toEqual([{ do: 'check', source: 'B', version: 2 }]);
});
