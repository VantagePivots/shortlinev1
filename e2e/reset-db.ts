// Drops and recreates the end-to-end database. Run before the API starts (see playwright.config.ts).
import pg from 'pg';
import { databaseUrls } from './urls.ts';

const { admin, name } = databaseUrls();
const client = new pg.Client({ connectionString: admin });
await client.connect();
try {
  await client.query(`drop database if exists ${name} with (force)`);
  await client.query(`create database ${name}`);
} finally {
  await client.end();
}
