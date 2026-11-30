/**
 * "Does this overlap any of these ranges?" in O(log n) per question.
 *
 * Smart typography and path links each ask that once per match, against
 * every code span, link target and hidden mark of the text being decorated.
 * A linear scan per match made the live preview quadratic in the length of
 * the document — the bulk of a keystroke's cost in a long file.
 */
export interface RangeIndex {
  /** [from, to) overlaps one of the ranges. */
  overlaps(from: number, to: number): boolean;
  /** pos lies strictly inside one of the ranges. */
  contains(pos: number): boolean;
}

export function rangeIndex(ranges: readonly { from: number; to: number }[]): RangeIndex {
  // Merge into disjoint, sorted spans. Only strictly overlapping ranges merge:
  // joining [a,b] and [b,c] would put b strictly inside, which neither was.
  const sorted = ranges.filter((r) => r.to > r.from).sort((a, b) => a.from - b.from);
  const froms: number[] = [];
  const tos: number[] = [];
  for (const r of sorted) {
    const last = tos.length - 1;
    if (last >= 0 && r.from < tos[last]) tos[last] = Math.max(tos[last], r.to);
    else {
      froms.push(r.from);
      tos.push(r.to);
    }
  }
  /** Index of the last span starting before `pos`, or -1. */
  const before = (pos: number) => {
    let lo = 0;
    let hi = froms.length - 1;
    let found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (froms[mid] < pos) {
        found = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return found;
  };
  return {
    overlaps(from, to) {
      const i = before(to);
      return i >= 0 && tos[i] > from;
    },
    contains(pos) {
      const i = before(pos);
      return i >= 0 && tos[i] > pos;
    },
  };
}
