import type { BranchInfo, TagInfo } from './types';

/**
 * Toggles `ref` in the selected branch/tag ref list while preserving order and uniqueness.
 */
export function toggleBranchSelection(current: readonly string[], ref: string): string[] {
  if (current.includes(ref)) {
    return current.filter((item) => item !== ref);
  }
  return [...current, ref];
}

/**
 * Selects a contiguous range between `anchor` and `target` in `visibleRefs`.
 * When `additive` is true, unions the range into `current` preserving existing order.
 */
export function selectBranchRange(
  current: readonly string[],
  visibleRefs: readonly string[],
  anchor: string | undefined,
  target: string,
  additive = false,
): string[] {
  const targetIdx = visibleRefs.indexOf(target);
  const anchorIdx = anchor !== undefined ? visibleRefs.indexOf(anchor) : -1;

  const rangeSlice =
    anchorIdx >= 0 && targetIdx >= 0
      ? visibleRefs.slice(Math.min(anchorIdx, targetIdx), Math.max(anchorIdx, targetIdx) + 1)
      : [target];

  if (!additive) {
    return Array.from(new Set(rangeSlice));
  }

  const next = Array.from(new Set(current));
  for (const item of rangeSlice) {
    if (!next.includes(item)) {
      next.push(item);
    }
  }
  return next;
}

/**
 * Removes selected refs that no longer exist in `branches` or `tags` (e.g. after deletion),
 * preserving order and uniqueness for remaining refs.
 */
export function pruneMissingBranchRefs(
  selectedRefs: readonly string[],
  branches: readonly Pick<BranchInfo, 'name' | 'shortName'>[],
  tags: readonly Pick<TagInfo, 'name'>[],
): string[] {
  const validRefs = new Set<string>();
  for (const b of branches) {
    validRefs.add(b.shortName);
    validRefs.add(b.name);
  }
  for (const tag of tags) {
    validRefs.add(tag.name);
    validRefs.add(`refs/tags/${tag.name}`);
  }

  const result: string[] = [];
  const seen = new Set<string>();
  for (const ref of selectedRefs) {
    if (validRefs.has(ref) && !seen.has(ref)) {
      seen.add(ref);
      result.push(ref);
    }
  }
  return result;
}
