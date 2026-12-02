import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { GitExecutor } from '../src/extension/git/gitExecutor';
import {
  getBranches,
  getCommitComparison,
  getCommitDetails,
  getCommitLog,
  getRefs,
  getStashes,
  getTags,
  getWorkingTreeStatus,
  parseAllRefsOutput,
  parseForEachRefBranches,
  parsePorcelainStatusZ,
  parseSubmoduleStatusLines,
  resolveLogBranchRefs,
} from '../src/extension/git/logParser';
import {
  buildSubmoduleActionArgs,
  gitCreateBranch,
  gitCreateTag,
  gitMerge,
  gitStashAction,
  gitStashSave,
} from '../src/extension/git/operations';
import { WORKING_TREE_SHA, type BranchInfo } from '../src/shared/types';

const tempDirs: string[] = [];

function makeTempRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'git-orbit-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe('logParser unit parsers', () => {
  it('parses for-each-ref branches with ahead/behind and ignores symrefs', () => {
    const raw = [
      '*\x00refs/heads/main\x00main\x001111111\x00origin/main\x00ahead 2, behind 1\x00',
      ' \x00refs/remotes/origin/main\x00origin/main\x002222222\x00\x00\x00',
      ' \x00refs/remotes/origin/HEAD\x00origin/HEAD\x002222222\x00\x00\x00refs/remotes/origin/main',
    ].join('\n');

    const branches = parseForEachRefBranches(raw);
    expect(branches).toHaveLength(2);
    expect(branches[0]).toMatchObject({
      shortName: 'main',
      current: true,
      isRemote: false,
      ahead: 2,
      behind: 1,
      upstream: 'origin/main',
    });
    expect(branches[1]).toMatchObject({
      shortName: 'origin/main',
      isRemote: true,
      remoteName: 'origin',
    });
  });

  it('parses porcelain v1 -z status including UTF-8 filenames, conflicts, and renames', () => {
    const raw = [
      'M  src/index.ts',
      ' M 日本語ファイル.md',
      'UU conflict.txt',
      'R  new-name.ts',
      'old-name.ts',
      '?? untracked.json',
      '',
    ].join('\x00');

    const parsed = parsePorcelainStatusZ(raw);
    expect(parsed.summary).toEqual({ staged: 2, unstaged: 2, untracked: 1 });
    expect(parsed.conflictedFiles).toEqual(['conflict.txt']);
    expect(parsed.files.find((f) => f.path === '日本語ファイル.md')?.status).toBe('M');
    expect(parsed.files.find((f) => f.path === 'new-name.ts')?.oldPath).toBe('old-name.ts');
  });

  it('parses submodule status lines accurately', () => {
    const raw = [
      ' a1b2c3d4 libs/core (v1.0.0)',
      '-e5f6a7b8 libs/uninit',
      '+99887766 libs/outdated (heads/main)',
      'U12345678 libs/conflicted',
    ].join('\n');

    const subs = parseSubmoduleStatusLines(raw, '/repo');
    expect(subs.map((s) => ({ path: s.path, status: s.status }))).toEqual([
      { path: 'libs/core', status: 'clean' },
      { path: 'libs/uninit', status: 'uninitialized' },
      { path: 'libs/outdated', status: 'mismatch' },
      { path: 'libs/conflicted', status: 'conflict' },
    ]);
  });

  it('parses combined refs output for branches, symrefs, and descending creator-date tags', () => {
    const raw = [
      '*\x00refs/heads/main\x00main\x001111111\x00\x00origin/main\x00ahead 3, behind 1\x00\x001700000100',
      ' \x00refs/remotes/origin/main\x00origin/main\x002222222\x00\x00\x00\x00\x001700000050',
      ' \x00refs/remotes/origin/HEAD\x00origin/HEAD\x002222222\x00\x00\x00\x00refs/remotes/origin/main\x001700000050',
      ' \x00refs/tags/v0.1.0\x00v0.1.0\x00aaaa111\x00\x00\x00\x00\x001700000000',
      ' \x00refs/tags/v0.2.0\x00v0.2.0\x00tagobj99\x00bbbb222\x00\x00\x00\x001700000500',
    ].join('\n');

    const { branches, tags } = parseAllRefsOutput(raw);
    expect(branches).toHaveLength(2);
    expect(branches[0]).toMatchObject({
      shortName: 'main',
      current: true,
      ahead: 3,
      behind: 1,
      upstream: 'origin/main',
    });
    expect(branches[1]).toMatchObject({
      shortName: 'origin/main',
      isRemote: true,
      remoteName: 'origin',
    });
    expect(tags).toEqual([
      { name: 'v0.2.0', sha: 'bbbb222' },
      { name: 'v0.1.0', sha: 'aaaa111' },
    ]);
  });

  it('resolves tracking branches for selected local branches only when remotes are shown and tracking ref exists', () => {
    const branches: BranchInfo[] = [
      {
        name: 'refs/heads/main',
        shortName: 'main',
        isRemote: false,
        current: true,
        sha: '111',
        upstream: 'origin/main',
        ahead: 1,
        behind: 1,
      },
      {
        name: 'refs/remotes/origin/main',
        shortName: 'origin/main',
        isRemote: true,
        remoteName: 'origin',
        current: false,
        sha: '222',
        ahead: 0,
        behind: 0,
      },
      {
        name: 'refs/heads/feat',
        shortName: 'feat',
        isRemote: false,
        current: false,
        sha: '333',
        upstream: 'upstream/release-1',
        ahead: 0,
        behind: 0,
      },
      {
        name: 'refs/remotes/upstream/release-1',
        shortName: 'upstream/release-1',
        isRemote: true,
        remoteName: 'upstream',
        current: false,
        sha: '444',
        ahead: 0,
        behind: 0,
      },
      {
        name: 'refs/heads/local-only',
        shortName: 'local-only',
        isRemote: false,
        current: false,
        sha: '555',
        ahead: 0,
        behind: 0,
      },
      {
        name: 'refs/heads/gone-branch',
        shortName: 'gone-branch',
        isRemote: false,
        current: false,
        sha: '666',
        upstream: 'origin/gone-branch',
        ahead: 0,
        behind: 0,
      },
    ];

    expect(resolveLogBranchRefs({ branches: ['main'], hideRemotes: false }, branches)).toEqual([
      'main',
      'refs/remotes/origin/main',
    ]);
    expect(resolveLogBranchRefs({ branches: ['feat'] }, branches)).toEqual([
      'feat',
      'refs/remotes/upstream/release-1',
    ]);
    expect(resolveLogBranchRefs({ branches: ['main'], hideRemotes: true }, branches)).toEqual([
      'main',
    ]);
    expect(resolveLogBranchRefs({ branches: ['local-only'], hideRemotes: false }, branches)).toEqual([
      'local-only',
    ]);
    expect(resolveLogBranchRefs({ branches: ['gone-branch'], hideRemotes: false }, branches)).toEqual([
      'gone-branch',
    ]);
    expect(resolveLogBranchRefs({ branches: ['origin/main'], hideRemotes: false }, branches)).toEqual([
      'origin/main',
    ]);
    expect(resolveLogBranchRefs({ branches: ['v0.1.0'], hideRemotes: false }, branches)).toEqual([
      'v0.1.0',
    ]);
    expect(
      resolveLogBranchRefs({ branches: ['main', 'origin/main'], hideRemotes: false }, branches),
    ).toEqual(['main', 'origin/main']);
    expect(
      resolveLogBranchRefs({ branches: ['origin/main', 'main'], hideRemotes: false }, branches),
    ).toEqual(['origin/main', 'main']);
  });
});

