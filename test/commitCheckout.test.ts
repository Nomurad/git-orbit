import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { GitExecutor } from '../src/extension/git/gitExecutor';
import { getBranches } from '../src/extension/git/logParser';
import {
  gitCheckoutDetached,
  gitSwitchBranch,
  gitSwitchTrackRemote,
} from '../src/extension/git/operations';
import {
  extractRemoteBranchLocalName,
  isCommitCheckoutDisabled,
  resolveCommitCheckoutPlan,
} from '../src/shared/commitCheckout';
import { t } from '../src/shared/i18n';
import type { BranchInfo } from '../src/shared/types';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeBranch(overrides: Partial<BranchInfo> & Pick<BranchInfo, 'shortName' | 'sha'>): BranchInfo {
  const isRemote = overrides.isRemote ?? false;
  return {
    name: isRemote ? `refs/remotes/${overrides.shortName}` : `refs/heads/${overrides.shortName}`,
    isRemote,
    remoteName: isRemote ? overrides.shortName.split('/')[0] : undefined,
    current: false,
    ahead: 0,
    behind: 0,
    ...overrides,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('commitCheckout', () => {
  describe('extractRemoteBranchLocalName', () => {
    it('extracts local branch names from remote refs and handles fallbacks/invalid refs', () => {
      expect(extractRemoteBranchLocalName({ shortName: 'origin/main', remoteName: 'origin' })).toBe(
        'main',
      );
      expect(
        extractRemoteBranchLocalName({ shortName: 'origin/feat/login', remoteName: 'origin' }),
      ).toBe('feat/login');
      expect(extractRemoteBranchLocalName({ shortName: 'upstream/release/v1' })).toBe('release/v1');
      expect(extractRemoteBranchLocalName({ shortName: 'origin/HEAD', remoteName: 'origin' })).toBe(
        null,
      );
      expect(extractRemoteBranchLocalName({ shortName: 'noslash' })).toBe(null);
    });
  });

  describe('resolveCommitCheckoutPlan & isCommitCheckoutDisabled', () => {
    const shaA = 'aaaaaaa111111111111111111111111111111111';
    const shaB = 'bbbbbbb222222222222222222222222222222222';
    const shaC = 'ccccccc333333333333333333333333333333333';

    it('switches to a single non-current local branch', () => {
      const branches = [
        makeBranch({ shortName: 'main', sha: shaA, current: true }),
        makeBranch({ shortName: 'feature', sha: shaB }),
      ];
      const plan = resolveCommitCheckoutPlan(shaB, branches, shaA);
      expect(plan).toEqual({
        kind: 'switch-local',
        branch: branches[1],
        alreadyCurrent: false,
      });
      expect(isCommitCheckoutDisabled(plan)).toBe(false);
    });

    it('disables checkout for a single current local branch', () => {
      const branches = [makeBranch({ shortName: 'main', sha: shaA, current: true })];
      const plan = resolveCommitCheckoutPlan(shaA, branches, shaA);
      expect(plan).toEqual({
        kind: 'switch-local',
        branch: branches[0],
        alreadyCurrent: true,
      });
      expect(isCommitCheckoutDisabled(plan)).toBe(true);
    });

    it('prioritizes local branch over matching remote branch', () => {
      const main = makeBranch({ shortName: 'main', sha: shaB });
      const originMain = makeBranch({ shortName: 'origin/main', sha: shaB, isRemote: true });
      const plan = resolveCommitCheckoutPlan(shaB, [main, originMain], shaA);
      expect(plan).toEqual({ kind: 'switch-local', branch: main, alreadyCurrent: false });
      expect(isCommitCheckoutDisabled(plan)).toBe(false);
    });

    it('prioritizes local branch over unrelated untracked remote branch', () => {
      const main = makeBranch({ shortName: 'main', sha: shaB });
      const originOther = makeBranch({ shortName: 'origin/other', sha: shaB, isRemote: true });
      const plan = resolveCommitCheckoutPlan(shaB, [main, originOther], shaA);
      expect(plan).toEqual({ kind: 'switch-local', branch: main, alreadyCurrent: false });
      expect(isCommitCheckoutDisabled(plan)).toBe(false);
    });

    it('allows switching from detached HEAD to a single local branch at the same commit', () => {
      const main = makeBranch({ shortName: 'main', sha: shaA, current: false });
      const plan = resolveCommitCheckoutPlan(shaA, [main], shaA);
      expect(plan).toEqual({ kind: 'switch-local', branch: main, alreadyCurrent: false });
      expect(isCommitCheckoutDisabled(plan)).toBe(false);
    });

    it('selects among multiple local branches with non-current branches sorted first and current last', () => {
      const alpha = makeBranch({ shortName: 'alpha', sha: shaA, current: true });
      const zebra = makeBranch({ shortName: 'zebra', sha: shaA });
      const beta = makeBranch({ shortName: 'beta', sha: shaA });
      const plan = resolveCommitCheckoutPlan(shaA, [alpha, zebra, beta], shaA);
      expect(plan).toEqual({
        kind: 'select-branch',
        sha: shaA,
        candidates: [
          { kind: 'local', branch: beta },
          { kind: 'local', branch: zebra },
          { kind: 'local', branch: alpha },
        ],
        alreadyDetachedAtCommit: false,
      });
      expect(isCommitCheckoutDisabled(plan)).toBe(false);
    });

    it('marks alreadyDetachedAtCommit true when selecting among multiple local branches from detached HEAD', () => {
      const b1 = makeBranch({ shortName: 'b1', sha: shaA });
      const b2 = makeBranch({ shortName: 'b2', sha: shaA });
      const plan = resolveCommitCheckoutPlan(shaA, [b2, b1], shaA);
      expect(plan).toEqual({
        kind: 'select-branch',
        sha: shaA,
        candidates: [
          { kind: 'local', branch: b1 },
          { kind: 'local', branch: b2 },
        ],
        alreadyDetachedAtCommit: true,
      });
      expect(isCommitCheckoutDisabled(plan)).toBe(false);
    });

    it('tracks a single untracked remote branch when no local branch exists at commit', () => {
      const main = makeBranch({ shortName: 'main', sha: shaA, current: true });
      const remote = makeBranch({ shortName: 'origin/feat/x', sha: shaB, isRemote: true });
      const plan = resolveCommitCheckoutPlan(shaB, [main, remote], shaA);
      expect(plan).toEqual({
        kind: 'track-remote',
        branch: remote,
        localName: 'feat/x',
      });
      expect(isCommitCheckoutDisabled(plan)).toBe(false);
    });

    it('falls back to detached HEAD if remote branch counterpart already exists locally elsewhere', () => {
      const main = makeBranch({ shortName: 'main', sha: shaA, current: true });
      const localFeat = makeBranch({ shortName: 'feat/x', sha: shaC });
      const remoteFeat = makeBranch({ shortName: 'origin/feat/x', sha: shaB, isRemote: true });
      const plan = resolveCommitCheckoutPlan(shaB, [main, localFeat, remoteFeat], shaA);
      expect(plan).toEqual({
        kind: 'detached',
        sha: shaB,
        alreadyDetachedAtCommit: false,
      });
      expect(isCommitCheckoutDisabled(plan)).toBe(false);
    });

    it('tracks the untracked remote when mixed with a remote whose local branch exists elsewhere', () => {
      const localDiverged = makeBranch({ shortName: 'diverged', sha: shaC });
      const remoteDiverged = makeBranch({
        shortName: 'origin/diverged',
        sha: shaB,
        isRemote: true,
      });
      const remoteNew = makeBranch({ shortName: 'origin/new-feat', sha: shaB, isRemote: true });
      const plan = resolveCommitCheckoutPlan(
        shaB,
        [localDiverged, remoteDiverged, remoteNew],
        shaA,
      );
      expect(plan).toEqual({
        kind: 'track-remote',
        branch: remoteNew,
        localName: 'new-feat',
      });
      expect(isCommitCheckoutDisabled(plan)).toBe(false);
    });

    it('selects among multiple untracked remote branches sorted alphabetically', () => {
      const remoteB = makeBranch({ shortName: 'origin/feat-b', sha: shaB, isRemote: true });
      const remoteA = makeBranch({ shortName: 'origin/feat-a', sha: shaB, isRemote: true });
      const plan = resolveCommitCheckoutPlan(shaB, [remoteB, remoteA], shaA);
      expect(plan).toEqual({
        kind: 'select-branch',
        sha: shaB,
        candidates: [
          { kind: 'remote', branch: remoteA, localName: 'feat-a' },
          { kind: 'remote', branch: remoteB, localName: 'feat-b' },
        ],
        alreadyDetachedAtCommit: false,
      });
      expect(isCommitCheckoutDisabled(plan)).toBe(false);
    });

    it('checks out plain historical commit in detached HEAD mode', () => {
      const main = makeBranch({ shortName: 'main', sha: shaA, current: true });
      const plan = resolveCommitCheckoutPlan(shaC, [main], shaA);
      expect(plan).toEqual({
        kind: 'detached',
        sha: shaC,
        alreadyDetachedAtCommit: false,
      });
      expect(isCommitCheckoutDisabled(plan)).toBe(false);
    });

    it('disables checkout when already detached at the exact commit', () => {
      const main = makeBranch({ shortName: 'main', sha: shaA, current: false });
      const plan = resolveCommitCheckoutPlan(shaC, [main], shaC);
      expect(plan).toEqual({
        kind: 'detached',
        sha: shaC,
        alreadyDetachedAtCommit: true,
      });
      expect(isCommitCheckoutDisabled(plan)).toBe(true);
    });
  });

  describe('i18n keys', () => {
    it('defines all checkout and QuickPick keys in en and ja', () => {
      for (const locale of ['en', 'ja'] as const) {
        const dict = t(locale);
        expect(dict.ctxCheckout).toBeTruthy();
        expect(dict.ctxCheckoutBranch('main')).toContain('main');
        expect(dict.ctxCheckoutSelectBranch).toBeTruthy();
        expect(dict.ctxCheckoutDetached('abc1234')).toContain('abc1234');
        expect(dict.quickPickCheckoutPlaceholder('abc1234')).toContain('abc1234');
        expect(dict.quickPickCurrentBranch).toBeTruthy();
        expect(dict.quickPickLocalBranch).toBeTruthy();
        expect(dict.quickPickTrackRemoteDesc('feat')).toContain('feat');
        expect(dict.quickPickDetachedLabel('abc1234')).toContain('abc1234');
        expect(dict.quickPickDetachedDesc).toBeTruthy();
        expect(dict.quickPickAlreadyDetachedDesc).toBeTruthy();
      }
      expect(t('ja').ctxCheckout).toBe('チェックアウト');
    });
  });

  describe('real Git integration', () => {
    it('executes detached checkout, branch switch, remote tracking switch, and diverged fallback', async () => {
      const bareRemote = makeTempDir('git-orbit-bare-');
      const repo = makeTempDir('git-orbit-checkout-');
      const executor = new GitExecutor();

      await executor.exec(['init', '--bare'], { cwd: bareRemote });
      await executor.exec(['init', '-b', 'main'], { cwd: repo });
      await executor.exec(['config', 'user.name', 'Orbit Tester'], { cwd: repo });
      await executor.exec(['config', 'user.email', 'orbit@example.com'], { cwd: repo });
      await executor.exec(['remote', 'add', 'origin', bareRemote], { cwd: repo });

      // c1 on main
      fs.writeFileSync(path.join(repo, 'file.txt'), 'c1\n', 'utf8');
      await executor.exec(['add', '.'], { cwd: repo });
      await executor.exec(['commit', '-m', 'c1'], { cwd: repo });
      const c1 = (await executor.exec(['rev-parse', 'HEAD'], { cwd: repo })).stdout.trim();

      // c2 on main, also co-tip and remote-only origin/feature/sub
      fs.writeFileSync(path.join(repo, 'file.txt'), 'c2\n', 'utf8');
      await executor.exec(['add', '.'], { cwd: repo });
      await executor.exec(['commit', '-m', 'c2'], { cwd: repo });
      const c2 = (await executor.exec(['rev-parse', 'HEAD'], { cwd: repo })).stdout.trim();

      await executor.exec(['branch', 'co-tip', c2], { cwd: repo });
      await executor.exec(['push', '-u', 'origin', 'main'], { cwd: repo });
      await executor.exec(['push', 'origin', `${c2}:refs/heads/feature/sub`], { cwd: repo });

      // c3 pushed to origin/diverged, while local diverged stays at c1
      await executor.exec(['branch', 'diverged', c1], { cwd: repo });
      await executor.exec(['switch', '-c', 'temp-diverged', c2], { cwd: repo });
      fs.writeFileSync(path.join(repo, 'file.txt'), 'c3\n', 'utf8');
      await executor.exec(['add', '.'], { cwd: repo });
      await executor.exec(['commit', '-m', 'c3'], { cwd: repo });
      const c3 = (await executor.exec(['rev-parse', 'HEAD'], { cwd: repo })).stdout.trim();
      await executor.exec(['push', 'origin', `${c3}:refs/heads/diverged`], { cwd: repo });
      await executor.exec(['switch', 'main'], { cwd: repo });
      await executor.exec(['branch', '-D', 'temp-diverged'], { cwd: repo });
      await executor.exec(['fetch', 'origin'], { cwd: repo });

      // Detached checkout on c1
      await gitCheckoutDetached(executor, repo, c1);
      const symRefAfterDetach = await executor.exec(['symbolic-ref', '-q', 'HEAD'], {
        cwd: repo,
        allowNonZeroExit: true,
      });
      expect(symRefAfterDetach.exitCode).not.toBe(0);
      expect((await executor.exec(['rev-parse', 'HEAD'], { cwd: repo })).stdout.trim()).toBe(c1);

      // Switch from detached HEAD to co-tip, then to refs/heads/main
      await gitSwitchBranch(executor, repo, 'co-tip');
      expect(
        (await executor.exec(['symbolic-ref', '--short', 'HEAD'], { cwd: repo })).stdout.trim(),
      ).toBe('co-tip');

      await gitSwitchBranch(executor, repo, 'refs/heads/main');
      expect(
        (await executor.exec(['symbolic-ref', '--short', 'HEAD'], { cwd: repo })).stdout.trim(),
      ).toBe('main');

      // Track remote origin/feature/sub
      await gitSwitchTrackRemote(executor, repo, 'refs/remotes/origin/feature/sub', 'feature/sub');
      expect(
        (await executor.exec(['symbolic-ref', '--short', 'HEAD'], { cwd: repo })).stdout.trim(),
      ).toBe('feature/sub');
      expect((await executor.exec(['rev-parse', 'HEAD'], { cwd: repo })).stdout.trim()).toBe(c2);
      expect(
        (
          await executor.exec(
            ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'],
            { cwd: repo },
          )
        ).stdout.trim(),
      ).toBe('origin/feature/sub');

      // End-to-end check on c3 where origin/diverged points at c3 and local diverged points at c1
      const branches = await getBranches(executor, repo);
      const headSha = (await executor.exec(['rev-parse', 'HEAD'], { cwd: repo })).stdout.trim();
      const c3Plan = resolveCommitCheckoutPlan(c3, branches, headSha);
      expect(c3Plan).toEqual({
        kind: 'detached',
        sha: c3,
        alreadyDetachedAtCommit: false,
      });

      await gitCheckoutDetached(executor, repo, c3);
      const symRefC3 = await executor.exec(['symbolic-ref', '-q', 'HEAD'], {
        cwd: repo,
        allowNonZeroExit: true,
      });
      expect(symRefC3.exitCode).not.toBe(0);
      expect((await executor.exec(['rev-parse', 'HEAD'], { cwd: repo })).stdout.trim()).toBe(c3);
    });
  });
});
