import type { DateBucket } from '@shortline/shared';
import { BUCKETS, addDays, bucketStart } from '@shortline/shared/dates';
import { todayIn } from '@shortline/shared/forms';
import { bucketSql } from '../src/records/reportSql.js';
import { trackHarnesses } from './harness.js';

const makeHarness = trackHarnesses();

test("the server's today in an account's zone is the database's, at midnight, across daylight saving and far from the server", async () => {
  const h = await makeHarness();
  const zones = ['UTC', 'America/Los_Angeles', 'America/St_Johns', 'Pacific/Kiritimati', 'Pacific/Pago_Pago', 'Pacific/Auckland',
    'Asia/Kathmandu', 'Australia/Lord_Howe', 'Europe/London', 'America/Sao_Paulo', 'Asia/Beirut'];
  const instants = ['2026-12-31T23:59:59Z', '2027-01-01T00:00:00Z', '2026-03-08T09:59:59Z', '2026-03-08T10:00:00Z', '2026-11-01T08:30:00Z',
    '2026-10-25T00:59:59Z', '2026-10-25T01:00:00Z', '2026-04-05T12:30:00Z', '2024-02-29T11:00:00Z', '2026-06-30T23:30:00Z', '2026-12-08T10:15:00Z'];
  const pairs = zones.flatMap((zone) => instants.map((at) => ({ zone, at })));
  const { rows } = await h.pool.query<{ zone: string; at: string; today: string }>(
    `select p.zone, p.at, (p.at::timestamptz at time zone p.zone)::date::text as today
       from unnest($1::text[], $2::text[]) as p(zone, at)`, [pairs.map((x) => x.zone), pairs.map((x) => x.at)]);
  for (const r of rows) expect(todayIn(r.zone, new Date(r.at)), `${r.zone} ${r.at}`).toBe(r.today);
});

test('the database puts every day of four years, and the edges of the calendar, in the same bucket as the shared rule', async () => {
  const h = await makeHarness();
  const days: string[] = [];
  for (let d = '2023-12-25'; d <= '2028-01-07'; d = addDays(d, 1)) days.push(d);
  days.push('0001-01-07', '0001-12-31', '1582-10-15', '1900-02-28', '2000-02-29', '9999-12-31');
  for (const bucket of BUCKETS) {
    const { rows } = await h.pool.query<{ d: string; b: string }>(
      `select d::text as d, ${bucketSql('d', bucket as DateBucket)}::text as b from unnest($1::date[]) as d`, [days]);
    const wrong = rows.filter((r) => r.b !== bucketStart(r.d, bucket as DateBucket));
    expect(wrong, bucket).toEqual([]);
  }
});

test("in a session far from UTC, and in the first week of the calendar, the database's buckets are still the shared rule's", async () => {
  const h = await makeHarness();
  const days: string[] = [];
  for (let d = '0001-01-01'; d <= '0001-01-15'; d = addDays(d, 1)) days.push(d);
  for (let d = '2026-12-20'; d <= '2027-01-10'; d = addDays(d, 1)) days.push(d);
  days.push('2026-03-08', '2026-03-29', '2026-10-25', '2026-11-01', '9999-12-31');
  const c = await h.pool.connect();
  try {
    for (const zone of ['Pacific/Kiritimati', 'Pacific/Pago_Pago', 'Asia/Kathmandu', 'America/St_Johns']) {
      await c.query(`set time zone '${zone}'`);
      for (const bucket of BUCKETS) {
        const { rows } = await c.query<{ d: string; b: string }>(
          `select d::text as d, ${bucketSql('d', bucket)}::text as b from unnest($1::date[]) as d`, [days]);
        expect(rows.length).toBe(days.length);
        expect(rows.filter((r) => r.b !== bucketStart(r.d, bucket)), `${zone} ${bucket}`).toEqual([]);
      }
    }
  } finally {
    await c.query('reset time zone');
    c.release();
  }
});
