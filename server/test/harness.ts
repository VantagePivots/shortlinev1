import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createPool, type Pool } from '../src/db.js';
import { MemoryMailer } from '../src/mail/mailer.js';

const DEFAULT_TEST_DATABASE_URL = 'postgres://shortline:shortline@localhost:5432/shortline';

export interface Harness {
  pool: Pool;
  app: FastifyInstance;
  mailer: MemoryMailer;
  close(): Promise<void>;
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

  const url = new URL(adminUrl);
  url.pathname = `/${dbName}`;
  const pool = createPool(url.toString());
  const mailer = new MemoryMailer();
  const config = loadConfig({ DATABASE_URL: url.toString() });
  const app = buildApp({ pool, mailer, config });

  return {
    pool,
    app,
    mailer,
    async close() {
      await app.close();
      await pool.end();
      const dropper = createPool(adminUrl);
      try {
        await dropper.query(`drop database if exists ${dbName} with (force)`);
      } finally {
        await dropper.end();
      }
    },
  };
}
