import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { BILLING_MESSAGES, HANDOFF_MESSAGES, capLine, firstPaymentWords, nextPlanText, planLine, stateWords, usedText, type AccountBilling, type Leave, type Standing } from '@shortline/shared/billing';
import { PLAN_IDS, isPlanId, planOf, type PlanId } from '@shortline/shared/plans';
import { ApiFailure, UNEXPECTED } from '../api/client';
import { useAuth } from '../auth/AuthProvider';
import { holdProps, holdTick } from '../tables/hold';
import { BILLING_KEY, STANDING_KEY, confirmCheckout, leave, openPortal, readBilling, startCheckout, useBilling, useStanding } from './api';
import { PasswordPart } from './PasswordPart';

/** What anyone but the owner is told on the account page. */
export const ACCOUNT_NOT_OWNER = (ownerName: string) => `The plan and payments of this account are looked after by ${ownerName}, its owner.`;
/** Said when the account's facts could not be read. */
export const ACCOUNT_UNREAD = (message: string) => `The account couldn't be read. ${message}`;
/** How often a page that is waiting for the payment provider asks again. */
export const WAIT_EVERY_MS = 3_000;
/** How often it asks, the first time included, before it stops and says so. */
export const WAIT_ASKS = 20;

/** How many times, at WAIT_EVERY_MS, a page back from the provider's own page reads the account for a changed plan before it says so. */
export const PORTAL_ASKS = 10;
/** Where the page notes, for the length of a visit to the provider's own page, what the plan was when it left. */
export const PORTAL_MARK = 'shortline.portal';
/** A mark older than this was not left by a visit that is just ending. */
const PORTAL_MARK_MAX_MS = 60 * 60 * 1000;

/** What the account looked like when the person left for the provider's own page. */
interface Left { plan: PlanId; cap: number; state: string }

const leftOf = (b: AccountBilling): Left => ({ plan: b.plan, cap: b.usage.cap, state: b.state });
const sameAs = (b: AccountBilling, l: Left) => b.plan === l.plan && b.usage.cap === l.cap && b.state === l.state;

/** The mark a visit to the provider's own page left, or null when there is none, it is old, or it is not one this page wrote. */
function readMark(): Left | null {
  try {
    const raw = sessionStorage.getItem(PORTAL_MARK);
    if (!raw) return null;
    const m = JSON.parse(raw) as { at?: unknown; plan?: unknown; cap?: unknown; state?: unknown };
    if (typeof m.at !== 'number' || Date.now() - m.at > PORTAL_MARK_MAX_MS || !isPlanId(m.plan) || typeof m.cap !== 'number' || typeof m.state !== 'string') return null;
    return { plan: m.plan, cap: m.cap, state: m.state };
  } catch {
    return null;
  }
}
function writeMark(l: Left | null): void {
  try {
    if (l) sessionStorage.setItem(PORTAL_MARK, JSON.stringify({ at: Date.now(), ...l }));
    else sessionStorage.removeItem(PORTAL_MARK);
  } catch {
    // Storage is not there (a private window, say): the page reads once, as it did.
  }
}

const LOADING = 'Loading...';
/** The loading line: plain text, not a live region; the page's one status line is the `Payment` line. */
const Loading = () => <p className="hint">{LOADING}</p>;

/** What a state calls for: give payment details for a plan, open the provider's own page (two ways in), update them, or nothing. */
type Offer = 'add' | 'manage' | 'update' | 'none';

function offerOf(b: AccountBilling): Offer {
  switch (b.state) {
    case 'trial': return 'add';
    // A plan set to end still has its subscription until it ends, so it is renewed or changed on the provider's own page:
    // a second checkout would pay for an overlapping plan.
    case 'active': return b.hasPaymentDetails ? 'manage' : 'none';
    case 'past_due': return b.hasPaymentDetails ? 'update' : 'none';
    case 'paused':
      if (b.pausedWhy === 'trial' || b.pausedWhy === 'ended') return 'add';
      // Paused by Shortline: paying does not lift it, so nothing is offered; the words say whom to write to.
      return b.pausedWhy === 'unpaid' && b.hasPaymentDetails ? 'update' : 'none';
    case 'comp': return 'none';
  }
}

