/** The small line drawings of the rail and of the links that match it: 18 px, drawn in the colour of their text. */
const ICON = { width: 18, height: 18, viewBox: '0 0 18 18', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: false } as const;

/** The wrench that stands for Build. */
export function WrenchIcon({ className }: { className?: string }) {
  return (
    <svg {...ICON} className={className}>
      <path d="M11 3.2a3.6 3.6 0 0 0 3.4 4.9 3.6 3.6 0 0 0 1.1-.2L11.9 11.5 6.5 16.9a1.6 1.6 0 0 1-2.3-2.3l5.4-5.4 2.9-2.9a3.6 3.6 0 0 1-.2-1.1A3.6 3.6 0 0 1 11 3.2z" transform="translate(-0.5 -0.5)" />
    </svg>
  );
}

/** Four squares: all of the person's apps. */
export function AppsIcon({ className }: { className?: string }) {
  return (
    <svg {...ICON} className={className}>
      <rect x="2.5" y="2.5" width="5" height="5" rx="1" /><rect x="10.5" y="2.5" width="5" height="5" rx="1" />
      <rect x="2.5" y="10.5" width="5" height="5" rx="1" /><rect x="10.5" y="10.5" width="5" height="5" rx="1" />
    </svg>
  );
}
