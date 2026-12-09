// How many bytes of files an account may hold: the server's configured quota, and for an account that has never paid
// (a trial, or one paused because its trial ended) no more than the trial's own limit, so a free account cannot fill the disk.
import { STORAGE_FULL, STORAGE_FULL_TRIAL, TRIAL_FILE_QUOTA_BYTES } from '@shortline/shared/files';
import { billingOf } from '../billing/standing.js';
import type { Config } from '../config.js';
import type { Queryable } from '../schema/load.js';

export interface FileQuota { bytes: number; words: string }

/** The account's quota, and the words a person is told at it. */
export async function fileQuotaOf(q: Queryable, accountId: string, config: Pick<Config, 'accountFileQuotaBytes'>): Promise<FileQuota> {
  const b = await billingOf(q, accountId);
  const neverPaid = b.state === 'trial' || (b.state === 'paused' && b.pausedWhy === 'trial');
  if (neverPaid && TRIAL_FILE_QUOTA_BYTES < config.accountFileQuotaBytes) return { bytes: TRIAL_FILE_QUOTA_BYTES, words: STORAGE_FULL_TRIAL };
  return { bytes: config.accountFileQuotaBytes, words: STORAGE_FULL };
}
