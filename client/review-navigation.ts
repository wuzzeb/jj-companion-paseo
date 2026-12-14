/**
 * The row a next/previous navigation should select, or null when the list cannot move.
 * A missing `currentIndex` enters the list at its first row; navigation stops at the ends.
 */
export function navigationIndex(
  count: number,
  currentIndex: number | null,
  delta: number,
): number | null {
  if (count === 0) return null;
  if (currentIndex === null) return 0;
  const next = currentIndex + delta;
  return next < 0 || next >= count ? null : next;
}
