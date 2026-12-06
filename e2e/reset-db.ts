// Drops and recreates the end-to-end database and empties its files directory. Run before the API starts (see playwright.config.ts).
import { rm } from 'node:fs/promises';
import pg from 'pg';
import { databaseUrls, filesDir } from './urls.ts';

const { admin, name } = databaseUrls();
const client = new pg.Client({ connectionString: admin });
await client.connect();
try {
  await client.query(`drop database if exists ${name} with (force)`);
  await client.query(`create database ${name}`);
} finally {
  await client.end();
}

// The files of earlier runs have no rows left to name them, so nothing would ever sweep them.
await rm(filesDir(), { recursive: true, force: true });
