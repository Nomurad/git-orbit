import { describe, expect, it } from 'vitest';
import {
  isSameRepoPath,
  parseGitOrbitQuery,
  planCommitComparisonFileDiff,
  planCommitFileDiff,
  resolveVsCodeGitUri,
  splitRelativePathSegments,
  type UriLike,
  type VsCodeGitApiLike,
} from '../src/extension/providers/diffUriPlanner';
import { WORKING_TREE_SHA, type ChangedFile } from '../src/shared/types';

interface FakeUri extends UriLike {
  scheme: string;
  authority: string;
  path: string;
  query?: string;
}

function makeFileUri(fsPath: string, authority = ''): FakeUri {
  return {
    scheme: 'file',
    authority,
    path: `/${fsPath.replace(/\\/g, '/').replace(/^\/+/, '')}`,
    fsPath,
  };
}

function joinFakeUri(rootUri: FakeUri, segments: string[]): FakeUri {
  const joinedFsPath = [rootUri.fsPath.replace(/[\\/]+$/, ''), ...segments].join('/');
  return {
    scheme: rootUri.scheme,
    authority: rootUri.authority,
    path: `${rootUri.path.replace(/\/+$/, '')}/${segments.join('/')}`,
    fsPath: joinedFsPath,
  };
}

describe('isSameRepoPath', () => {
  it('matches Windows paths regardless of drive-letter casing, directory casing, slashes, or trailing slash', () => {
    expect(isSameRepoPath('e:\\Repos\\Git-Orbit', 'E:/repos/git-orbit/')).toBe(true);
    expect(isSameRepoPath('C:\\work\\project\\', 'c:\\Work\\Project')).toBe(true);
  });

  it('returns false for distinct paths or empty strings', () => {
    expect(isSameRepoPath('e:\\repos\\alpha', 'e:\\repos\\beta')).toBe(false);
    expect(isSameRepoPath('', 'e:\\repos\\alpha')).toBe(false);
    expect(isSameRepoPath('e:\\repos\\alpha', '   ')).toBe(false);
  });
});

describe('splitRelativePathSegments', () => {
  it('normalizes Windows and POSIX separators and strips empty segments', () => {
    expect(splitRelativePathSegments('src\\extension//providers/diffUriPlanner.ts')).toEqual([
      'src',
      'extension',
      'providers',
      'diffUriPlanner.ts',
    ]);
  });
});

describe('resolveVsCodeGitUri', () => {
  it('builds a native git: URI preserving repo.rootUri casing and authority', () => {
    const rootUri = makeFileUri('E:\\Repos\\Git-Orbit', 'wsl+ubuntu');
    const api: VsCodeGitApiLike<FakeUri> = {
      repositories: [{ rootUri }],
      getRepository: () => ({ rootUri }),
      toGitUri: (uri, ref) => ({
        ...uri,
        scheme: 'git',
        query: JSON.stringify({ path: uri.fsPath, ref }),
      }),
    };

    const resolved = resolveVsCodeGitUri({
      repoPath: 'e:/repos/git-orbit',
      rev: 'abc1234',
      filePath: 'src/extension/extension.ts',
      api,
      joinRepoFileUri: joinFakeUri,
    });

    expect(resolved).toBeDefined();
    expect(resolved?.scheme).toBe('git');
    expect(resolved?.authority).toBe('wsl+ubuntu');
    expect(resolved?.fsPath).toBe('E:\\Repos\\Git-Orbit/src/extension/extension.ts');
    expect(resolved?.query).toBe(
      JSON.stringify({
        path: 'E:\\Repos\\Git-Orbit/src/extension/extension.ts',
        ref: 'abc1234',
      }),
    );
  });

  it('returns undefined when api is missing or does not expose toGitUri', () => {
    expect(
      resolveVsCodeGitUri({
        repoPath: 'e:\\repos\\git-orbit',
        rev: 'abc1234',
        filePath: 'README.md',
        api: undefined,
        joinRepoFileUri: joinFakeUri,
      }),
    ).toBeUndefined();

    const apiWithoutToGitUri: VsCodeGitApiLike<FakeUri> = {
      repositories: [{ rootUri: makeFileUri('e:\\repos\\git-orbit') }],
    };

    expect(
      resolveVsCodeGitUri({
        repoPath: 'e:\\repos\\git-orbit',
        rev: 'abc1234',
        filePath: 'README.md',
        api: apiWithoutToGitUri,
        joinRepoFileUri: joinFakeUri,
      }),
    ).toBeUndefined();
  });

  it('returns undefined when repository is not managed by vscode.git', () => {
    const api: VsCodeGitApiLike<FakeUri> = {
      repositories: [{ rootUri: makeFileUri('e:\\repos\\other-repo') }],
      toGitUri: (uri, ref) => ({ ...uri, scheme: 'git', query: ref }),
    };

    expect(
      resolveVsCodeGitUri({
        repoPath: 'e:\\repos\\git-orbit',
        rev: 'abc1234',
        filePath: 'README.md',
        api,
        joinRepoFileUri: joinFakeUri,
      }),
    ).toBeUndefined();
  });

  it('returns undefined when getRepository resolves the file to a nested submodule or different repo', () => {
    const parentRoot = makeFileUri('e:\\repos\\parent');
    const submoduleRoot = makeFileUri('e:\\repos\\parent\\packages\\sub');

    const api: VsCodeGitApiLike<FakeUri> = {
      repositories: [{ rootUri: parentRoot }, { rootUri: submoduleRoot }],
      getRepository: () => ({ rootUri: submoduleRoot }),
      toGitUri: (uri, ref) => ({ ...uri, scheme: 'git', query: ref }),
    };

    expect(
      resolveVsCodeGitUri({
        repoPath: 'e:\\repos\\parent',
        rev: 'abc1234',
        filePath: 'packages/sub/index.ts',
        api,
        joinRepoFileUri: joinFakeUri,
      }),
    ).toBeUndefined();
  });
});

