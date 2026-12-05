export interface Config {
  databaseUrl: string;
  port: number;
  publicUrl: string;
  cookieSecure: boolean;
  /** True only when SHORTLINE_DEV=1. Turns on development-only routes and allows cookies without Secure. */
  devMode: boolean;
}

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required');
  const port = env.PORT ? Number(env.PORT) : 3000;
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PORT must be a valid port number');
  const devMode = env.SHORTLINE_DEV === '1';
  // Emailed links are built from this, so a real server must say where it is reached.
  const publicUrl = env.PUBLIC_URL || (devMode ? 'http://localhost:5173' : undefined);
  if (!publicUrl) throw new Error('PUBLIC_URL is required unless SHORTLINE_DEV=1');
  return {
    databaseUrl,
    port,
    publicUrl,
    cookieSecure: !devMode,
    devMode,
  };
}
