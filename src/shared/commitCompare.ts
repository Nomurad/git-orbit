import type { GitCommit } from './types';

export interface CommitComparePair {
  baseSha: string;
  targetSha: string;
}

/**
 * Orders two commits chronologically using the graph list (index 0 = newest).
 * Returns `{ baseSha: olderSha, targetSha: newerSha }` when both commits exist in `commits`.
 */
export function orderCommitsForCompare(
  commits: readonly Pick<GitCommit, 'sha'>[],
  shaA: string,
  shaB: string,
): CommitComparePair {
  if (shaA === shaB) {
    return { baseSha: shaA, targetSha: shaB };
  }

  const indexA = commits.findIndex((c) => c.sha === shaA);
  const indexB = commits.findIndex((c) => c.sha === shaB);

  if (indexA >= 0 && indexB >= 0) {
    // Larger index is older in git log order
    return indexA > indexB
      ? { baseSha: shaA, targetSha: shaB }
      : { baseSha: shaB, targetSha: shaA };
  }

  return { baseSha: shaA, targetSha: shaB };
}

export type CtrlClickCompareAction =
  | { kind: 'compare'; pair: CommitComparePair }
  | { kind: 'single'; sha: string };

/**
 * Resolves the next selection or comparison action when Ctrl/Cmd+Clicking a commit row.
 */
export function resolveCtrlClickCompareAction(params: {
  clickedSha: string;
  selectedSha?: string;
  compareAnchorSha?: string;
  comparePair?: CommitComparePair;
  commits: readonly Pick<GitCommit, 'sha'>[];
}): CtrlClickCompareAction {
  const { clickedSha, selectedSha, compareAnchorSha, comparePair, commits } = params;

  if (comparePair) {
    if (clickedSha === comparePair.baseSha) {
      return { kind: 'single', sha: comparePair.targetSha };
    }
    if (clickedSha === comparePair.targetSha) {
      return { kind: 'single', sha: comparePair.baseSha };
    }
    return {
      kind: 'compare',
      pair: orderCommitsForCompare(commits, comparePair.baseSha, clickedSha),
    };
  }

  if (compareAnchorSha && compareAnchorSha !== clickedSha) {
    return {
      kind: 'compare',
      pair: orderCommitsForCompare(commits, compareAnchorSha, clickedSha),
    };
  }

  if (selectedSha && selectedSha !== clickedSha) {
    return {
      kind: 'compare',
      pair: orderCommitsForCompare(commits, selectedSha, clickedSha),
    };
  }

  return { kind: 'single', sha: clickedSha };
}
