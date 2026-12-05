import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createPool, type Pool } from '../src/db.js';
import { runMigrations } from '../src/migrate.js';
import { MemoryMailer } from '../src/mail/mailer.js';

const DEFAULT_TEST_DATABASE_URL = 'postgres://shortline:shortline@localhost:5432/shortline';

export interface Harness {
  pool: Pool;
  app: FastifyInstance;
  mailer: MemoryMailer;
  close(): Promise<void>;
}

async function dropDatabase(adminUrl: string, dbName: string): Promise<void> {
  const admin = createPool(adminUrl);
  try {
    await admin.query(`drop database if exists ${dbName} with (force)`);
  } finally {
    await admin.end();
  }
}

export async function makeHarness(): Promise<Harness> {
  const adminUrl = process.env.TEST_DATABASE_URL ?? DEFAULT_TEST_DATABASE_URL;
  const dbName = `shortline_test_${randomBytes(6).toString('hex')}`;

  const admin = createPool(adminUrl);
  try {
    await admin.query(`create database ${dbName}`);
  } finally {
    await admin.end();
  }

  let pool: Pool | undefined;
  let app: FastifyInstance | undefined;
  try {
    const url = new URL(adminUrl);
    url.pathname = `/${dbName}`;
    pool = createPool(url.toString());
    await runMigrations(pool);
    const mailer = new MemoryMailer();
    const config = loadConfig({ DATABASE_URL: url.toString() });
    app = buildApp({ pool, mailer, config });
    const openPool = pool;
    const openApp = app;
    return {
      pool: openPool,
      app: openApp,
      mailer,
      async close() {
        await openApp.close();
        await openPool.end();
        await dropDatabase(adminUrl, dbName);
      },
    };
  } catch (err) {
    await app?.close().catch(() => undefined);
    await pool?.end().catch(() => undefined);
    await dropDatabase(adminUrl, dbName);
    throw err;
  }
}

/**
 * Registers an afterEach hook that closes every harness made through the
 * returned function, so a failing assertion cannot leave a database behind.
 * Call once at the top of a test file.
 */
export function trackHarnesses(): () => Promise<Harness> {
  const open: Harness[] = [];
  afterEach(async () => {
    const toClose = open.splice(0);
    for (const h of toClose) await h.close();
  });
  return async () => {
    const h = await makeHarness();
    open.push(h);
    return h;
  };
}
