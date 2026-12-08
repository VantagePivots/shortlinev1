import type { TemplateDef } from './model.js';

export const farmUnits: TemplateDef = {
  id: 'farm-units',
  name: 'Farm units and yield',
  about: 'Keep your farm units, what each one grew and what came off it, with the yield per acre of each unit and crop over the last 12 months and how much of each crop you hold.',
  appName: 'Farm',
  tables: [
    { key: 'units', name: 'Farm Units',
      fields: [
        { name: 'Name', type: 'text', required: true },
        { name: 'Acres', type: 'number' },
        { name: 'Irrigation', type: 'choice', options: ['Center pivot', 'Wheel line', 'Drip', 'Rill', 'Dryland'] },
        { name: 'Tons harvested', type: 'rollup', from: 'harvest', link: 'Farm unit', fn: 'sum', field: 'Tons' },
      ],
      examples: [
        { key: 'north', values: { Name: 'North 40', Acres: '40', Irrigation: 'Wheel line' } },
        { key: 'south', values: { Name: 'South 80', Acres: '80', Irrigation: 'Center pivot' } },
        { key: 'circle', values: { Name: 'Circle 12', Acres: '125', Irrigation: 'Center pivot' } },
      ] },
    { key: 'crops', name: 'Crops',
      fields: [
        { name: 'Name', type: 'text', required: true },
        { name: 'Tons harvested', type: 'rollup', from: 'harvest', link: 'Crop', fn: 'sum', field: 'Tons' },
        { name: 'Tons sold', type: 'number' },
        { name: 'Tons on hand', type: 'formula', formula: '[Tons harvested] - if(isblank([Tons sold]), 0, [Tons sold])' },
      ],
      examples: [
        { key: 'potatoes', values: { Name: 'Potatoes', 'Tons sold': '1800' } },
        { key: 'corn', values: { Name: 'Sweet corn', 'Tons sold': '310.5' } },
        { key: 'wheat', values: { Name: 'Wheat' } },
      ] },
    { key: 'harvest', name: 'Harvest',
      fields: [
        { name: 'Date', type: 'date', required: true },
        { name: 'Farm unit', type: 'link', to: 'units', required: true },
        { name: 'Crop', type: 'link', to: 'crops', required: true },
        { name: 'Tons', type: 'number', required: true },
        // Each harvest is over its own unit's acres, so a yield is added up over the harvests of a season, never over every
        // harvest ever entered. Shown to three decimal places; blank when the unit has no acres.
        { name: 'Acres', type: 'lookup', link: 'Farm unit', field: 'Acres' },
        { name: 'Tons per acre', type: 'formula', formula: 'round([Tons] / [Acres], 3)' },
        { name: 'Notes', type: 'text' },
      ],
      examples: [
        { values: { Date: { yearly: '10-02' }, 'Farm unit': { ref: 'circle' }, Crop: { ref: 'potatoes' }, Tons: '2187.5', Notes: 'Russet Burbank, to storage' } },
        { values: { Date: { yearly: '10-04' }, 'Farm unit': { ref: 'circle' }, Crop: { ref: 'potatoes' }, Tons: '1840.25' } },
        { values: { Date: { yearly: '08-20' }, 'Farm unit': { ref: 'south' }, Crop: { ref: 'corn' }, Tons: '742' } },
        { values: { Date: { yearly: '07-28' }, 'Farm unit': { ref: 'north' }, Crop: { ref: 'wheat' }, Tons: '136.4' } },
        { values: { Date: { yearly: '09-12' }, 'Farm unit': { ref: 'south' }, Crop: { ref: 'corn' }, Tons: '96.8', Notes: 'Fresh market, to the packer' } },
      ] },
  ],
  forms: [
    { table: 'harvest', name: 'Harvest entry', fields: [
      { field: 'Farm unit', keep: true }, { field: 'Crop', keep: true }, { field: 'Tons' }, { field: 'Notes' },
      { field: 'Date', hidden: true, default: 'today' },
    ] },
  ],
  reports: [
    // A unit's yield of a crop is its harvests' tons per acre added up, over the same window as the harvest by crop below.
    { table: 'harvest', name: 'Yield per acre by farm unit and crop, last 12 months', home: true, kind: 'summary',
      conditions: [{ field: 'Date', op: 'is', value: { period: 'lastDays', days: 366 } }],
      groups: [{ field: 'Farm unit' }, { field: 'Crop' }], values: [{ field: 'Tons per acre', fn: 'sum' }, { field: 'Tons', fn: 'sum' }], chart: { type: 'bar', value: 1 } },
    { table: 'crops', name: 'Inventory by crop', home: true, kind: 'list',
      columns: ['Name', 'Tons harvested', 'Tons sold', 'Tons on hand'], sort: [{ field: 'Name', dir: 'asc' }], totals: [{ field: 'Tons on hand', fn: 'sum' }] },
    // The last 366 days hold the most recent season of every crop on any day of the year, where "this year" is empty all spring.
    { table: 'harvest', name: 'Harvest by crop, last 12 months', home: true, kind: 'summary',
      conditions: [{ field: 'Date', op: 'is', value: { period: 'lastDays', days: 366 } }],
      groups: [{ field: 'Crop' }], values: [{ field: 'Tons', fn: 'sum' }], chart: { type: 'pie', value: 1 } },
    { table: 'harvest', name: 'Harvest by farm unit', home: true, kind: 'list',
      columns: ['Date', 'Crop', 'Tons', 'Notes'], sort: [{ field: 'Date', dir: 'desc' }], groupBy: { field: 'Farm unit' }, totals: [{ field: 'Tons', fn: 'sum' }] },
  ],
};
