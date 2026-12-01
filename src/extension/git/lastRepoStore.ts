import * as path from 'node:path';
import type { RepoInfo } from '../../shared/types';

export const LAST_ACTIVE_REPO_KEY = 'gitOrbit.lastActiveRepoPath';

export interface MementoLike {
  get<T>(key: string): T | undefined;
  update(key: string, value: unknown): Thenable<void>;
}

const WINDOWS_DRIVE_RE = /^[A-Za-z]:(?:[\\/]|$)/;

/**
 * Normalizes a filesystem path for cross-session repository matching.
 */
export function normalizeRepoPath(repoPath: string): string {
  const trimmed = repoPath.trim();
  if (!trimmed) {
    return '';
  }

  if (WINDOWS_DRIVE_RE.test(trimmed)) {
    const resolved = path.win32.resolve(trimmed);
    return resolved.charAt(0).toLowerCase() + resolved.slice(1);
  }

  const resolved = path.resolve(trimmed);
  return process.platform === 'win32'
    ? resolved.charAt(0).toLowerCase() + resolved.slice(1)
    : resolved;
}

/**
 * Finds a repository in `repos` matching `targetPath` after path normalization,
 * returning the canonical `path` stored on the discovered `RepoInfo`.
 */
export function findMatchingRepo(
  repos: readonly Pick<RepoInfo, 'path'>[],
  targetPath: string | undefined,
): string | undefined {
  if (!targetPath) {
    return undefined;
  }
  const normalizedTarget = normalizeRepoPath(targetPath);
  if (!normalizedTarget) {
    return undefined;
  }
  const matched = repos.find((repo) => normalizeRepoPath(repo.path) === normalizedTarget);
  return matched?.path;
}

/**
 * Stores and restores the last selected repository strictly per VS Code workspace (`workspaceState`),
 * so opening an individual repository in another window never overwrites a parent workspace's memory.
 */
export class LastRepoStore {
  constructor(private readonly workspaceState?: MementoLike) {}

  resolveInitialRepo(repos: readonly Pick<RepoInfo, 'path'>[]): string | undefined {
    if (repos.length === 0) {
      return undefined;
    }

    const savedWorkspace = this.workspaceState?.get<string>(LAST_ACTIVE_REPO_KEY);
    const workspaceMatch = findMatchingRepo(repos, savedWorkspace);
    if (workspaceMatch) {
      return workspaceMatch;
    }

    return repos[0].path;
  }

  async saveLastRepo(repoPath: string): Promise<void> {
    const normalized = normalizeRepoPath(repoPath);
    if (!normalized) {
      return;
    }
    await this.workspaceState?.update(LAST_ACTIVE_REPO_KEY, normalized);
  }
}
