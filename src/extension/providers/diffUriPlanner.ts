import * as path from 'node:path';
import { WORKING_TREE_SHA, type ChangedFile } from '../../shared/types';
import { normalizeRepoPath } from '../git/lastRepoStore';

const WINDOWS_DRIVE_RE = /^[A-Za-z]:(?:[\\/]|$)/;

export interface UriLike {
  readonly fsPath: string;
}

export interface VsCodeGitRepositoryLike<TUri extends UriLike = UriLike> {
  readonly rootUri: TUri;
}

export interface VsCodeGitApiLike<TUri extends UriLike = UriLike> {
  readonly repositories: readonly VsCodeGitRepositoryLike<TUri>[];
  getRepository?(uri: TUri): VsCodeGitRepositoryLike<TUri> | null;
  toGitUri?(uri: TUri, ref: string): TUri;
}

export interface ParsedGitOrbitQuery {
  repoPath: string;
  rev: string;
  filePath: string;
}

export interface DiffUriBuilders<TUri> {
  workingTreeUri: (filePath: string) => TUri;
  revisionUri: (rev: string, filePath: string) => TUri;
  emptyUri: (filePath: string) => TUri;
}

export interface CommitFileDiffPlan<TUri> {
  leftUri: TUri;
  rightUri: TUri;
  title: string;
}

/**
 * Compares two repository paths after normalization, ignoring case on Windows or Windows-style drive paths.
 */
export function isSameRepoPath(a: string, b: string): boolean {
  const normA = normalizeRepoPath(a);
  const normB = normalizeRepoPath(b);
  if (!normA || !normB) {
    return false;
  }

  if (
    process.platform === 'win32' ||
    WINDOWS_DRIVE_RE.test(normA) ||
    WINDOWS_DRIVE_RE.test(normB)
  ) {
    return normA.toLowerCase() === normB.toLowerCase();
  }

  return normA === normB;
}

/**
 * Splits a relative file path into POSIX segments, stripping empty segments.
 */
export function splitRelativePathSegments(filePath: string): string[] {
  return filePath
    .replace(/\\/g, '/')
    .split('/')
    .filter((segment) => segment.length > 0);
}

/**
 * Resolves a native `vscode.git` revision URI when the target repository is managed by `vscode.git`.
 * Returns `undefined` when `vscode.git` does not manage the repo or the file belongs to a nested repo/submodule.
 */
export function resolveVsCodeGitUri<TUri extends UriLike>(params: {
  repoPath: string;
  rev: string;
  filePath: string;
  api?: VsCodeGitApiLike<TUri>;
  joinRepoFileUri: (rootUri: TUri, segments: string[]) => TUri;
}): TUri | undefined {
  const { repoPath, rev, filePath, api, joinRepoFileUri } = params;
  if (!api || typeof api.toGitUri !== 'function') {
    return undefined;
  }

  const matchedRepo = api.repositories.find((repo) =>
    isSameRepoPath(repo.rootUri.fsPath, repoPath),
  );
  if (!matchedRepo) {
    return undefined;
  }

  const canonicalFileUri = joinRepoFileUri(
    matchedRepo.rootUri,
    splitRelativePathSegments(filePath),
  );

  if (typeof api.getRepository === 'function') {
    const owner = api.getRepository(canonicalFileUri);
    if (!owner || !isSameRepoPath(owner.rootUri.fsPath, repoPath)) {
      return undefined;
    }
  }

  return api.toGitUri(canonicalFileUri, rev);
}

/**
 * Parses query parameters from a `git-orbit:` virtual document URI.
 */
export function parseGitOrbitQuery(query: string): ParsedGitOrbitQuery | undefined {
  const params = new URLSearchParams(query);
  const repoPath = params.get('repo');
  const rev = params.get('rev');
  const filePath = params.get('path');

  if (!repoPath || !rev || !filePath) {
    return undefined;
  }

  return { repoPath, rev, filePath };
}

/**
 * Plans the left/right URIs and editor title for opening a commit or working-tree file diff.
 */
export function planCommitFileDiff<TUri>(
  params: {
    sha: string;
    parentRev?: string;
    file: ChangedFile;
  },
  builders: DiffUriBuilders<TUri>,
): CommitFileDiffPlan<TUri> {
  const { sha, parentRev, file } = params;
  const fileName = path.posix.basename(file.path.replace(/\\/g, '/'));

  if (sha === WORKING_TREE_SHA) {
    if (file.status === '?' || file.status === 'A') {
      return {
        leftUri: builders.emptyUri(file.path),
        rightUri: builders.workingTreeUri(file.path),
        title: `${fileName} (Working Tree)`,
      };
    }
    if (file.status === 'D') {
      return {
        leftUri: builders.revisionUri('HEAD', file.oldPath ?? file.path),
        rightUri: builders.emptyUri(file.path),
        title: `${fileName} (Deleted in Working Tree)`,
      };
    }
    return {
      leftUri: builders.revisionUri('HEAD', file.oldPath ?? file.path),
      rightUri: builders.workingTreeUri(file.path),
      title: `${fileName} (HEAD ↔ Working Tree)`,
    };
  }

  const shortSha = sha.slice(0, 7);

  if (file.status === 'A' || !parentRev) {
    return {
      leftUri: builders.emptyUri(file.path),
      rightUri: builders.revisionUri(sha, file.path),
      title: `${fileName} (${shortSha} · Added)`,
    };
  }

  if (file.status === 'D') {
    return {
      leftUri: builders.revisionUri(parentRev, file.oldPath ?? file.path),
      rightUri: builders.emptyUri(file.path),
      title: `${fileName} (${shortSha} · Deleted)`,
    };
  }

  return {
    leftUri: builders.revisionUri(parentRev, file.oldPath ?? file.path),
    rightUri: builders.revisionUri(sha, file.path),
    title: `${fileName} (${parentRev.slice(0, 7)} ↔ ${shortSha})`,
  };
}

/**
 * Plans the left/right URIs and editor title for opening a file diff between two selected commits.
 */
export function planCommitComparisonFileDiff<TUri>(
  params: {
    baseSha: string;
    targetSha: string;
    file: ChangedFile;
  },
  builders: DiffUriBuilders<TUri>,
): CommitFileDiffPlan<TUri> {
  const { baseSha, targetSha, file } = params;
  const fileName = path.posix.basename(file.path.replace(/\\/g, '/'));
  const formatLabel = (sha: string) => (sha === WORKING_TREE_SHA ? 'Working Tree' : sha.slice(0, 7));
  const leftLabel = formatLabel(baseSha);
  const rightLabel = formatLabel(targetSha);

  const sideUri = (sha: string, filePath: string): TUri =>
    sha === WORKING_TREE_SHA ? builders.workingTreeUri(filePath) : builders.revisionUri(sha, filePath);

  if (file.status === 'A' || file.status === '?') {
    return {
      leftUri: builders.emptyUri(file.path),
      rightUri: sideUri(targetSha, file.path),
      title: `${fileName} (${leftLabel} ↔ ${rightLabel} · Added)`,
    };
  }

  if (file.status === 'D') {
    return {
      leftUri: sideUri(baseSha, file.oldPath ?? file.path),
      rightUri: builders.emptyUri(file.path),
      title: `${fileName} (${leftLabel} ↔ ${rightLabel} · Deleted)`,
    };
  }

  return {
    leftUri: sideUri(baseSha, file.oldPath ?? file.path),
    rightUri: sideUri(targetSha, file.path),
    title: `${fileName} (${leftLabel} ↔ ${rightLabel})`,
  };
}
