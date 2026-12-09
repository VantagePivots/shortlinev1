import { useEffect, useState } from 'react';

/** The width from which the app lays itself out for a desk: the rail, side-by-side parts and fluid width hang on it. */
export const DESK_WIDTH = '(min-width: 1024px)';

/** True while the screen is 1024 px wide or more; false where the browser cannot say. Follows window changes. */
export function useDesk(): boolean {
  const [desk, setDesk] = useState(() => typeof window.matchMedia === 'function' && window.matchMedia(DESK_WIDTH).matches);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia(DESK_WIDTH);
    const update = () => setDesk(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  return desk;
}
