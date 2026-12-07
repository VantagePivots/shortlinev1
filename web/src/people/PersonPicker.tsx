import { useContext, useId, useLayoutEffect, useRef, useState, type ChangeEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { UserValue } from '@shortline/shared';
import { holdProps } from '../tables/hold';
import { failureMessage } from '../tables/saveFailure';
import { AppScope, fetchPeople, peopleKey } from './api';

export const PEOPLE_LOADING = 'Loading people...';
export const peopleUnreadText = (message: string) => `The people of this app couldn't be read. ${message}`;
/** The picker's empty choice. */
export const NO_ONE = 'No one';
/** How long the people of an app, once read, are used before they are read again. */
const KEPT_FOR = 5 * 60 * 1000;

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
  onCommit(value: UserValue | null): void;
}

/**
 * One list of the people of the app in `AppScope`, read once and kept a while, in the order the server gives, with
 * `No one` first. The person the value names is always a choice, by the name the value carries, also before the list has
 * come and when they are no longer a person of the app. While the list is read a status line says so; a list that could
 * not be read says why, with Try again, which keeps focus while it asks and hands it to the list once the people have come.
 */
export function PersonPicker({ value, label, id, required = false, readOnly = false, error, noNone = false, describedBy, onCommit }: PersonPickerProps) {
  const appId = useContext(AppScope);
  const generated = useId();
  const selectId = id ?? generated;
  const errorId = `${generated}-error`;
  const people = useQuery({ queryKey: peopleKey(appId ?? ''), queryFn: () => fetchPeople(appId ?? ''), enabled: appId !== null, staleTime: KEPT_FOR });
  // The failure Try again is asking about again: it stays on screen, with its button held, until the list is answered.
  const [retrying, setRetrying] = useState<{ error: Error; at: number } | null>(null);
  const select = useRef<HTMLSelectElement>(null);
  const retryButton = useRef<HTMLButtonElement>(null);
  const fetching = people.isFetching;

  // Once Try again is answered: with the people, focus goes to the list if it was still where the press left it (the
  // button, or the page once the button has gone); a failure again keeps it on Try again.
  useLayoutEffect(() => {
    if (!retrying || fetching) return;
    setRetrying(null);
    const active = document.activeElement;
    const stayed = active === null || active === document.body || active === retryButton.current;
    if (stayed && !people.isError) select.current?.focus();
  });

  function tryAgain() {
    if (retrying || fetching || !people.error) return;
    setRetrying({ error: people.error, at: people.errorUpdatedAt });
    void people.refetch();
  }

  const list = people.data ?? [];
  const known = value !== null && list.some((p) => p.userId === value.id);
  const loading = appId !== null && people.isPending;
  const rerunning = retrying !== null && fetching;
  const failure = rerunning ? retrying : people.isError ? { error: people.error, at: people.errorUpdatedAt } : null;
  const ownMessage = error && describedBy === undefined;

  function pick(e: ChangeEvent<HTMLSelectElement>) {
    // A held list does not change: a change that still reaches it is put back.
    if (readOnly) {
      e.currentTarget.value = value?.id ?? '';
      return;
    }
    const chosen = e.target.value;
    if (chosen === '') return onCommit(null);
    if (value !== null && chosen === value.id) return onCommit(value);
    const person = list.find((p) => p.userId === chosen);
    if (person) onCommit({ id: person.userId, label: person.name });
  }

  return (
    <div className="person-picker">
      <select ref={select} id={selectId} {...(id ? {} : { 'aria-label': label })} value={value?.id ?? ''}
        aria-required={required || undefined} aria-invalid={error ? true : undefined}
        aria-describedby={describedBy ?? (ownMessage ? errorId : undefined)} {...holdProps(readOnly)} onChange={pick}>
        {noNone ? (value === null ? <option value="" /> : null) : <option value="">{NO_ONE}</option>}
        {value !== null && !known ? <option value={value.id}>{value.label}</option> : null}
        {list.map((p) => <option key={p.userId} value={p.userId}>{value !== null && p.userId === value.id ? value.label : p.name}</option>)}
      </select>
      {ownMessage ? <p id={errorId} className="field-error cell-error">{error}</p> : null}
      {/* There, empty, before it has anything to say. */}
      <p role="status" className="person-status">{loading ? PEOPLE_LOADING : ''}</p>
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
