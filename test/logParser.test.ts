import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { GitExecutor } from '../src/extension/git/gitExecutor';
import {
  getBranches,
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
} from '../src/extension/git/logParser';
import {
  gitCreateBranch,
  gitCreateTag,
  gitMerge,
  gitStashAction,
  gitStashSave,
} from '../src/extension/git/operations';
import { WORKING_TREE_SHA } from '../src/shared/types';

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
});