/**
 * The words of a failed request to the billing routes. Only for `confirm` is a 404 a checkout the provider does not know,
 * or one that is not this account's; any other 404 keeps the server's words.
 */
function failureText(err: unknown, confirming: boolean): string {
  if (!(err instanceof ApiFailure)) return UNEXPECTED;
  if (confirming && err.code === 'not_found') return BILLING_MESSAGES.back;
  return err.fields?.checkout ?? err.fields?.plan ?? err.message;
}

/** Whether the line under the header may now say something else: the state or the cap the answer gives is not the one it was drawn from. */
const standingMoved = (s: Standing | undefined, b: AccountBilling) => !s || s.state !== b.state || s.usage?.cap !== b.usage.cap;

/**
 * `/account`: for the owner, the plan, the records used against its cap, the state in words, and the way to the payment
 * provider's page and back (`?checkout=<id>` coming back from it, `?left=1` having given nothing); for anyone else, who
 * looks after it. Under those, for everyone, the `Password` part (also when the account could not be read: a password is
 * not the account's). Until there is something to show only a loading line is drawn; the heading comes with what it
 * heads, and takes focus then, once.
 */
export function AccountPage() {
  const { me } = useAuth();
  return me?.isOwner ? <OwnerAccount /> : <OthersAccount />;
}

/**
 * The page's frame: its heading, drawn once `drawn` and focused then, once. Focus is never left to the page body: when
 * an answer takes away the control that has focus (`Check again` answered paid, `Try again` answered with the account,
 * a button the new state does not call for), focus goes to the heading.
 */
function AccountFrame({ drawn, heading, children }: { drawn: boolean; heading: RefObject<HTMLHeadingElement | null>; children: ReactNode }) {
  const done = useRef(false);
  const focused = useRef<Element | null>(null);
  useLayoutEffect(() => {
    if (!heading.current) return;
    if (!done.current && drawn) {
      done.current = true;
      heading.current.focus();
      return;
    }
    const gone = focused.current !== null && !focused.current.isConnected;
    if (gone && (document.activeElement === null || document.activeElement === document.body)) heading.current.focus();
    if (gone) focused.current = null;
  });
  return (
    <section className="page account-page" onFocus={(e) => { focused.current = e.target; }}>
      {drawn ? <h1 ref={heading} tabIndex={-1}>Account</h1> : null}
      {children}
    </section>
  );
}

/** Why a read failed, with Try again: held while the read is out, so it keeps focus. Keyed by the failure, so each is a fresh alert. */
function Unread({ failure, held, onTryAgain }: { failure: { error: ApiFailure; at: number }; held: boolean; onTryAgain(): void }) {
  return (
    <>
      <p key={failure.at} role="alert" className="form-alert">{ACCOUNT_UNREAD(failure.error.message)}</p>
      <button type="button" {...holdProps(held)} onClick={() => { if (!held) onTryAgain(); }}>Try again</button>
    </>
  );
}

function OthersAccount() {
  const heading = useRef<HTMLHeadingElement>(null);
  const { standing, failure, failedAt, fetching, refetch } = useStanding();
  // While Try again is out, the failure it answers stays drawn with its button (a read with nothing to show is pending
  // again while it is out).
  const [retrying, setRetrying] = useState<{ error: ApiFailure; at: number } | null>(null);
  if (retrying && !fetching) setRetrying(null);
  const unread = standing ? null : failure ? { error: failure, at: failedAt } : fetching ? retrying : null;
  return (
    <AccountFrame drawn={standing !== undefined || unread !== null} heading={heading}>
      {standing ? <p>{ACCOUNT_NOT_OWNER(standing.ownerName)}</p>
        : unread ? <Unread failure={unread} held={fetching} onTryAgain={() => { setRetrying(unread); refetch(); }} />
        : <Loading />}
      {standing || unread ? <PasswordPart /> : null}
    </AccountFrame>
  );
}