describe('logParser & operations real Git integration', () => {
  it('reads branches, tags, stashes, merge commit details, and filters in a real Git repo', async () => {
    const repo = makeTempRepo();
    const executor = new GitExecutor();

    await executor.exec(['init', '-b', 'main'], { cwd: repo });
    await executor.exec(['config', 'user.name', 'Orbit Tester'], { cwd: repo });
    await executor.exec(['config', 'user.email', 'orbit@example.com'], { cwd: repo });

    fs.writeFileSync(path.join(repo, 'README.md'), '# Hello Orbit\n', 'utf8');
    await executor.exec(['add', '.'], { cwd: repo });
    await executor.exec(['commit', '-m', 'Initial commit'], { cwd: repo });

    await gitCreateBranch(executor, repo, 'feature/alpha', undefined, true);
    fs.writeFileSync(path.join(repo, 'feature.txt'), 'alpha content\n', 'utf8');
    await executor.exec(['add', '.'], { cwd: repo });
    await executor.exec(['commit', '-m', 'Add alpha feature'], { cwd: repo });

    await executor.exec(['checkout', 'main'], { cwd: repo });
    fs.writeFileSync(path.join(repo, 'main.txt'), 'main content\n', 'utf8');
    await executor.exec(['add', '.'], { cwd: repo });
    await executor.exec(['commit', '-m', 'Main progress'], { cwd: repo });

    // Merge --no-ff
    await gitMerge(executor, repo, 'feature/alpha', 'no-ff');
    await gitCreateTag(executor, repo, 'v0.1.0', 'HEAD');

    // Create dirty file + stash
    fs.writeFileSync(path.join(repo, 'README.md'), '# Updated\n', 'utf8');
    await gitStashSave(executor, repo, 'wip readme tweak', false);

    const [branches, tags, stashes] = await Promise.all([
      getBranches(executor, repo),
      getTags(executor, repo),
      getStashes(executor, repo),
    ]);

    expect(branches.map((b) => b.shortName).sort()).toEqual(['feature/alpha', 'main']);
    expect(tags[0]?.name).toBe('v0.1.0');
    expect(stashes).toHaveLength(1);
    expect(stashes[0].message).toContain('wip readme tweak');

    const logRes = await getCommitLog(executor, repo, { maxCount: 20 }, branches, stashes);
    expect(logRes.commits.length).toBeGreaterThanOrEqual(4);

    // Inspect merge commit details (should list feature.txt merged from feature/alpha)
    const headBranch = branches.find((b) => b.shortName === 'main')!;
    const mergeDetails = await getCommitDetails(executor, repo, headBranch.sha);
    expect(mergeDetails.parents).toHaveLength(2);
    expect(mergeDetails.files.map((f) => f.path)).toContain('feature.txt');

    // Inspect combined getRefs + preloadedCommit fast path (skips redundant git show -s)
    const combinedRefs = await getRefs(executor, repo);
    expect(combinedRefs.branches.map((b) => b.shortName).sort()).toEqual(['feature/alpha', 'main']);
    expect(combinedRefs.tags[0]?.name).toBe('v0.1.0');

    const preloadedMerge = logRes.commits.find((c) => c.sha === headBranch.sha)!;
    const fastDetails = await getCommitDetails(executor, repo, headBranch.sha, preloadedMerge);
    expect(fastDetails.sha).toBe(mergeDetails.sha);
    expect(fastDetails.subject).toBe(mergeDetails.subject);
    expect(fastDetails.files).toEqual(mergeDetails.files);

    // Pop stash and verify working tree details
    await gitStashAction(executor, repo, 0, 'pop');
    const wtStatus = await getWorkingTreeStatus(executor, repo);
    expect(wtStatus.summary.unstaged).toBe(1);

    const wtDetails = await getCommitDetails(executor, repo, WORKING_TREE_SHA);
    expect(wtDetails.files.map((f) => f.path)).toEqual(['README.md']);
  });

  it('includes tracking branch commits for a selected local branch only when hideRemotes is false', async () => {
    const localRepo = makeTempRepo();
    const executor = new GitExecutor();

    await executor.exec(['init', '-b', 'main'], { cwd: localRepo });
    await executor.exec(['config', 'user.name', 'Local User'], { cwd: localRepo });
    await executor.exec(['config', 'user.email', 'local@example.com'], { cwd: localRepo });
    await executor.exec(['config', 'remote.origin.url', 'https://example.com/repo.git'], {
      cwd: localRepo,
    });
    await executor.exec(['config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*'], {
      cwd: localRepo,
    });

    fs.writeFileSync(path.join(localRepo, 'base.txt'), 'base\n', 'utf8');
    await executor.exec(['add', '.'], { cwd: localRepo });
    await executor.exec(['commit', '-m', 'Base commit'], { cwd: localRepo });
    const baseSha = (await executor.exec(['rev-parse', 'HEAD'], { cwd: localRepo })).stdout.trim();

    // Create remote-only commit on refs/remotes/origin/main
    await executor.exec(['checkout', '--detach', baseSha], { cwd: localRepo });
    fs.writeFileSync(path.join(localRepo, 'remote.txt'), 'remote\n', 'utf8');
    await executor.exec(['add', '.'], { cwd: localRepo });
    await executor.exec(['commit', '-m', 'Remote main commit'], { cwd: localRepo });
    const remoteMainSha = (await executor.exec(['rev-parse', 'HEAD'], { cwd: localRepo })).stdout.trim();
    await executor.exec(['update-ref', 'refs/remotes/origin/main', remoteMainSha], {
      cwd: localRepo,
    });

    // Create unrelated remote branch refs/remotes/origin/other
    await executor.exec(['checkout', '--detach', baseSha], { cwd: localRepo });
    fs.writeFileSync(path.join(localRepo, 'other.txt'), 'other\n', 'utf8');
    await executor.exec(['add', '.'], { cwd: localRepo });
    await executor.exec(['commit', '-m', 'Other branch commit'], { cwd: localRepo });
    const otherSha = (await executor.exec(['rev-parse', 'HEAD'], { cwd: localRepo })).stdout.trim();
    await executor.exec(['update-ref', 'refs/remotes/origin/other', otherSha], {
      cwd: localRepo,
    });

    // Advance local main and configure upstream tracking to origin/main
    await executor.exec(['checkout', 'main'], { cwd: localRepo });
    fs.writeFileSync(path.join(localRepo, 'local.txt'), 'local\n', 'utf8');
    await executor.exec(['add', '.'], { cwd: localRepo });
    await executor.exec(['commit', '-m', 'Local main commit'], { cwd: localRepo });
    await executor.exec(['branch', '--set-upstream-to=origin/main', 'main'], { cwd: localRepo });

    // Create local-only branch with no upstream
    await executor.exec(['checkout', '-b', 'no-upstream'], { cwd: localRepo });
    fs.writeFileSync(path.join(localRepo, 'noupstream.txt'), 'no-upstream\n', 'utf8');
    await executor.exec(['add', '.'], { cwd: localRepo });
    await executor.exec(['commit', '-m', 'Local only commit'], { cwd: localRepo });

    const branches = await getBranches(executor, localRepo);

    const withRemotes = await getCommitLog(
      executor,
      localRepo,
      { branches: ['main'], hideRemotes: false, maxCount: 20 },
      branches,
      [],
    );
    const withRemotesSubjects = withRemotes.commits.map((c) => c.subject);
    expect(withRemotesSubjects).toContain('Local main commit');
    expect(withRemotesSubjects).toContain('Remote main commit');
    expect(withRemotesSubjects).toContain('Base commit');
    expect(withRemotesSubjects).not.toContain('Other branch commit');
    expect(withRemotesSubjects).not.toContain('Local only commit');

    const withoutRemotes = await getCommitLog(
      executor,
      localRepo,
      { branches: ['main'], hideRemotes: true, maxCount: 20 },
      branches,
      [],
    );
    const withoutRemotesSubjects = withoutRemotes.commits.map((c) => c.subject);
    expect(withoutRemotesSubjects).toContain('Local main commit');
    expect(withoutRemotesSubjects).toContain('Base commit');
    expect(withoutRemotesSubjects).not.toContain('Remote main commit');
    expect(withoutRemotesSubjects).not.toContain('Other branch commit');

    const noUpstreamLog = await getCommitLog(
      executor,
      localRepo,
      { branches: ['no-upstream'], hideRemotes: false, maxCount: 20 },
      branches,
      [],
    );
    const noUpstreamSubjects = noUpstreamLog.commits.map((c) => c.subject);
    expect(noUpstreamSubjects).toContain('Local only commit');
    expect(noUpstreamSubjects).toContain('Local main commit');
    expect(noUpstreamSubjects).not.toContain('Remote main commit');

    // Simulate pruned/gone remote tracking ref while branch.main.merge config still exists
    await executor.exec(['update-ref', '-d', 'refs/remotes/origin/main'], { cwd: localRepo });
    const branchesAfterPrune = await getBranches(executor, localRepo);
    const afterPruneLog = await getCommitLog(
      executor,
      localRepo,
      { branches: ['main'], hideRemotes: false, maxCount: 20 },
      branchesAfterPrune,
      [],
    );
    const afterPruneSubjects = afterPruneLog.commits.map((c) => c.subject);
    expect(afterPruneSubjects).toContain('Local main commit');
    expect(afterPruneSubjects).toContain('Base commit');
    expect(afterPruneSubjects).not.toContain('Remote main commit');
  });

  it('returns commits reachable from multiple selected branches while excluding unselected branches', async () => {
    const repo = makeTempRepo();
    const executor = new GitExecutor();

    await executor.exec(['init', '-b', 'branch-a'], { cwd: repo });
    await executor.exec(['config', 'user.name', 'Orbit Tester'], { cwd: repo });
    await executor.exec(['config', 'user.email', 'orbit@example.com'], { cwd: repo });

    fs.writeFileSync(path.join(repo, 'base.txt'), 'base\n', 'utf8');
    await executor.exec(['add', '.'], { cwd: repo });
    await executor.exec(['commit', '-m', 'Shared base commit'], { cwd: repo });
    const baseSha = (await executor.exec(['rev-parse', 'HEAD'], { cwd: repo })).stdout.trim();

    // branch-a commit
    fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n', 'utf8');
    await executor.exec(['add', '.'], { cwd: repo });
    await executor.exec(['commit', '-m', 'Commit on branch A'], { cwd: repo });

    // branch-b commit from base
    await executor.exec(['checkout', '-b', 'branch-b', baseSha], { cwd: repo });
    fs.writeFileSync(path.join(repo, 'b.txt'), 'b\n', 'utf8');
    await executor.exec(['add', '.'], { cwd: repo });
    await executor.exec(['commit', '-m', 'Commit on branch B'], { cwd: repo });

    // branch-c commit from base (unselected)
    await executor.exec(['checkout', '-b', 'branch-c', baseSha], { cwd: repo });
    fs.writeFileSync(path.join(repo, 'c.txt'), 'c\n', 'utf8');
    await executor.exec(['add', '.'], { cwd: repo });
    await executor.exec(['commit', '-m', 'Commit on branch C'], { cwd: repo });

    const branches = await getBranches(executor, repo);
    const multiLog = await getCommitLog(
      executor,
      repo,
      { branches: ['branch-a', 'branch-b'], maxCount: 20 },
      branches,
      [],
    );

    const subjects = multiLog.commits.map((c) => c.subject);
    expect(subjects).toContain('Commit on branch A');
    expect(subjects).toContain('Commit on branch B');
    expect(subjects).toContain('Shared base commit');
    expect(subjects).not.toContain('Commit on branch C');
  });

  it('omits --recursive from submodule update/sync args unless recursive option is explicitly enabled', () => {
    expect(buildSubmoduleActionArgs('init', 'libs/sub1')).toEqual([
      'submodule',
      'init',
      '--',
      'libs/sub1',
    ]);
    expect(buildSubmoduleActionArgs('update', 'libs/sub1')).toEqual([
      'submodule',
      'update',
      '--init',
      '--',
      'libs/sub1',
    ]);
    expect(buildSubmoduleActionArgs('sync')).toEqual(['submodule', 'sync']);
    expect(buildSubmoduleActionArgs('update', 'libs/sub1', { recursive: true })).toEqual([
      'submodule',
      'update',
      '--init',
      '--recursive',
      '--',
      'libs/sub1',
    ]);
    expect(buildSubmoduleActionArgs('sync', undefined, { recursive: true })).toEqual([
      'submodule',
      'sync',
      '--recursive',
    ]);
  });

  it('computes commit comparison diffs between two commits and against Working Tree', async () => {
    const repo = makeTempRepo();
    const executor = new GitExecutor();

    await executor.exec(['init', '-b', 'main'], { cwd: repo });
    await executor.exec(['config', 'user.name', 'Orbit Tester'], { cwd: repo });
    await executor.exec(['config', 'user.email', 'orbit@example.com'], { cwd: repo });

    fs.writeFileSync(path.join(repo, 'keep.txt'), 'v1\n', 'utf8');
    fs.writeFileSync(path.join(repo, 'rename-me.txt'), 'line1\nline2\nline3\n', 'utf8');
    fs.writeFileSync(path.join(repo, 'delete-me.txt'), 'bye\n', 'utf8');
    await executor.exec(['add', '.'], { cwd: repo });
    await executor.exec(['commit', '-m', 'Commit one'], { cwd: repo });
    const sha1 = (await executor.exec(['rev-parse', 'HEAD'], { cwd: repo })).stdout.trim();

    fs.writeFileSync(path.join(repo, 'keep.txt'), 'v2\n', 'utf8');
    fs.renameSync(path.join(repo, 'rename-me.txt'), path.join(repo, 'renamed.txt'));
    fs.unlinkSync(path.join(repo, 'delete-me.txt'));
    fs.writeFileSync(path.join(repo, 'added.txt'), 'new\n', 'utf8');
    await executor.exec(['add', '.'], { cwd: repo });
    await executor.exec(['commit', '-m', 'Commit two'], { cwd: repo });
    const sha2 = (await executor.exec(['rev-parse', 'HEAD'], { cwd: repo })).stdout.trim();

    const cmpCommits = await getCommitComparison(executor, repo, sha1, sha2);
    expect(cmpCommits.base.subject).toBe('Commit one');
    expect(cmpCommits.target.subject).toBe('Commit two');
    expect(cmpCommits.files).toEqual(
      expect.arrayContaining([
        { path: 'keep.txt', status: 'M' },
        { path: 'added.txt', status: 'A' },
        { path: 'delete-me.txt', status: 'D' },
        { path: 'renamed.txt', oldPath: 'rename-me.txt', status: 'R' },
      ]),
    );

    // Modify keep.txt in Working Tree and compare sha1 vs WORKING_TREE_SHA
    fs.writeFileSync(path.join(repo, 'keep.txt'), 'v3-wt\n', 'utf8');
    const cmpWt = await getCommitComparison(executor, repo, sha1, WORKING_TREE_SHA);
    expect(cmpWt.target.isWorkingTree).toBe(true);
    expect(cmpWt.files.find((f) => f.path === 'keep.txt')?.status).toBe('M');
    expect(cmpWt.files.find((f) => f.path === 'added.txt')?.status).toBe('A');
  });
});
