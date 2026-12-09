import { GRACE_DAYS, TRIAL_DAYS } from '../../../shared/src/plans';

// The public site's own sentences, each written once. Every figure in them (a price, a cap, a count of days or people,
// a date) comes from the shared files through the page that uses them; none is written here.

export const SITE_NAME = 'Shortline';

export const NAV = { pricing: 'Pricing', signIn: 'Sign in', signUp: 'Sign up', terms: 'Terms', privacy: 'Privacy', questions: 'Questions? Write to' };

export const HOME = {
  title: 'Shortline: tables, forms and reports for farms, at one flat price',
  description: 'Shortline is an app builder for farms and ag businesses: your own tables, forms that work on a phone, reports and automations, at one flat price for the whole crew.',
  heading: 'Tables, forms and reports for your operation, at one flat price',
  intro: [
    'Shortline is an app builder for farms and ag businesses. You define your own tables, link them together, and get forms that work on a phone, reports and automations on top. There is no code to write and no charge for each person.',
    'It is for the office and the shop of an operation that keeps its equipment, work orders, farm units or loads on paper, in spreadsheets, or in a product that charges for each person.',
  ],
  templatesHeading: 'Start from something that already works',
  templates: [
    { name: 'Equipment and work orders', text: 'Every machine with its work orders: what is open, what is overdue, and what each one cost.', picture: '/site/equipment.png', alt: 'The Equipment and work orders template on a phone' },
    { name: 'Farm units and yield', text: 'Each farm unit with what it yielded, totalled by unit and by crop.', picture: '/site/farm-units.png', alt: 'The Farm units and yield template on a phone' },
    { name: 'Load sheets', text: 'A load entered from the cab in a few taps, with net weights totalled by farm unit.', picture: '/site/load-sheets.png', alt: 'The Load sheets template on a phone' },
  ],
  /** The pictures are a 360 px phone's screen, taken at twice its size. */
  picture: { width: 360, height: 740 },
  templatesAfter: 'Each comes with its tables, an entry form for a phone, its reports and a few example records you can take away. Change anything, or start empty.',
  priceHeading: 'One price for the whole crew',
  tryHeading: 'Try it',
  seePricing: 'See pricing',
};

export const PRICING = {
  title: 'Pricing: Shortline',
  heading: 'Pricing',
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
    title: 'Terms: Shortline',
    description: 'The terms of using Shortline, the app builder for farms and ag businesses, and of paying for it.',
    heading: 'Terms',
    toCome: 'The terms are still being written. They will be here before anyone can sign up.',
  },
  privacy: {
    title: 'Privacy: Shortline',
    description: 'How Shortline, the app builder for farms and ag businesses, keeps and uses the records and details you give it.',
    heading: 'Privacy',
    toCome: 'The privacy notice is still being written. It will be here before anyone can sign up.',
  },
};
