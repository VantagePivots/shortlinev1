/**
 * What the browser tests let through of what a page logs. Every test fails if the page raised an uncaught error or logged
 * a console error, which a person never sees; only the two things below are let through, and only for the app's own
 * `/api/` paths.
 *
 * - A 4xx or 5xx answer from the API, which the app handles and shows, is logged by the browser as a failed resource load.
 * - A fetch that leaving the page (a reload, a move to another address) cancelled: WebKit reports it as a page error of
 *   its own, with no uncaught error or unhandled rejection in the app (the client catches every failed fetch). Nobody
 *   sees it, and it can happen to any request still out when a test navigates.
 *
 * A script or stylesheet that fails to load, a warning from the app, or a cancelled fetch for any other path still fails.
 */
const failedLoad = /^Failed to load resource: the server responded with a status of [45]\d\d\b/;
const cancelledFetch = /^Fetch API cannot load (\S+) due to access control checks\.$/;

export type PageLog = { kind: 'console' | 'pageerror'; text: string; url: string };

const apiPath = (url: string): boolean => {
  try {
    return new URL(url).pathname.startsWith('/api/');
  } catch {
    return false;
  }
};

/** True for a log line the tests ignore. `url` is the message's source for a console error; the fetch's own for a page error. */
export function letThrough({ kind, text, url }: PageLog): boolean {
  if (kind === 'console') return failedLoad.test(text) && apiPath(url);
  const match = cancelledFetch.exec(text.trim());
  return match !== null && apiPath(match[1]!);
}
