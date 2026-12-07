import { useEffect, useId, useRef, useState, type ChangeEvent } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../auth/AuthProvider';
import { rolesPath, SAVED_ROLE } from './RolesPage';
import { seeAs, useSeeAsState, type SeeingAs } from './seeAs';

/** What the banner says: the app, the role, and the person `is me` stands for when one is chosen. */
export const SEEN_AS_TEXT = (seen: Pick<SeeingAs, 'appName' | 'roleName' | 'userName'>) =>
  `Seeing ${seen.appName} as ${seen.roleName}${seen.userName ? `, as ${seen.userName}` : ''}. Nothing can be changed.`;
/** Said once when the server answers that the role or person being seen as is gone. */
export const SEE_AS_ENDED = 'The role or person you were seeing this app as is no longer there, so you are back to designing.';
const NAME = 'Seeing as a role';

/**
 * Drawn between the header and every page while the tab is seeing an app as a role: what is seen, who `is me` stands for,
 * and `Stop`. Its status line is there from the start, so that when seeing ends by itself the words are heard; they stay
 * until the page after the app's Roles page.
 */
export function SeeAsBanner() {
  const { seeing, endings, endedApp } = useSeeAsState();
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
  const handled = useRef(endings);
  // Where the words were said: they go at the next move from there.
  const arrived = useRef<string | null>(null);

  // Ending by itself: what was read under the role goes, and the page is the app's Roles page, its heading focused.
  useEffect(() => {
    if (handled.current === endings || endedApp === null) return;
    handled.current = endings;
    arrived.current = null;
    queryClient.clear();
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
    seeAs.stop();
    queryClient.clear();
    navigate(rolesPath(seen.appId), { state: SAVED_ROLE });
  }

  return (
    <>
      <p role="status" aria-label={NAME} className="sr-only">{saying ? SEE_AS_ENDED : ''}</p>
      {seen ? (
        <section className="see-as" aria-label={NAME}>
          <p className="see-as-text">{SEEN_AS_TEXT(seen)}</p>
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
