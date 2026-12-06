import { todayIn } from '@shortline/shared/forms';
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
