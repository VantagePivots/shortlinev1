const DEFAULT_ADMIN_URL = 'postgres://shortline:shortline@localhost:5432/shortline';

/** The server the e2e database lives on, and the database's own name and URL. */
export function databaseUrls(env: NodeJS.ProcessEnv = process.env): { admin: string; name: string; url: string } {
  const admin = env.TEST_DATABASE_URL ?? DEFAULT_ADMIN_URL;
  const name = 'shortline_e2e';
  const url = new URL(admin);
  url.pathname = `/${name}`;
  return { admin, name, url: url.toString() };
}
