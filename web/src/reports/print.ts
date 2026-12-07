import { useEffect, useState } from 'react';
import { flushSync } from 'react-dom';

/** The parts of a moment in `timeZone`, or in UTC when the browser does not know the zone. */
function partsIn(now: Date, timeZone: string): Intl.DateTimeFormatPart[] {
  const options: Intl.DateTimeFormatOptions = { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
  try {
    return new Intl.DateTimeFormat('en-US', { ...options, timeZone }).formatToParts(now);
  } catch {
    return new Intl.DateTimeFormat('en-US', { ...options, timeZone: 'UTC' }).formatToParts(now);
  }
}

/** `Printed 2026-12-08 12:30`, the day and the 24-hour time in the account's time zone; in UTC for a zone the browser does not know. */
export function printedText(now: Date, timeZone: string): string {
  const parts = partsIn(now, timeZone);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? '';
  return `Printed ${part('year')}-${part('month')}-${part('day')} ${part('hour')}:${part('minute')}`;
}

/** That text for now, set afresh as each print begins (`beforeprint`) and drawn before the browser takes its copy of the page (`flushSync`). */
export function usePrintedText(timeZone: string): string {
  const [at, setAt] = useState(() => new Date());
  useEffect(() => {
    const begin = () => flushSync(() => setAt(new Date()));
    window.addEventListener('beforeprint', begin);
    return () => window.removeEventListener('beforeprint', begin);
  }, []);
  return printedText(at, timeZone);
}