describe('planCommitFileDiff', () => {
  const builders = {
    workingTreeUri: (filePath: string) => `file:${filePath}`,
    revisionUri: (rev: string, filePath: string) => `git:${rev}:${filePath}`,
    emptyUri: (filePath: string) => `git-orbit:__EMPTY__:${filePath}`,
  };

  it('uses revisionUri on both sides for modified commit history files', () => {
    const file: ChangedFile = { path: 'src/app.ts', status: 'M' };
    const plan = planCommitFileDiff(
      { sha: 'abcdef1234567', parentRev: '1234567890abc', file },
      builders,
    );

    expect(plan).toEqual({
      leftUri: 'git:1234567890abc:src/app.ts',
      rightUri: 'git:abcdef1234567:src/app.ts',
      title: 'app.ts (1234567 ↔ abcdef1)',
    });
  });

  it('uses oldPath on left and path on right for renamed commit history files', () => {
    const file: ChangedFile = {
      path: 'src/newName.ts',
      oldPath: 'src/oldName.ts',
      status: 'R',
    };
    const plan = planCommitFileDiff(
      { sha: 'abcdef1234567', parentRev: '1234567890abc', file },
      builders,
    );

    expect(plan).toEqual({
      leftUri: 'git:1234567890abc:src/oldName.ts',
      rightUri: 'git:abcdef1234567:src/newName.ts',
      title: 'newName.ts (1234567 ↔ abcdef1)',
    });
  });

  it('uses emptyUri on left and revisionUri on right for added files and root commits', () => {
    const addedFile: ChangedFile = { path: 'src/added.ts', status: 'A' };
    expect(
      planCommitFileDiff(
        { sha: 'abcdef1234567', parentRev: '1234567890abc', file: addedFile },
        builders,
      ),
    ).toEqual({
      leftUri: 'git-orbit:__EMPTY__:src/added.ts',
      rightUri: 'git:abcdef1234567:src/added.ts',
      title: 'added.ts (abcdef1 · Added)',
    });

    const rootCommitModified: ChangedFile = { path: 'README.md', status: 'M' };
    expect(
      planCommitFileDiff(
        { sha: 'abcdef1234567', parentRev: undefined, file: rootCommitModified },
        builders,
      ),
    ).toEqual({
      leftUri: 'git-orbit:__EMPTY__:README.md',
      rightUri: 'git:abcdef1234567:README.md',
      title: 'README.md (abcdef1 · Added)',
    });
  });

  it('uses revisionUri on left and emptyUri on right for deleted commit history files', () => {
    const deletedFile: ChangedFile = {
      path: 'src/removed.ts',
      oldPath: 'src/removedOld.ts',
      status: 'D',
    };
    const plan = planCommitFileDiff(
      { sha: 'abcdef1234567', parentRev: '1234567890abc', file: deletedFile },
      builders,
    );

    expect(plan).toEqual({
      leftUri: 'git:1234567890abc:src/removedOld.ts',
      rightUri: 'git-orbit:__EMPTY__:src/removed.ts',
      title: 'removed.ts (abcdef1 · Deleted)',
    });
  });

  it('plans working tree diffs for modified, added/untracked, and deleted files', () => {
    expect(
      planCommitFileDiff(
        { sha: WORKING_TREE_SHA, file: { path: 'src/mod.ts', status: 'M' } },
        builders,
      ),
    ).toEqual({
      leftUri: 'git:HEAD:src/mod.ts',
      rightUri: 'file:src/mod.ts',
      title: 'mod.ts (HEAD ↔ Working Tree)',
    });

    expect(
      planCommitFileDiff(
        { sha: WORKING_TREE_SHA, file: { path: 'src/untracked.ts', status: '?' } },
        builders,
      ),
    ).toEqual({
      leftUri: 'git-orbit:__EMPTY__:src/untracked.ts',
      rightUri: 'file:src/untracked.ts',
      title: 'untracked.ts (Working Tree)',
    });

    expect(
      planCommitFileDiff(
        { sha: WORKING_TREE_SHA, file: { path: 'src/added.ts', status: 'A' } },
        builders,
      ),
    ).toEqual({
      leftUri: 'git-orbit:__EMPTY__:src/added.ts',
      rightUri: 'file:src/added.ts',
      title: 'added.ts (Working Tree)',
    });

    expect(
      planCommitFileDiff(
        { sha: WORKING_TREE_SHA, file: { path: 'src/del.ts', status: 'D' } },
        builders,
      ),
    ).toEqual({
      leftUri: 'git:HEAD:src/del.ts',
      rightUri: 'git-orbit:__EMPTY__:src/del.ts',
      title: 'del.ts (Deleted in Working Tree)',
    });
  });
});

