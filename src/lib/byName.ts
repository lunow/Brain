/**
 * Natural, case-insensitive ordering — so "Chapter 2" sorts before
 * "Chapter 10" rather than after it, the way Finder orders them. Built once
 * at module scope: constructing an Intl.Collator is comparatively expensive
 * and every open folder re-sorts on render. The file tree and the sibling
 * file shortcut both order by it, so they agree on what's next.
 */
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export function byName<T extends { name: string }>(entries: T[] | undefined): T[] {
  return entries ? [...entries].sort((a, b) => collator.compare(a.name, b.name)) : [];
}
