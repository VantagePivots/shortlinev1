/**
 * What a cell offers after a failed save: `Try saving again`, and while a newer save of the cell is out, the button waits
 * (disabled) and the cell says Saving... in a status region, so it is announced without moving focus.
 */
export function RetryButton({ failure, onRetry, className }: {
  failure: { retry: boolean; saving?: boolean } | undefined;
  onRetry(): void;
  className?: string;
}) {
  if (!failure || !(failure.retry || failure.saving)) return null;
  return (
    <>
      <button type="button" className={className} disabled={failure.saving} onClick={onRetry}>Try saving again</button>
      <span role="status" className="hint">{failure.saving ? 'Saving...' : ''}</span>
    </>
  );
}
