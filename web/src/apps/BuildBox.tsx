import { useId, type ReactNode, type Ref } from 'react';

/**
 * One box of the Build page: a plain heading, the box's actions at the right end of the heading row (under it on a
 * phone), then what the box holds.
 */
export function BuildBox({ title, headingRef, actions, className, children }: {
  title: string;
  headingRef?: Ref<HTMLHeadingElement>;
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const headingId = useId();
  return (
    <section className={`build-box${className ? ` ${className}` : ''}`} aria-labelledby={headingId}>
      <div className="build-head">
        <h2 id={headingId} ref={headingRef} tabIndex={headingRef ? -1 : undefined}>{title}</h2>
        {actions ? <div className="build-actions">{actions}</div> : null}
      </div>
      {children}
    </section>
  );
}
