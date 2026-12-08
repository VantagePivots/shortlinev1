// The stage's example of people in an app: the workshop (reporting.ts) with a person field on Work Orders, a rollup of
// Cost on Equipment, two roles, and four people of the account who hold them, or nothing.
import type { FastifyInstance } from 'fastify';
import { ReadGate } from '../src/records/readGate.js';
import type { Me, RecordDto, RoleDef, TableRule } from '@shortline/shared';
import type { AccessContext } from '../src/access/authorize.js';
import { resolveAppContext } from '../src/access/context.js';
import { setMemberRole } from '../src/accounts/people.js';
import { createRole } from '../src/roles/service.js';
import { addField } from '../src/schema/service.js';
import type { Harness } from './harness.js';
import { buildWorkshop, type Workshop } from './reporting.js';

export interface Member { userId: string; cookie: string; me: Me }
export interface Crew {
  w: Workshop;                                 // Equipment and Work Orders (reporting.ts); the owner is named Ben Calaway
  assigned: string;                            // Work Orders' person field, Assigned To
  totalCost: string;                           // Equipment's rollup Total cost: the sum of Work Orders' Cost
  people: { miguel: Member; dana: Member; rosa: Member; nobody: Member };   // Miguel Ortiz and Dana Reyes hold Shop crew, Rosa Lind holds Office, `nobody` no role
  roles: { crew: RoleDef; office: RoleDef };
  o: { leak: RecordDto; filter: RecordDto; seat: RecordDto; tyres: RecordDto };
  ctxOf(m: Member): Promise<AccessContext>;
  as(m: Member | { cookie: string } | null): (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object) => ReturnType<FastifyInstance['inject']>;
}

const rule = (parts: Partial<TableRule>): TableRule =>
  ({ add: false, change: false, delete: false, export: false, fields: {}, records: null, ...parts });

/** Shop crew: Work Orders viewed and changed where Assigned To is me, Cost hidden, Due read-only, exported; Equipment viewed only, not exported. Office: everything on both tables, nothing hidden, every record. */
export async function buildCrew(make: () => Promise<Harness>): Promise<Crew> {
  const w = await buildWorkshop(make);
  const { h } = w;
  const assigned = (await addField(h.pool, w.ctx, w.workOrders.id, { name: 'Assigned To', type: 'user' })).id;
  const totalCost = (await addField(h.pool, w.ctx, w.equipment.id, { name: 'Total cost', type: 'rollup',
    config: { childTableId: w.workOrders.id, linkFieldId: w.f.machine, fn: 'sum', targetFieldId: w.f.cost } })).id;
  await w.reload();

  const join = async (email: string, name: string | null): Promise<Member> => {
    const made = await h.invitedMember(w.cookie, email);
    await h.pool.query('update core.users set name = $2 where id = $1', [made.userId, name]);
    return { ...made, me: { userId: made.userId, email, accountId: w.ctx.accountId, accountName: 'Test Farm', isOwner: false } };
  };
  await h.pool.query('update core.users set name = $2 where id = $1', [w.ctx.userId, 'Ben Calaway']);
  const people = {
    miguel: await join('miguel@example.com', 'Miguel Ortiz'),
    dana: await join('dana@example.com', 'Dana Reyes'),
    rosa: await join('rosa@example.com', 'Rosa Lind'),
    nobody: await join('nobody@example.com', null),
  };

  const wo = w.workOrders.id;
  const eq = w.equipment.id;
  const roles = {
    crew: await createRole(h.pool, w.ctx, { name: 'Shop crew', tables: {
      [wo]: rule({ change: true, export: true, fields: { [w.f.cost]: 'hidden', [w.f.due]: 'readOnly' },
        records: { match: 'all', conditions: [{ fieldId: assigned, op: 'isMe', value: null }] } }),
      [eq]: rule({}),
    } }, new ReadGate()),
    office: await createRole(h.pool, w.ctx, { name: 'Office', tables: {
      [wo]: rule({ add: true, change: true, delete: true, export: true }),
      [eq]: rule({ add: true, change: true, delete: true, export: true }),
    } }, new ReadGate()),
  };
  await setMemberRole(h.pool, w.ctx, people.miguel.userId, { role: roles.crew.id });
  await setMemberRole(h.pool, w.ctx, people.dana.userId, { role: roles.crew.id });
  await setMemberRole(h.pool, w.ctx, people.rosa.userId, { role: roles.office.id });

  const order = (title: string, machine: RecordDto, status: string, due: string, cost: string, who: Member | null) =>
    w.store.create(w.ctx, w.workOrders, { [w.f.title]: title, [w.f.machine]: machine.id, [w.f.status]: status, [w.f.due]: due,
      [w.f.cost]: cost, [assigned]: who?.userId ?? null });
  const o = {
    leak: await order('Hydraulic leak', w.m.jd, 'Open', '2026-12-10', '1250.5', people.miguel),
    filter: await order('Replace filter', w.m.jd, 'Waiting', '2026-12-20', '300', people.miguel),
    seat: await order('Seat cushion', w.m.kubota, 'Open', '2026-12-12', '0.1', people.dana),
    tyres: await order('Tyres', w.m.kubota, 'Done', '2026-11-30', '400', null),
  };

  return {
    w, assigned, totalCost, people, roles, o,
    ctxOf: (m) => resolveAppContext(h.pool, m.me, w.appId),
    as: (m) => (method, url, payload) =>
      // A request made with options answers a promise of the response; the type named is the chain that extends it.
      h.app.inject({ method, url, ...(m ? { headers: { cookie: m.cookie } } : {}), ...(payload ? { payload } : {}) }) as ReturnType<FastifyInstance['inject']>,
  };
}
