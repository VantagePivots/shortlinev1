import type { TemplateDef } from './model.js';

export const equipment: TemplateDef = {
  id: 'equipment',
  name: 'Equipment and work orders',
  about: 'Keep a list of your machines and the work done on each, and see what is due, what is overdue and what each machine has cost.',
  appName: 'Shop',
  tables: [
    { key: 'equipment', name: 'Equipment',
      fields: [
        { name: 'Name', type: 'text', required: true },
        { name: 'Make', type: 'text' },
        { name: 'Serial number', type: 'text' },
        { name: 'Year', type: 'number' },
        { name: 'Status', type: 'choice', options: ['Active', 'Sold'] },
        { name: 'Last service', type: 'date' },
        { name: 'Service due', type: 'formula', formula: '[Last service] + 180' },
        { name: 'Overdue', type: 'formula', formula: '[Service due] < today()' },
        { name: 'Work orders', type: 'rollup', from: 'orders', link: 'Equipment', fn: 'count' },
        { name: 'Total cost', type: 'rollup', from: 'orders', link: 'Equipment', fn: 'sum', field: 'Cost' },
      ],
      examples: [
        { key: 'jd', values: { Name: 'JD 8245R', Make: 'John Deere', 'Serial number': '1RW8245RCJD012345', Year: '2019', Status: 'Active', 'Last service': { days: -200 } } },
        { key: 'kubota', values: { Name: 'Kubota M7', Make: 'Kubota', 'Serial number': 'KBUM7172TL3001187', Year: '2021', Status: 'Active', 'Last service': { days: -45 } } },
        { key: 'swather', values: { Name: 'MacDon M155 swather', Make: 'MacDon', 'Serial number': '231877-14', Year: '2014', Status: 'Active', 'Last service': { days: -120 } } },
      ] },
    { key: 'orders', name: 'Work Orders',
      fields: [
        { name: 'Title', type: 'text', required: true },
        { name: 'Work order no.', type: 'autonumber', prefix: 'WO-', digits: 4, next: 1 },
        { name: 'Equipment', type: 'link', to: 'equipment' },
        { name: 'Status', type: 'choice', options: ['Open', 'Waiting', 'Done'] },
        { name: 'Assigned to', type: 'user' },
        { name: 'Due', type: 'date' },
        { name: 'Cost', type: 'number' },
        { name: 'Notes', type: 'text' },
        { name: 'Serial number', type: 'lookup', link: 'Equipment', field: 'Serial number' },
      ],
      examples: [
        { values: { Title: 'Hydraulic leak at the rear remote', Equipment: { ref: 'jd' }, Status: 'Open', Due: { days: -3 }, Cost: '1250.50' } },
        { values: { Title: 'Replace fuel filters', Equipment: { ref: 'jd' }, Status: 'Waiting', Due: { days: 5 }, Cost: '86.40', Notes: 'Filters on order' } },
        { values: { Title: 'Seat cushion', Equipment: { ref: 'kubota' }, Status: 'Open', Due: { days: -1 }, Cost: '142' } },
        { values: { Title: 'Front tires', Equipment: { ref: 'kubota' }, Status: 'Done', Due: { days: 0 }, Cost: '2480' } },
        { values: { Title: 'Sickle sections and guards', Equipment: { ref: 'swather' }, Status: 'Open', Due: { days: 14 }, Cost: '318.75' } },
      ] },
  ],
  forms: [
    { table: 'orders', name: 'New work order', fields: [
      { field: 'Work order no.' }, { field: 'Equipment', keep: true }, { field: 'Title' }, { field: 'Assigned to' }, { field: 'Due' }, { field: 'Cost' }, { field: 'Notes' },
      { field: 'Status', hidden: true, default: 'Open' }, { field: 'Serial number' },
    ] },
  ],
  reports: [
    { table: 'orders', name: 'Open work orders by machine', home: true, kind: 'list',
      conditions: [{ field: 'Status', op: 'isNot', value: 'Done' }],
      columns: ['Work order no.', 'Title', 'Status', 'Due', 'Cost'], sort: [{ field: 'Due', dir: 'asc' }], groupBy: { field: 'Equipment' }, totals: [{ field: 'Cost', fn: 'sum' }] },
    { table: 'orders', name: 'Overdue work orders', home: true, kind: 'list',
      conditions: [{ field: 'Status', op: 'isNot', value: 'Done' }, { field: 'Due', op: 'before', value: { period: 'today' } }],
      columns: ['Work order no.', 'Title', 'Due', 'Cost'], sort: [{ field: 'Due', dir: 'asc' }], groupBy: { field: 'Equipment' }, totals: [{ field: 'Cost', fn: 'sum' }] },
    { table: 'orders', name: 'Cost by machine this year', home: true, kind: 'summary',
      conditions: [{ field: 'Due', op: 'is', value: { period: 'thisYear' } }],
      groups: [{ field: 'Equipment' }], values: [{ field: 'Cost', fn: 'sum' }], chart: { type: 'bar', value: 1 } },
    { table: 'orders', name: 'Open work orders by status', home: true, kind: 'summary',
      conditions: [{ field: 'Status', op: 'isNot', value: 'Done' }],
      groups: [{ field: 'Status' }], chart: { type: 'pie', value: 0 } },
    { table: 'orders', name: 'My open work orders', kind: 'list',
      conditions: [{ field: 'Assigned to', op: 'isMe', value: null }, { field: 'Status', op: 'isNot', value: 'Done' }],
      columns: ['Work order no.', 'Title', 'Equipment', 'Status', 'Due'], sort: [{ field: 'Due', dir: 'asc' }] },
  ],
  // Made off: the shop turns it on once its work orders are given to the people who should hear of them.
  automations: [
    { table: 'orders', name: 'Tell the shop about overdue work orders', enabled: false,
      trigger: { kind: 'schedule', repeat: { every: 'day' }, at: '06:00', each: true },
      conditions: [
        { field: 'Due', op: 'before', value: { period: 'today' } }, { field: 'Status', op: 'isNot', value: 'Done' },
        { field: 'Assigned to', op: 'notEmpty', value: null }],
      actions: [{ kind: 'email', to: ['Assigned to'], subject: 'Overdue: {Title}', body: 'Machine: {Equipment}\nDue: {Due}' }] },
  ],
};
