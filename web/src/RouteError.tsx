import type { ReactNode } from 'react';
import { Link, type RouteObject } from 'react-router-dom';
import { Page } from './ui';

/** Shown in place of a page that failed while drawing. It says nothing of the failure itself. */
export function RouteError({ reload = () => window.location.reload() }: { reload?(): void }) {
  return (
    <Page title="Something went wrong.">
      <div className="actions">
        <button type="button" className="primary" onClick={reload}>Reload</button>
        <Link className="button" to="/apps">Back to your apps</Link>
      </div>
    </Page>
  );
}

/** The app's one route: it takes every address, the app's own routes decide the rest, and a page that fails shows `RouteError`. */
export function appRoute(element: ReactNode): RouteObject {
  return { path: '*', element, errorElement: <RouteError /> };
}