describe('parseGitOrbitQuery', () => {
  it('extracts repoPath, rev, and filePath from valid query strings', () => {
    const query = new URLSearchParams({
      repo: 'e:\\repos\\git-orbit',
      rev: 'HEAD',
      path: 'src/extension/extension.ts',
    }).toString();

    expect(parseGitOrbitQuery(query)).toEqual({
      repoPath: 'e:\\repos\\git-orbit',
      rev: 'HEAD',
      filePath: 'src/extension/extension.ts',
    });
  });

  it('returns undefined when any required parameter is missing or empty', () => {
    expect(parseGitOrbitQuery('repo=e%3A%2Frepo&rev=HEAD')).toBeUndefined();
    expect(parseGitOrbitQuery('repo=&rev=HEAD&path=a.ts')).toBeUndefined();
    expect(parseGitOrbitQuery('')).toBeUndefined();
  });
});

describe('planCommitComparisonFileDiff', () => {
  const builders = {
    workingTreeUri: (filePath: string) => `file:${filePath}`,
    revisionUri: (rev: string, filePath: string) => `git:${rev}:${filePath}`,
    emptyUri: (filePath: string) => `git-orbit:__EMPTY__:${filePath}`,
  };

  it('plans modified and renamed diffs between two commits', () => {
    expect(
      planCommitComparisonFileDiff(
        {
          baseSha: '1111111aaaaaaa',
          targetSha: '2222222bbbbbbb',
          file: { path: 'src/app.ts', status: 'M' },
        },
        builders,
      ),
    ).toEqual({
      leftUri: 'git:1111111aaaaaaa:src/app.ts',
      rightUri: 'git:2222222bbbbbbb:src/app.ts',
      title: 'app.ts (1111111 ↔ 2222222)',
    });

    expect(
      planCommitComparisonFileDiff(
        {
          baseSha: '1111111aaaaaaa',
          targetSha: '2222222bbbbbbb',
          file: { path: 'src/new.ts', oldPath: 'src/old.ts', status: 'R' },
        },
        builders,
      ),
    ).toEqual({
      leftUri: 'git:1111111aaaaaaa:src/old.ts',
      rightUri: 'git:2222222bbbbbbb:src/new.ts',
      title: 'new.ts (1111111 ↔ 2222222)',
    });
  });

  it('plans added, deleted, and WORKING_TREE_SHA diffs on either side', () => {
    expect(
      planCommitComparisonFileDiff(
        {
          baseSha: '1111111aaaaaaa',
          targetSha: WORKING_TREE_SHA,
          file: { path: 'src/added.ts', status: 'A' },
        },
        builders,
      ),
    ).toEqual({
      leftUri: 'git-orbit:__EMPTY__:src/added.ts',
      rightUri: 'file:src/added.ts',
      title: 'added.ts (1111111 ↔ Working Tree · Added)',
    });

    expect(
      planCommitComparisonFileDiff(
        {
          baseSha: WORKING_TREE_SHA,
          targetSha: '2222222bbbbbbb',
          file: { path: 'src/removed.ts', status: 'D' },
        },
        builders,
      ),
    ).toEqual({
      leftUri: 'file:src/removed.ts',
      rightUri: 'git-orbit:__EMPTY__:src/removed.ts',
      title: 'removed.ts (Working Tree ↔ 2222222 · Deleted)',
    });
  });
});
