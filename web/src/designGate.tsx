import { useEffect, useRef, useState, type ReactElement } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import type { AppDef } from '@shortline/shared';
import { pausedRefusal } from '@shortline/shared/billing';
import { designsApp } from './access';
import { usePausedWords } from './account/api';
import { useSeeingAs } from './roles/seeAs';
import { api, ApiFailure } from './api/client';
import { isSessionEnded } from './auth/session';
import { APPS_KEY } from './apps/AppListPage';
import { APPS_UNREAD } from './apps/AppPage';
import { holdProps } from './tables/hold';
import { failureMessage } from './tables/saveFailure';
import { NotFound } from './tables/TablePage';
import { Page } from './ui';

export interface DesignGateOptions {
  /** The heading of the page while the apps list cannot be read. */
  title: string;
  /** Set when the page was reached by a Try again of its own (its button is gone): focus goes to what is drawn next. */
  retried?: boolean;
  /** Other reads of the page that are out: the apps' Try again is held while they are, too. */
  busy?: boolean;
  /** The page was arrived at with focus to go to its heading: the not-found page drawn in its place takes it instead. */
  focus?: boolean;
  /** Reads the page's other failed reads again with the apps list. */
  alsoRetry?(): void;
}

export interface DesignGate {
  apps: UseQueryResult<AppDef[]>;
  /** The app as the apps list names it, once read. */
  app: AppDef | undefined;
  /** Whether the reader designs the app (`designsApp`): false until the apps list has been read. */
  design: boolean;
  /** Whether the apps list is still being read for the first time. */
  waiting: boolean;
  /** Set once a Try again of the page was pressed: the page puts focus on its heading when it is drawn. */
  retried: boolean;
  /** A Try again of the page's own reads was pressed. */
  markRetried(): void;
  /**
   * What the page draws in its place, or null: `NotFound` to someone who does not design the app (`page` for an app
   * they hold a role in, `app` otherwise), taking focus after a Try again; or, while the apps list cannot be read, the
   * failure with a held Try again.
   */
  element: ReactElement | null;
}

/**
 * The gate of a design page of an app: the apps list says whether the reader designs it. Until it has been read no design
 * control is drawn and no design request is sent; a reader who does not design the app is told the page is not there.
 */
export function useDesignGate(appId: string, { title, retried: retriedBefore = false, busy = false, focus = false, alsoRetry }: DesignGateOptions): DesignGate {
  const apps = useQuery({ queryKey: APPS_KEY, queryFn: () => api<AppDef[]>('GET', '/api/apps') });
  const [retried, setRetried] = useState(retriedBefore);
  // Whether the reader designs the app also follows what the tab is seeing it as: the page is drawn again when that changes.
  useSeeingAs();
  const design = designsApp(apps.data, appId);
  const app = apps.data?.find((a) => a.id === appId);
  const fetching = apps.isFetching || busy;
  const paused = usePausedWords();

  let element: ReactElement | null = null;
  if (app && designsWhenOpen(app)) {
    // Someone who designs the app but not while the account is paused is told that, as a form tells them; until the
    // standing has been read, without whom to ask.
    element = <PausedDesign title={title} app={app} words={paused ?? pausedRefusal({ owner: true }, null)} takeFocus={retried || focus} />;
  } else if (apps.data && !design) {
    // An app the reader holds no place in is not there for them; in one they hold a role in, this page is not.
    const held = apps.data.some((a) => a.id === appId);
    element = <NotFound what={held ? 'page' : 'app'} backTo="/apps" backLabel="Back to your apps" takeFocus={retried || focus} />;
  } else if (apps.isError && !apps.data && !isSessionEnded(apps.error)) {
    const tryAgain = () => {
      if (fetching) return;
      setRetried(true);
      void apps.refetch();
      alsoRetry?.();
    };
    element = (
      <Page title={title}>
        {/* A new alert for each failure, so the same words are said again. */}
        <p key={apps.errorUpdatedAt} role="alert" className="form-alert">{`${APPS_UNREAD} ${failureMessage(apps.error)}`}</p>
        <button type="button" className="tap" {...holdProps(fetching)} onClick={tryAgain}>Try again</button>
      </Page>
    );
  }

  return { apps, app, design, waiting: apps.data === undefined && !apps.isError, retried, markRetried: () => setRetried(true), element };
}

/** Whether the reader would design `app` but for the account being paused (the server sends `frozen` only then). */
export function designsWhenOpen(app: AppDef): boolean {
  if (!app.frozen) return false;
  const { frozen: _frozen, ...open } = app;
  return designsApp([open], app.id);
}

/**
 * A design page of an app, in a paused account, for a reader who would design it but for that: why nothing can be
 * changed, in place of the page, as the pages under `useDesignGate` say it. Until the standing has been read, without
 * whom to ask.
 */
export function PausedDesignPage({ title, app, takeFocus }: { title: string; app: AppDef; takeFocus: boolean }) {
  const paused = usePausedWords();
  return <PausedDesign title={title} app={app} words={paused ?? pausedRefusal({ owner: true }, null)} takeFocus={takeFocus} />;
}

/** A design page while the account is paused: why nothing can be changed, in place of the page. */
function PausedDesign({ title, app, words, takeFocus }: { title: string; app: AppDef; words: string; takeFocus: boolean }) {
  const heading = useRef<HTMLHeadingElement>(null);
  // As first drawn: a heading that took focus stays one that can hold it.
  const [focusing] = useState(takeFocus);
  useEffect(() => {
    if (focusing) heading.current?.focus();
  }, []); // once, as the page is drawn
  return (
    <Page title={title} headingRef={focusing ? heading : undefined}>
      <p className="limit-words">{words}</p>
      <Link className="button" to={`/apps/${app.id}`}>{`Back to ${app.name}`}</Link>
    </Page>
  );
}

/** True for an answer that the reader may not do this to the app: on a design page, that they may no longer design it. */
export const lostDesign = (err: unknown): boolean => err instanceof ApiFailure && err.code === 'forbidden';

/**
 * A design read or save answered that the reader may not design the app (`at`: when that answer came, or 0 for none): they
 * may have lost their place in it while the page was open. The apps list is read again, once for each such answer, so the
 * gate can say whether the page is still theirs.
 */
export function useAppsAgainOn(at: number): void {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (at > 0) void queryClient.invalidateQueries({ queryKey: APPS_KEY });
  }, [at, queryClient]);
}
