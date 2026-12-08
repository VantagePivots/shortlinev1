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
  if (!Number.isInteger(seat.centsPerSeat) || seat.centsPerSeat < 1) throw new Error(`Not a price in cents: ${seat.centsPerSeat}`);
  return people * seat.centsPerSeat;
}

/** A source address as a reader would type it: no scheme, no `www.`, no closing slash. */
const plainAddress = (url: string) => url.replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/+$/, '');

/** The comparison as four sentences: the other product's price as listed, the sum for `people`, the trial's plan at its price, and where the listed price is from. `seat` and `flat` are `SEAT_PRICE` and the trial's plan unless given. */
export function compareLines(people: number, seat: SeatPrice = SEAT_PRICE, flat: Plan = planOf(TRIAL_PLAN)): { listed: string; sum: string; flat: string; source: string } {
  const each = priceText(seat.centsPerSeat);
  return {
    listed: `${seat.product}'s ${seat.plan} plan is listed at ${each} ${seat.basis}, ${seat.note}.`,
    sum: `For ${num(people)} people that is ${num(people)} × ${each} = ${priceText(seatCost(people, seat))} a month.`,
    flat: `Shortline's ${flat.name} plan is ${priceText(flat.monthlyCents)} a month for everyone, for up to ${num(flat.records)} records.`,
    source: `${seat.product}'s price is as listed at ${plainAddress(seat.source)} on ${seat.checked}. ${seat.product} is a trademark of its owner, which has no connection with Shortline.`,
  };
}

/** `Free for 30 days on the Starter plan, up to 5,000 records. No card needed.`, from `TRIAL_DAYS` and the trial's plan unless given. */
export function trialPromise(days: number = TRIAL_DAYS, plan: Plan = planOf(TRIAL_PLAN)): string {
  return `Free for ${num(days)} days on the ${plan.name} plan, up to ${num(plan.records)} records. No card needed.`;
}

/** The first line of a legal text that is still a placeholder. While either text starts with it, a real server takes no sign-up. */
export const LEGAL_TO_COME = 'TO COME';

/** A legal text as read: `toCome` while it is still a placeholder (see `readLegal`); then its headings (`# …`) and paragraphs in order. */
export interface LegalText { toCome: boolean; blocks: { kind: 'heading' | 'text'; text: string }[] }

/** Something a reader can read: a letter or a digit. */
const READABLE = /[\p{L}\p{N}]/u;
/** A line as a reader sees it: no invisible formatting characters (zero-width spaces, a byte-order mark), no space at either end. */
const seen = (line: string) => line.replace(/\p{Cf}/gu, '').trim();

/**
 * Reads a legal text. Whether strangers can sign up turns on `toCome`, so it fails closed: the text is still to come when
 * it has no letter or digit at all (empty, white space, a lone `#`, invisible characters only), or when its first line
 * that has one begins with `TO COME`, in any capitals, with any space around it and anything after it. That line is not
 * a block. A leading byte-order mark is dropped; lines end at CR, LF or CRLF and are trimmed at their right end; `# Heading`
 * is a heading; consecutive other lines are one paragraph joined by a space; a line with nothing to read ends a paragraph.
 */
export function readLegal(raw: string): LegalText {
  const lines = raw.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/).map((line) => line.trimEnd());
  const first = lines.findIndex((line) => READABLE.test(line));
  const marked = first >= 0 && seen(lines[first] ?? '').toUpperCase().startsWith(LEGAL_TO_COME);
  const blocks: LegalText['blocks'] = [];
  let paragraph: string[] = [];
  const endParagraph = () => {
    if (paragraph.length > 0) blocks.push({ kind: 'text', text: paragraph.join(' ') });
    paragraph = [];
  };
  for (const line of marked ? lines.slice(first + 1) : lines) {
    const visible = seen(line);
    if (visible === '') endParagraph();
    else if (visible === '#' || visible.startsWith('# ')) {
      endParagraph();
      const heading = visible.slice(1).trim();
      if (heading !== '') blocks.push({ kind: 'heading', text: heading });
    } else paragraph.push(line);
  }
  endParagraph();
  return { toCome: first < 0 || marked || blocks.length === 0, blocks };
}

/** What the server tells the sign-up page before anyone types. */
export interface SiteState { signUpOpen: boolean }
