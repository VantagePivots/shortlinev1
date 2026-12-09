import { GRACE_DAYS, TRIAL_DAYS } from '../../../shared/src/plans';

// The public site's own sentences, each written once. Every figure in them (a price, a cap, a count of days or people,
// a date) comes from the shared files through the page that uses them; none is written here.

export const SITE_NAME = 'Tabulary';

export const NAV = { pricing: 'Pricing', signIn: 'Sign in', signUp: 'Sign up', terms: 'Terms', privacy: 'Privacy', questions: 'Questions? Write to' };

export const HOME = {
  title: 'Tabulary: tables, forms and reports for any small operation, at one flat price',
  description: 'Tabulary is a hosted tool for building your own tables, forms that work on a phone, reports and automations, at one flat price for the whole account.',
  heading: 'Keep the records your work runs on.',
  lead: 'Tabulary is tables you design, forms your crew fills in from a phone, reports that add it up, and rules that do the routine steps. One flat price for the whole account, however many people use it.',
  buildHeading: 'What you can build',
  buildFor: 'Tabulary is for any small operation that keeps its records in spreadsheets and paper forms.',
  build: [
    { term: 'Tables with your own fields', text: 'Set up each table with the fields your work needs, and keep its records in a grid that works on a phone.' },
    { term: 'Tables linked to each other', text: 'Link records across tables, such as work orders to the equipment they were done on.' },
    { term: 'Forms for entry from a phone', text: 'Make a form from a table so a crew can enter records from the cab, the shop or the field.' },
    { term: 'Reports with totals, groups and charts', text: 'Group records, add up totals and draw a chart, then print the report or export it.' },
    { term: 'Automations', text: 'Add, change or close records by themselves when something is saved.' },
  ],
  templatesHeading: 'Start from a template',
  templatesIntro: 'Three examples of what people build, each ready to open and change.',
  templates: [
    { name: 'Load sheets', text: 'A load entered from the cab in a few taps, with net weights kept in pounds and shown in tons, totalled by farm unit.', picture: '/site/load-sheets.png', alt: 'The Load sheets template on a phone' },
    { name: 'Equipment and work orders', text: 'Every machine with its work orders: what is open, what is overdue, and what each one cost.', picture: '/site/equipment.png', alt: 'The Equipment and work orders template on a phone' },
    { name: 'Farm units and yield', text: 'Each farm unit with what it yielded, totalled by unit and by crop.', picture: '/site/farm-units.png', alt: 'The Farm units and yield template on a phone' },
  ],
  /** The pictures are a 360 px phone's screen, taken at twice its size. */
  picture: { width: 360, height: 740 },
  templatesAfter: 'Each comes with its tables, an entry form for a phone, its reports and a few example records you can take away. Change anything, or start empty. A table can also be started from a CSV or Excel file, or from nothing.',
  priceHeading: 'One price for everyone',
  seePricing: 'Pricing',
};

export const PRICING = {
  title: 'Pricing: Tabulary',
  heading: 'Pricing',
  caption: 'Plans, by how many records an account keeps',
  intro: 'One flat price a month for the whole account, with as many people as you like. The price goes by how many records you keep.',
  columns: { plan: 'Plan', records: 'Records', month: 'A month' },
  trialEndHeading: 'When the trial ends',
  trialEnd: `If no payment details have been added by the end of the ${TRIAL_DAYS} days, the account is paused: everything can still be read, exported and printed, and adding payment details brings it back. Nothing is deleted for not paying.`,
  capHeading: 'At the cap',
  cap: "When an account has used its plan's records, new records can't be added until some are deleted or the plan is moved up. Nothing already there is ever deleted or locked.",
  failedHeading: 'If a payment fails',
  failed: `You are told by email, and nothing changes for ${GRACE_DAYS} days. After that the account is paused: everything can still be read, exported and printed, and paying brings it back. Nothing is deleted for not paying.`,
};

export const LEGAL = {
  terms: {
    title: 'Terms: Tabulary',
    description: 'The terms of using Tabulary, the tool for building tables, forms and reports, and of paying for it.',
    heading: 'Terms',
    toCome: 'The terms are still being written. They will be here before anyone can sign up.',
  },
  privacy: {
    title: 'Privacy: Tabulary',
    description: 'How Tabulary, the tool for building tables, forms and reports, keeps and uses the records and details you give it.',
    heading: 'Privacy',
    toCome: 'The privacy notice is still being written. It will be here before anyone can sign up.',
  },
};
