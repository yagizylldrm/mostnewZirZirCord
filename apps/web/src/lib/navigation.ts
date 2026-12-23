/** Pure helpers for keyboard navigation (no DOM, no store). */

/** The next id in `ids` from `current` in direction `dir`, wrapping around, that passes `accept`. */
export function adjacentChannel(ids: string[], current: string | undefined, dir: 1 | -1, accept: (id: string) => boolean = () => true): string | null {
  const n = ids.length;
  const at = current ? ids.indexOf(current) : -1;
  const from = at >= 0 ? at : dir === 1 ? -1 : n;
  for (let step = 1; step <= n; step++) {
    const id = ids[(((from + dir * step) % n) + n) % n];
    if (id !== current && accept(id)) return id;
  }
  return null;
}

/** Every word must appear in the name or the hint; names starting with the query come first. */
export function quickMatches<T extends { name: string; hint: string }>(items: T[], query: string): T[] {
  const q = query.trim().toLocaleLowerCase();
  if (!q) return items;
  const words = q.split(/\s+/);
  const rank = (i: T) => (i.name.toLocaleLowerCase().startsWith(q) ? 0 : 1);
  return items
    .filter((i) => words.every((w) => `${i.name} ${i.hint}`.toLocaleLowerCase().includes(w)))
    .sort((a, b) => rank(a) - rank(b));
}
