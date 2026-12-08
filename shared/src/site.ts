import { TRIAL_DAYS, TRIAL_PLAN, planOf, priceText, type Plan } from './plans.js';

// The public site's figures and the legal text as read. Every figure the site shows comes from here or from plans.ts,
// each written once. Nothing here reads a file: it runs in a browser too, so a legal text is given to `readLegal`.

/** Where people write for help. A stand-in until the owner of Shortline sets it (docs/launch-checklist.md): sign-up stays closed on a real server while it ends in `.example`. */
export const SUPPORT_EMAIL = 'support@shortline.example';

export type SeatPrice = { product: string; plan: string; centsPerSeat: number; basis: string; note: string; source: string; checked: string };

/**
 * The per-seat price the site sets Shortline's beside: read from its maker's own page on the day named, in its maker's
 * words. It is corrected here and nowhere else, and checked again before launch (docs/launch-checklist.md).
 */
export const SEAT_PRICE = {
  product: 'Quickbase', plan: 'Team', centsPerSeat: 3_500,
  basis: 'per user, per month, priced annually', note: 'not counting its platform minimum fee',
  source: 'https://www.quickbase.com/plans-and-pricing', checked: '2026-12-07',
} as const;

/** The crew the home page works the sum for. */
export const COMPARE_PEOPLE = 12;

/** A count with its digits grouped. */
const num = (n: number) => n.toLocaleString('en-US');

/** What `people` seats cost for a month at `seat` (`SEAT_PRICE` unless given), in cents. */
export function seatCost(people: number, seat: SeatPrice = SEAT_PRICE): number {
  if (!Number.isInteger(people) || people < 1) throw new Error(`Not a number of people: ${people}`);
  return people * seat.centsPerSeat;
}

/** A source address as a reader would type it: no scheme, no `www.`. */
const plainAddress = (url: string) => url.replace(/^https?:\/\//, '').replace(/^www\./, '');

/** The comparison as four sentences: the other product's price as listed, the sum for `people`, Shortline's smallest plan, and where the listed price is from. `seat` and `flat` are `SEAT_PRICE` and the trial's plan unless given. */
export function compareLines(people: number, seat: SeatPrice = SEAT_PRICE, flat: Plan = planOf(TRIAL_PLAN)): { listed: string; sum: string; flat: string; source: string } {
  const each = priceText(seat.centsPerSeat);
  return {
    listed: `${seat.product}'s ${seat.plan} plan is listed at ${each} ${seat.basis}, ${seat.note}.`,
    sum: `For ${num(people)} people that is ${num(people)} × ${each} = ${priceText(seatCost(people, seat))} a month.`,
    flat: `Shortline's ${flat.name} plan is ${priceText(flat.monthlyCents)} a month for everyone, for up to ${num(flat.records)} records.`,
    source: `${seat.product}'s price is as listed at ${plainAddress(seat.source)} on ${seat.checked}. ${seat.product} is a trademark of its owner, which has no connection with Shortline.`,
  };
}

/** `Free for 30 days on the Starter plan, up to 5,000 records. No card needed.`, from `TRIAL_DAYS` and the trial's plan. */
export function trialPromise(): string {
  const plan = planOf(TRIAL_PLAN);
  return `Free for ${TRIAL_DAYS} days on the ${plan.name} plan, up to ${num(plan.records)} records. No card needed.`;
}

/** The first line of a legal text that is still a placeholder. While either text starts with it, a real server takes no sign-up. */
export const LEGAL_TO_COME = 'TO COME';

/** A legal text as read: `toCome` while its first line that is not blank is `TO COME`; then its headings (`# …`) and paragraphs in order. */
export interface LegalText { toCome: boolean; blocks: { kind: 'heading' | 'text'; text: string }[] }

/**
 * Reads a legal text: lines trimmed at their right end, `\r\n` as `\n`; the first line that is not blank being exactly
 * `TO COME` marks it a placeholder and is not a block; `# Heading` is a heading; consecutive other lines are one paragraph.
 * A text with no block at all is to come too, so an empty file is never taken for a finished one.
 */
export function readLegal(raw: string): LegalText {
  const lines = raw.replace(/\r\n/g, '\n').split('\n').map((line) => line.trimEnd());
  const first = lines.findIndex((line) => line !== '');
  const marked = first >= 0 && lines[first] === LEGAL_TO_COME;
  const blocks: LegalText['blocks'] = [];
  let paragraph: string[] = [];
  const endParagraph = () => {
    if (paragraph.length > 0) blocks.push({ kind: 'text', text: paragraph.join(' ') });
    paragraph = [];
  };
  for (const line of marked ? lines.slice(first + 1) : lines) {
    if (line === '') endParagraph();
    else if (line.startsWith('# ')) {
      endParagraph();
      blocks.push({ kind: 'heading', text: line.slice(2).trim() });
    } else paragraph.push(line);
  }
  endParagraph();
  return { toCome: marked || blocks.length === 0, blocks };
}

/** What the server tells the sign-up page before anyone types. */
export interface SiteState { signUpOpen: boolean }
