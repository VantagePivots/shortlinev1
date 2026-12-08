import { useEffect, useId, useRef, useState, type ChangeEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { AppDef } from '@shortline/shared';
import { designsApp } from '../access';
import { api } from '../api/client';
import { APPS_KEY } from '../apps/AppListPage';
import { useAuth } from '../auth/AuthProvider';
import { rolesPath, SAVED_ROLE } from './RolesPage';
import { seeAs, useSeeAsState, type SeeingAs } from './seeAs';

/**
 * What the banner says: the app, the role, and the person `is me` stands for when one is chosen. True on every page, an
 * app the designer designs as ever included.
 */
export const SEEN_AS_TEXT = (seen: Pick<SeeingAs, 'appName' | 'roleName' | 'userName'>) => {
  const who = seen.userName ? `, as ${seen.userName}` : '';
  return `Seeing ${seen.appName} as ${seen.roleName}${who}. Nothing in ${seen.appName} can be changed until you stop.`;
};
/** What a phone shows of it, on one line; the whole sentence stays for a screen reader, and the person is in the select. */
export const SEEN_AS_SHORT = (roleName: string) => `Seeing as ${roleName}`;
/** Said once when the server answers that the role or person being seen as is gone. */
export const SEE_AS_ENDED = 'The role or person you were seeing this app as is no longer there, so you are back to designing.';
/** Said in its place when, once seeing has ended, the apps list says the designer no longer designs the app. */
export const seeAsNoDesignText = (app: string, role: string) => `You are no longer seeing ${app} as ${role}: you no longer design this app.`;
const NAME = 'Seeing as a role';

/** The navigation state of `Stop`: the Roles page focuses its heading, and seeing stops once the move has happened. */
interface StopState { savedRole: true; stopSeeing: number }
const stopOf = (state: unknown) => {
  const stopSeeing = typeof state === 'object' && state !== null ? (state as Partial<StopState>).stopSeeing : undefined;
  return typeof stopSeeing === 'number' ? stopSeeing : null;
};

/**
 * Drawn between the header and every page while the tab is seeing an app as a role: what is seen, who `is me` stands for,
 * and `Stop`. Its status line is there, empty, from the first draw; starting and choosing a person are said in it once
 * (not again as pages change). When seeing ends by itself the status line is shown where the banner was, saying why
 * once the apps list says whether the designer still designs the app, and stands until the page after the app's Roles
 * page.
 */
export function SeeAsBanner() {
  const { seeing, endings, endedApp, ended, announcements } = useSeeAsState();
  const { me } = useAuth();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const selectId = useId();
  // Only the designer who started it sees it; `AuthProvider` removes it for anyone else.
  const seen = seeing && me && me.userId === seeing.by ? seeing : null;
  // The endings already said and done with: one that happened before this banner was drawn is not said.
  const [said, setSaid] = useState(endings);
  const saying = said !== endings && endedApp !== null;
  // The ending whose answers read under the role are gone: until then the apps list in hand was read before the ending.
  const [clearedFor, setClearedFor] = useState(endings);
  const readAfter = clearedFor === endings;
  // Whether the designer still designs the app decides the words: read with the page's own read of the apps list, and
  // only from a read made after the ending (one from before may say they design it still).
  const apps = useQuery({ queryKey: APPS_KEY, queryFn: () => api<AppDef[]>('GET', '/api/apps'), enabled: saying && readAfter });
  const endedWords = !saying || !ended || !readAfter ? ''
    : apps.data ? (designsApp(apps.data, ended.appId) ? SEE_AS_ENDED : seeAsNoDesignText(ended.appName, ended.roleName))
      : apps.isError ? SEE_AS_ENDED : '';
  const handled = useRef(endings);
  // Where the words were said: they go at the next move from there.
  const arrived = useRef<string | null>(null);
  // What the status says of the start or the person chosen, and the starts and choices already said.
  const [announced, setAnnounced] = useState('');
  const heard = useRef(announcements);
  if (!seen && announced !== '') setAnnounced('');
  // The `Stop` whose move is under way: seeing stops when its move has happened, not before.
  const stopping = useRef<number | null>(null);
  const stops = useRef(0);

  // Set after the status has been drawn empty, so the words are heard.
  useEffect(() => {
    if (heard.current === announcements) return;
    heard.current = announcements;
    if (seen) setAnnounced(SEEN_AS_TEXT(seen));
  }, [announcements, seen]);

  // The move `Stop` asked for has happened (a leave question may have held it, and Stay keeps everything as it was): seeing
  // stops, and every answer read under the role goes, what is on screen being read again.
  const stopNow = stopOf(location.state);
  useEffect(() => {
    if (stopNow === null || stopNow !== stopping.current) return;
    stopping.current = null;
    seeAs.stop();
    void queryClient.resetQueries();
  }, [stopNow, queryClient]);

  // Ending by itself: what was read under the role goes, and the page is the app's Roles page, its heading focused.
  useEffect(() => {
    if (handled.current === endings || endedApp === null) return;
    handled.current = endings;
    arrived.current = null;
    queryClient.clear();
    setClearedFor(endings);
    navigate(rolesPath(endedApp), { state: SAVED_ROLE });
  }, [endings, endedApp, queryClient, navigate]);

  useEffect(() => {
    if (!saying || endedApp === null) return;
    if (arrived.current === null) {
      if (location.pathname === rolesPath(endedApp)) arrived.current = location.pathname;
    } else if (location.pathname !== arrived.current) {
      setSaid(endings);
      arrived.current = null;
    }
  }, [saying, location.pathname, endedApp, endings]);

  if (!seen && !saying) return null;

  function choose(e: ChangeEvent<HTMLSelectElement>) {
    if (!seen) return;
    seeAs.as(seen.people.find((p) => p.userId === e.target.value) ?? null);
    // Every answer read for the last person goes, and what is on screen is read again for this one.
    void queryClient.resetQueries();
  }

  function stop() {
    if (!seen) return;
    stops.current += 1;
    stopping.current = stops.current;
    const state: StopState = { ...SAVED_ROLE, stopSeeing: stops.current };
    navigate(rolesPath(seen.appId), { state });
  }

  return (
    <>
      {/* Shown, as the band was, while it says why seeing ended; heard only, beside the band, while seeing. */}
      <p role="status" aria-label={NAME} className={saying && endedWords !== '' ? 'see-as-ended' : 'sr-only'}>{saying ? endedWords : seen ? announced : ''}</p>
      {seen ? (
        <section className="see-as" aria-label={NAME}>
          <p className="see-as-text">
            <span className="see-as-full">{SEEN_AS_TEXT(seen)}</span>
            <span className="see-as-short" aria-hidden="true">{SEEN_AS_SHORT(seen.roleName)}</span>
          </p>
          <div className="see-as-controls">
            <label htmlFor={selectId}>Seeing as</label>
            <select id={selectId} value={seen.userId ?? ''} onChange={choose}>
              <option value="">Yourself</option>
              {seen.people.map((p) => <option key={p.userId} value={p.userId}>{p.name}</option>)}
            </select>
            <button type="button" onClick={stop}>Stop</button>
          </div>
        </section>
      ) : null}
    </>
  );
}
