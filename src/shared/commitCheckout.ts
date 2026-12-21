import type { BranchInfo } from './types';

export type CommitCheckoutCandidate =
  | { kind: 'local'; branch: BranchInfo }
  | { kind: 'remote'; branch: BranchInfo; localName: string };

export type CommitCheckoutPlan =
  | { kind: 'switch-local'; branch: BranchInfo; alreadyCurrent: boolean }
  | { kind: 'track-remote'; branch: BranchInfo; localName: string }
  | {
      kind: 'select-branch';
      sha: string;
      candidates: CommitCheckoutCandidate[];
      alreadyDetachedAtCommit: boolean;
    }
  | { kind: 'detached'; sha: string; alreadyDetachedAtCommit: boolean };

/**
 * Extracts the local branch name corresponding to a remote-tracking branch ref.
 */
export function extractRemoteBranchLocalName(
  branch: Pick<BranchInfo, 'shortName' | 'remoteName'>,
): string | null {
  let localName: string;
  if (branch.remoteName && branch.shortName.startsWith(`${branch.remoteName}/`)) {
    localName = branch.shortName.slice(branch.remoteName.length + 1);
  } else {
    const slashIdx = branch.shortName.indexOf('/');
    if (slashIdx <= 0) {
      return null;
    }
    localName = branch.shortName.slice(slashIdx + 1);
  }

  if (!localName || localName === 'HEAD') {
    return null;
  }
  return localName;
}

/**
 * Resolves how checking out a commit should behave based on branches pointing at it.
 * Priority: local branch(es) -> untracked remote branch(es) -> detached HEAD.
 */
export function resolveCommitCheckoutPlan(
  commitSha: string,
  branches: readonly BranchInfo[],
  headSha: string | null,
): CommitCheckoutPlan {
  const localBranches = branches.filter((b) => !b.isRemote);
  const currentBranch = localBranches.find((b) => b.current) ?? null;
  const isDetachedHead = currentBranch === null;
  const alreadyDetachedAtCommit = Boolean(isDetachedHead && headSha && headSha === commitSha);
  const localAtCommit = localBranches.filter((b) => b.sha === commitSha);

  if (localAtCommit.length === 1) {
    return {
      kind: 'switch-local',
      branch: localAtCommit[0],
      alreadyCurrent: localAtCommit[0].current,
    };
  }

  if (localAtCommit.length > 1) {
    const sorted = [...localAtCommit].sort(
      (a, b) => Number(a.current) - Number(b.current) || a.shortName.localeCompare(b.shortName),
    );
    return {
      kind: 'select-branch',
      sha: commitSha,
      candidates: sorted.map((branch) => ({ kind: 'local', branch })),
      alreadyDetachedAtCommit,
    };
  }

  const existingLocalNames = new Set(localBranches.map((b) => b.shortName));
  const trackableRemotes: Array<{ kind: 'remote'; branch: BranchInfo; localName: string }> = [];
  for (const branch of branches) {
    if (!branch.isRemote || branch.sha !== commitSha) {
      continue;
    }
    const localName = extractRemoteBranchLocalName(branch);
    if (localName !== null && !existingLocalNames.has(localName)) {
      trackableRemotes.push({ kind: 'remote', branch, localName });
    }
  }
  trackableRemotes.sort((a, b) => a.branch.shortName.localeCompare(b.branch.shortName));

  if (trackableRemotes.length === 1) {
    return {
      kind: 'track-remote',
      branch: trackableRemotes[0].branch,
      localName: trackableRemotes[0].localName,
    };
  }

  if (trackableRemotes.length > 1) {
    return {
      kind: 'select-branch',
      sha: commitSha,
      candidates: trackableRemotes,
      alreadyDetachedAtCommit,
    };
  }

  return {
    kind: 'detached',
    sha: commitSha,
    alreadyDetachedAtCommit,
  };
}

/**
 * Returns whether the checkout action for the resolved plan is a no-op at current HEAD.
 */
export function isCommitCheckoutDisabled(plan: CommitCheckoutPlan): boolean {
  return (
    (plan.kind === 'switch-local' && plan.alreadyCurrent) ||
    (plan.kind === 'detached' && plan.alreadyDetachedAtCommit)
  );
}