function OwnerAccount() {
  const heading = useRef<HTMLHeadingElement>(null);
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  // What the address said on arrival; both marks are taken out of it at once.
  const [arrival] = useState(() => {
    const checkout = params.get('checkout');
    // An account read before going to the provider is not shown while the way back is asked about.
    if (checkout) queryClient.removeQueries({ queryKey: BILLING_KEY });
    return { checkout: checkout || null, left: params.get('left') === '1', marked: params.has('checkout') || params.has('left') };
  });
  // Coming back, the account is read from the provider's answer; it is read on its own only when that answer failed.
  const [readOwn, setReadOwn] = useState(arrival.checkout === null);
  const billing = useBilling(readOwn);
  const data = billing.data;

  // A request the person made is out: the one for the provider's page, or Check again. Every button is held meanwhile;
  // the ref says so at once, so a second press in the same moment sends nothing.
  const [out, setOut] = useState<'leaving' | 'asking' | null>(null);
  const outNow = useRef(out);
  const [failure, setFailure] = useState<{ key: number; text: string } | null>(null);
  const failures = useRef(0);
  const [left, setLeft] = useState(false);
  // The asks counted against WAIT_ASKS (the one on arrival included), the order every ask was sent in, and the latest
  // one whose answer is drawn: an answer that arrives after a later one's is not drawn over it.
  const sent = useRef(0);
  const order = useRef(0);
  // How many of the page's own asks are out: it asks again only once the last one is answered.
  const asking = useRef(0);
  const drawn = useRef(0);
  // The page asks no more by itself: its asks are used up, or one of them failed.
  const [spent, setSpent] = useState(false);
  const [chosen, setChosen] = useState<PlanId | null>(null);
  // Back from the provider's own page after Change plan: what the account was when it left, and whether the page is still
  // reading for the change or has said it can take a minute. Read, not taken, here (an arrival can render twice).
  const [portal, setPortal] = useState<{ base: Left; late: boolean } | null>(() => {
    const base = arrival.checkout === null ? readMark() : null;
    return base ? { base, late: false } : null;
  });
  const portalAsks = useRef(0);
  const ids = { plan: useId(), records: useId(), plans: useId() };

  const say = (err: unknown, confirming: boolean) => {
    failures.current += 1;
    setFailure({ key: failures.current, text: failureText(err, confirming) });
  };
  const hold = (what: 'leaving' | 'asking' | null) => {
    outNow.current = what;
    setOut(what);
  };

  /**
   * Asks whether the provider has confirmed: about the checkout come back from, or, with none, by reading the account.
   * Only Check again (`press`) holds the buttons; the page's own asks go on beside whatever the person does.
   */
  async function ask(by: 'arrival' | 'itself' | 'press' | 'portal') {
    if (by === 'press') {
      if (outNow.current) return;
      hold('asking');
      setFailure(null);
    } else {
      // The reads that wait for a plan change are not the checkout's asks and are not counted with them.
      if (by !== 'portal') sent.current += 1;
      asking.current += 1;
    }
    order.current += 1;
    const mine = order.current;
    try {
      const next = arrival.checkout ? await confirmCheckout(arrival.checkout) : await readBilling();
      if (mine > drawn.current) {
        drawn.current = mine;
        queryClient.setQueryData(BILLING_KEY, next);
        // Back from the provider's page and the provider is not confirming anything and has no payment details: they were not given.
        if (arrival.checkout !== null) setLeft(!next.waiting && offerOf(next) === 'add');
        // The line under the header follows a state or a cap that is not the one it was drawn from.
        if (standingMoved(queryClient.getQueryData<Standing>(STANDING_KEY), next)) void queryClient.invalidateQueries({ queryKey: STANDING_KEY });
      }
      if ((by === 'arrival' || by === 'itself') && sent.current >= WAIT_ASKS) setSpent(true);
    } catch (err) {
      say(err, arrival.checkout !== null);
      if (by === 'arrival') setReadOwn(true);
      if (by === 'itself') setSpent(true);
      if (by === 'portal') setPortal((now) => now && { ...now, late: true });
    } finally {
      if (by === 'press') hold(null);
      else asking.current -= 1;
    }
  }

  /** The account as the server answers it now, drawn in place of what was drawn; the line under the header follows when the state or cap moved. */
  async function readNow(): Promise<AccountBilling> {
    const next = await readBilling();
    drawn.current = order.current += 1;
    queryClient.setQueryData(BILLING_KEY, next);
    if (standingMoved(queryClient.getQueryData<Standing>(STANDING_KEY), next)) void queryClient.invalidateQueries({ queryKey: STANDING_KEY });
    return next;
  }

  /**
   * Sends the browser to the provider's page for payment details for `plan`. The account is read again first: what was
   * said of when the first payment is taken (or that nothing is offered now) may not be true any more, and then the page
   * shows what is true and waits for another press instead of leaving. A refusal that says the plan is paid has changed
   * the account, so it is read again too.
   */
  async function addDetails(shown: AccountBilling, chosen: PlanId) {
    if (outNow.current) return;
    hold('leaving');
    setFailure(null);
    try {
      const now = await readNow();
      if (offerOf(now) !== 'add' || now.firstPaymentOn !== shown.firstPaymentOn || now.firstPaymentAtOnce !== shown.firstPaymentAtOnce) {
        hold(null);
        return;
      }
      const { url } = await startCheckout(chosen);
      leave.to(url);
    } catch (err) {
      say(err, false);
      if (err instanceof ApiFailure && err.status === 409) await readNow().catch(() => undefined);
      hold(null);
    }
  }

  /** Sends the browser to the provider's page that `open` asks for; the page stays held until it has gone. */
  async function go(open: () => Promise<Leave>, noting?: AccountBilling) {
    if (outNow.current) return;
    hold('leaving');
    setFailure(null);
    try {
      const { url } = await open();
      // Where it was left, so that coming back the page can tell whether the change it went for has shown.
      if (noting) writeMark(leftOf(noting));
      leave.to(url);
    } catch (err) {
      say(err, false);
      hold(null);
    }
  }

  // Once, on arrival: the marks are taken out of the address, and the way back is asked about.
  const arrived = useRef(false);
  useEffect(() => {
    if (arrived.current) return;
    arrived.current = true;
    if (arrival.marked) {
      setParams((now) => {
        const next = new URLSearchParams(now);
        next.delete('checkout');
        next.delete('left');
        return next;
      }, { replace: true });
    }
    if (arrival.left) setLeft(true);
    writeMark(null);
    if (arrival.checkout) void ask('arrival');
  }, []); // once, on arrival

  // A page that is waiting asks again by itself every WAIT_EVERY_MS, on a clock of its own, until its asks are used up.
  // A tick passes while its last ask is still out (never two out at once) or while the person is on the way to the
  // provider's page. The clock stops with an answer that is no longer waiting and when the page is left.
  const waiting = data?.waiting === true;
  useEffect(() => {
    if (!waiting || spent) return;
    const timer = setInterval(() => {
      if (sent.current >= WAIT_ASKS) clearInterval(timer);
      else if (asking.current === 0 && outNow.current !== 'leaving') void ask('itself');
    }, WAIT_EVERY_MS);
    return () => clearInterval(timer);
  }, [waiting, spent]); // `ask` reads what it needs through refs

  // Back from the provider's own page after Change plan the page reads again, every WAIT_EVERY_MS, until the plan, the cap
  // or the state is not the one it left with; after PORTAL_ASKS reads it stops and says the change can take a minute.
  const moved = portal !== null && data !== undefined && !sameAs(data, portal.base);
  useEffect(() => {
    if (moved) setPortal(null);
  }, [moved]);
  const reading = portal !== null && !portal.late && data !== undefined && !moved;
  useEffect(() => {
    if (!reading) return;
    const timer = setInterval(() => {
      if (portalAsks.current >= PORTAL_ASKS) {
        clearInterval(timer);
        setPortal((now) => now && { ...now, late: true });
      } else if (asking.current === 0 && outNow.current === null) {
        portalAsks.current += 1;
        void ask('portal');
      }
    }, WAIT_EVERY_MS);
    return () => clearInterval(timer);
  }, [reading]); // `ask` reads what it needs through refs

  // Coming back to this page from the provider's with the browser's Back can restore it as it was left: held.
  useEffect(() => {
    const shown = (e: PageTransitionEvent) => {
      if (!e.persisted) return;
      hold(null);
      const base = readMark();
      if (base) {
        writeMark(null);
        portalAsks.current = 0;
        setPortal({ base, late: false });
      }
    };
    window.addEventListener('pageshow', shown);
    return () => window.removeEventListener('pageshow', shown);
  }, []);

  // While Try again is out, the failure it answers stays drawn with its button (a read with nothing to show is pending
  // again while it is out). Once Try again brings the account its button is gone, and the frame puts focus on the heading.
  const [retrying, setRetrying] = useState<{ error: ApiFailure; at: number } | null>(null);
  if (retrying && !billing.isFetching) setRetrying(null);
  const unread = data ? null
    : billing.error ? { error: billing.error, at: billing.errorUpdatedAt }
    : billing.isFetching ? retrying : null;

  const words = out === 'leaving' ? BILLING_MESSAGES.leaving
    : waiting ? (spent ? BILLING_MESSAGES.notYet : BILLING_MESSAGES.waiting)
    : left ? BILLING_MESSAGES.left
    : portal && !moved ? (portal.late ? HANDOFF_MESSAGES.changeLate : HANDOFF_MESSAGES.changeChecking)
    : null;
  // Drawn from the start, while the account is still being read, so it is there before its words.
  const status = <p role="status" aria-label="Payment" className="account-status">{words}</p>;

  if (!data) {
    return (
      <AccountFrame drawn={unread !== null} heading={heading}>
        {status}
        {unread ? <Unread failure={unread} held={billing.isFetching} onTryAgain={() => {
          setRetrying(unread);
          void billing.refetch();
        }} /> : <Loading />}
        {unread ? <PasswordPart key="password" /> : null}
      </AccountFrame>
    );
  }

  // For as long as the answer says the provider is confirming, nothing that leads to a checkout (or any other way to the
  // provider) is offered and no plan can be chosen: a second checkout could be paid as well. Only Check again is, also
  // once the page's own asks are used up; an answer that is no longer waiting brings the state's buttons back.
  const offer = offerOf(data);
  const held = out !== null;
  const plan = chosen ?? data.plan;
  const button = (label: string, press: () => void, primary = false) => (
    <button type="button" className={primary ? 'primary' : undefined} {...holdProps(held)} onClick={() => { if (!held) press(); }}>{label}</button>
  );
  const named = (id: PlanId) => `${planLine(id)}${id === data.plan ? ' (your plan)' : ''}`;

  return (
    <AccountFrame drawn heading={heading}>
      {status}
      <section aria-labelledby={ids.plan}>
        <h2 id={ids.plan}>Plan</h2>
        <p>{planLine(data.plan)}</p>
        <p>{stateWords(data)}</p>
        {failure ? <p key={failure.key} role="alert" className="form-alert">{failure.text}</p> : null}
        {offer === 'add' ? (
          <fieldset>
            <legend>Plan to pay for</legend>
            {PLAN_IDS.map((id) => (
              <label key={id} className="check">
                <input type="radio" name="plan" value={id} checked={plan === id} {...holdTick(held)} onChange={() => { if (!held) setChosen(id); }} />
                {named(id)}
              </label>
            ))}
          </fieldset>
        ) : null}
        {offer === 'add' && data.firstPaymentOn ? <p>{firstPaymentWords(data.firstPaymentOn, data.firstPaymentAtOnce)}</p> : null}
        {waiting || (portal?.late && !moved) ? button('Check again', () => void ask('press')) : null}
        {offer === 'add' ? button(`Add payment details for ${planOf(plan).name}`, () => void addDetails(data, plan), true) : null}
        {offer === 'manage' ? <>{button('Change plan', () => void go(openPortal, data), true)}{button('Payment details and invoices', () => void go(openPortal, data))}</> : null}
        {offer === 'manage' ? <p>{HANDOFF_MESSAGES.portalDelay}</p> : null}
        {offer === 'update' ? button('Update payment details', () => void go(openPortal), true) : null}
      </section>
      <section aria-labelledby={ids.records}>
        <h2 id={ids.records}>Records</h2>
        <p>{usedText(data.usage)}</p>
        {capLine(data.usage, data.state !== 'comp') ? <p>{capLine(data.usage, data.state !== 'comp')}</p> : null}
      </section>
      {offer === 'add' ? null : (
        <section aria-labelledby={ids.plans}>
          <h2 id={ids.plans}>Plans</h2>
          <ul>{PLAN_IDS.map((id) => <li key={id}>{named(id)}</li>)}</ul>
          <p>{nextPlanText(data.plan)}</p>
        </section>
      )}
      <PasswordPart key="password" />
    </AccountFrame>
  );
}
