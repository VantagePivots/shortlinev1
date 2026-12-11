import { useContext, useId, useLayoutEffect, useRef, useState, type ChangeEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Person, UserValue } from '@tabulary/shared';
import { holdProps } from '../tables/hold';
import { failureMessage } from '../tables/saveFailure';
import { AppScope, fetchPeople, peopleKey } from './api';

export const PEOPLE_LOADING = 'Loading people...';
export const peopleUnreadText = (message: string) => `The people of this app couldn't be read. ${message}`;
/** The picker's empty choice. */
export const NO_ONE = 'No one';
/** How long the people of an app, once read, are used before they are read again. */
const KEPT_FOR = 5 * 60 * 1000;
export const PEOPLE_KEPT_FOR = KEPT_FOR;

/** The people of an app: read once, kept a while, and shared by every picker and notice of that app. */
export function usePeople(appId: string) {
  return useQuery({ queryKey: peopleKey(appId), queryFn: () => fetchPeople(appId), staleTime: KEPT_FOR });
}

/** A line of the people list that tells a person apart by their email: the name, a space, and the email in brackets. */
const NAMESAKE = /^(.*) \(([^()]*@[^()]*)\)$/;

/**
 * A person's plain name, as a record holds it. The people list names two people of one name with their emails in
 * brackets (`Dana Reyes (dana@example.com)`), whatever the capitals of each name, as the server does; a name is taken as
 * such only when another line of the list is bracketed the same way, so a name of someone's own that ends in brackets is
 * kept whole.
 */
export function plainName(person: Person, list: readonly Person[]): string {
  const own = NAMESAKE.exec(person.name);
  if (!own) return person.name;
  const name = own[1]!;
  const same = name.toLowerCase();
  return list.some((p) => p.userId !== person.userId && NAMESAKE.exec(p.name)?.[1]?.toLowerCase() === same) ? name : person.name;
}

/** The app whose people a picker lists. A picker drawn outside an `AppScope` is a page that forgot to give one. */
function useAppScope(): string {
  const appId = useContext(AppScope);
  if (appId === null) throw new Error('PersonPicker is drawn outside an AppScope: the page drawing it must give the app its fields belong to');
  return appId;
}

/**
 * What is said about reading the people of an app, once for everything on a page that picks from them: a status line
 * while they are first read, and when they could not be read, why, with Try again. Try again keeps focus while it asks;
 * once the people have come and focus is still where the press left it, `onRead` puts it where it goes.
 */
export function PeopleNotice({ appId, className, onRead }: { appId: string; className?: string; onRead(): void }) {
  const people = usePeople(appId);
  // The failure Try again is asking about again: it stays on screen, with its button held, until the list is answered.
  const [retrying, setRetrying] = useState<{ error: Error; at: number } | null>(null);
  const retryButton = useRef<HTMLButtonElement>(null);
  const fetching = people.isFetching;

  useLayoutEffect(() => {
    if (!retrying || fetching) return;
    setRetrying(null);
    const active = document.activeElement;
    const stayed = active === null || active === document.body || active === retryButton.current;
    if (stayed && !people.isError) onRead();
  });

  function tryAgain() {
    if (retrying || fetching || !people.error) return;
    setRetrying({ error: people.error, at: people.errorUpdatedAt });
    void people.refetch();
  }

  const rerunning = retrying !== null && fetching;
  const failure = rerunning ? retrying : people.isError ? { error: people.error, at: people.errorUpdatedAt } : null;
  return (
    <div className={className}>
      {/* There, empty, before it has anything to say. */}
      <p role="status" className="person-status">{people.isPending ? PEOPLE_LOADING : ''}</p>
      {failure ? (
        <div className="person-unread">
          {/* A new element for each failure, so words that repeat the last ones are said again. */}
          <p key={failure.at} role="alert" className="form-alert">{peopleUnreadText(failureMessage(failure.error))}</p>
          <button ref={retryButton} type="button" {...holdProps(rerunning)} onClick={tryAgain}>Try again</button>
        </div>
      ) : null}
    </div>
  );
}

export interface PersonPickerProps {
  value: UserValue | null;
  label: string;
  /** Pass the id of a visible <label> instead of a name. */
  id?: string;
  required?: boolean;
  /** Keeps focus and takes no change (a form while its save is out). */
  readOnly?: boolean;
  error?: string | undefined;
  /** Leaves `No one` out (a filter's `is <person>` needs someone). */
  noNone?: boolean;
  /** The id of a message drawn beside the picker (a grid cell's); with it the picker draws no message of its own. */
  describedBy?: string | undefined;
  /**
   * Says nothing about reading the people (a page with several pickers says it once, with `PeopleNotice`). Until they
   * have come it holds only the value, or `No one`, and takes no change.
   */
  quiet?: boolean;
  onCommit(value: UserValue | null): void;
}

/**
 * One list of the people of the app in `AppScope`, in the order the server gives, with `No one` first. The person the
 * value names is always a choice, by the name the value carries, also before the list has come and when they are no
 * longer a person of the app. Unless quiet, it says while the list is read, and why it could not be, with Try again.
 */
export function PersonPicker({ value, label, id, required = false, readOnly = false, error, noNone = false, describedBy, quiet = false, onCommit }: PersonPickerProps) {
  const appId = useAppScope();
  const generated = useId();
  const selectId = id ?? generated;
  const errorId = `${generated}-error`;
  const people = usePeople(appId);
  const select = useRef<HTMLSelectElement>(null);

  const list = people.data ?? [];
  const known = value !== null && list.some((p) => p.userId === value.id);
  const ownMessage = error && describedBy === undefined;
  const held = readOnly || (quiet && people.data === undefined);

  function pick(e: ChangeEvent<HTMLSelectElement>) {
    // A held list takes no change; React puts the select back to its value.
    if (held) return;
    const chosen = e.target.value;
    if (chosen === '') return onCommit(null);
    if (value !== null && chosen === value.id) return onCommit(value);
    const person = list.find((p) => p.userId === chosen);
    // The plain name, which is what the record answers once saved: the value reads the same before and after the save.
    if (person) onCommit({ id: person.userId, label: plainName(person, list) });
  }

  return (
    <div className="person-picker">
      <select ref={select} id={selectId} {...(id ? {} : { 'aria-label': label })} value={value?.id ?? ''}
        aria-required={required || undefined} aria-invalid={error ? true : undefined}
        aria-describedby={describedBy ?? (ownMessage ? errorId : undefined)} {...holdProps(held)} onChange={pick}>
        {noNone ? (value === null ? <option value="" /> : null) : <option value="">{NO_ONE}</option>}
        {value !== null && !known ? <option value={value.id}>{value.label}</option> : null}
        {list.map((p) => <option key={p.userId} value={p.userId}>{value !== null && p.userId === value.id ? value.label : p.name}</option>)}
      </select>
      {ownMessage ? <p id={errorId} className="field-error cell-error">{error}</p> : null}
      {quiet ? null : <PeopleNotice appId={appId} onRead={() => select.current?.focus()} />}
    </div>
  );
}
