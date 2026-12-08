import { useSyncExternalStore } from 'react';
import type { Person } from '@shortline/shared';
import { SEE_AS_HEADER } from '@shortline/shared/roles';

/**
 * A designer seeing an app as one of its roles: the app and the role, the person `is me` stands for (null: the designer
 * themself), the role's people to choose from, and `by`, the designer, so nobody else who signs in on the tab inherits
 * it.
 */
export interface SeeingAs { appId: string; appName: string; roleId: string; roleName: string; userId: string | null; userName: string | null; people: Person[]; by: string }

/** What was being seen when seeing last ended by itself: the app (its id and name) and the role. */
export interface EndedSeeing { appId: string; appName: string; roleName: string }

/**
 * What the tab is seeing; how many times seeing has ended by itself (and what was seen, the last time); and how many
 * times it was started or its person changed on this page, each of which the banner says once.
 */
export interface SeeAsState { seeing: SeeingAs | null; endings: number; endedApp: string | null; ended: EndedSeeing | null; announcements: number }

const KEY = 'shortline.seeAs';

// The tab's sessionStorage is where it is kept, so a reload keeps it and another tab does not start with it. Where the
// browser refuses the storage, it is kept for this page only.
let memory: string | null = null;
function readRaw(): string | null {
  try {
    return window.sessionStorage.getItem(KEY);
  } catch {
    return memory;
  }
}
function writeRaw(raw: string | null): void {
  memory = raw;
  try {
    if (raw === null) window.sessionStorage.removeItem(KEY);
    else window.sessionStorage.setItem(KEY, raw);
  } catch {
    // Kept in `memory` alone.
  }
}

const isText = (v: unknown): v is string => typeof v === 'string' && v !== '';
const isPerson = (v: unknown): v is Person => typeof v === 'object' && v !== null && isText((v as Person).userId) && typeof (v as Person).name === 'string';

/** What was kept, if it is whole; anything else is as nothing kept. */
function parse(raw: string | null): SeeingAs | null {
  if (raw === null) return null;
  try {
    const v = JSON.parse(raw) as Partial<SeeingAs>;
    if (!isText(v.appId) || !isText(v.roleId) || !isText(v.by) || typeof v.appName !== 'string' || typeof v.roleName !== 'string') return null;
    if (!Array.isArray(v.people) || !v.people.every(isPerson)) return null;
    const userId = isText(v.userId) ? v.userId : null;
    const userName = userId !== null && typeof v.userName === 'string' ? v.userName : null;
    return { appId: v.appId, appName: v.appName, roleId: v.roleId, roleName: v.roleName, userId, userName, people: v.people, by: v.by };
  } catch {
    return null;
  }
}

const listeners = new Set<() => void>();
let endings = 0;
let ended: EndedSeeing | null = null;
let announcements = 0;
let lastRaw: string | null | undefined;
let state: SeeAsState = { seeing: null, endings: 0, endedApp: null, ended: null, announcements: 0 };

/** The state as kept now; the same object for as long as nothing changes, as `useSyncExternalStore` needs. */
function read(): SeeAsState {
  const raw = readRaw();
  if (raw !== lastRaw || state.endings !== endings || state.announcements !== announcements) {
    lastRaw = raw;
    state = { seeing: parse(raw), endings, endedApp: ended?.appId ?? null, ended, announcements };
  }
  return state;
}

function save(next: SeeingAs | null): void {
  writeRaw(next === null ? null : JSON.stringify(next));
  read();
  for (const fn of [...listeners]) fn();
}

/**
 * What the app is being seen as, for this tab: kept in sessionStorage (`shortline.seeAs`), so a reload keeps it and
 * another tab does not have it.
 */
export const seeAs = {
  current(): SeeingAs | null {
    return read().seeing;
  },
  start(next: SeeingAs): void {
    announcements += 1;
    save(next);
  },
  /** Who `is me` stands for: one of the role's people, or the designer themself (null). */
  as(person: Person | null): void {
    const now = read().seeing;
    if (!now) return;
    announcements += 1;
    save({ ...now, userId: person?.userId ?? null, userName: person?.name ?? null });
  },
  stop(): void {
    if (readRaw() !== null) save(null);
  },
  /**
   * The server said the role or person is no longer there, in answer to a request sent with the header value `sent`:
   * the seeing that request was sent under stops, and is counted as having ended by itself. An answer to a request of an
   * earlier seeing (or of none) ends nothing.
   */
  ended(sent: string | null): void {
    const now = read().seeing;
    if (!now || sent === null || headerValue(now) !== sent) return;
    endings += 1;
    ended = { appId: now.appId, appName: now.appName, roleName: now.roleName };
    save(null);
  },
  /** Who is signed in on the tab now: seeing as a role is kept only for the designer who started it. */
  signedIn(userId: string): void {
    const now = read().seeing;
    // Something kept that is not whole is removed too.
    if ((!now || now.by !== userId) && readRaw() !== null) save(null);
  },
  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  },
};

const snapshot = () => read();

/** The header's value for what is seen: `<appId>/<roleId>`, and `/<userId>` when a person is chosen. */
const headerValue = (now: SeeingAs) => [now.appId, now.roleId, ...(now.userId ? [now.userId] : [])].join('/');

/** The whole state, for the banner, which also says when seeing ended by itself. */
export function useSeeAsState(): SeeAsState {
  return useSyncExternalStore(seeAs.subscribe, snapshot);
}

export function useSeeingAs(): SeeingAs | null {
  return useSeeAsState().seeing;
}

/** The header every request carries while seeing as a role; none otherwise. */
export function seeAsHeader(): Record<string, string> {
  const now = read().seeing;
  if (!now) return {};
  return { [SEE_AS_HEADER]: headerValue(now) };
}
