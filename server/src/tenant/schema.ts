import type { PoolClient } from '../db.js';
import { quoteIdent, schemaName } from './names.js';

export async function createTenantSchema(client: PoolClient, accountId: string): Promise<void> {
  await client.query(`create schema ${quoteIdent(schemaName(accountId))}`);
}
