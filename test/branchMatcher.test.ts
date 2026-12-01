import { describe, expect, it } from 'vitest';
import { compileBranchMatcher } from '../src/shared/branchMatcher';

describe('compileBranchMatcher', () => {
  it('performs case-insensitive substring match in glob mode when no wildcards are used', () => {
    const m = compileBranchMatcher('auth', 'glob');
    expect(m.isActive).toBe(true);
    expect(m.matchBranch('feature/Auth-Flow')).toBe(true);
    expect(m.matchBranch('origin/fix-auth', 'origin')).toBe(true);
    expect(m.matchBranch('main')).toBe(false);
  });

  it('supports glob wildcards (*, ?, [abc], {a,b}) and remote-stripped matching', () => {
    const featGlob = compileBranchMatcher('feature/*', 'glob');
    expect(featGlob.matchBranch('feature/login')).toBe(true);
    expect(featGlob.matchBranch('feature/ui/sidebar')).toBe(true);
    // Matches remote tracking branch "origin/feature/login" via remote prefix awareness
    expect(featGlob.matchBranch('origin/feature/login', 'origin')).toBe(true);
    expect(featGlob.matchBranch('hotfix/login')).toBe(false);

    const braceGlob = compileBranchMatcher('{main,release-v?.0}', 'glob');
    expect(braceGlob.matchBranch('main')).toBe(true);
    expect(braceGlob.matchBranch('release-v2.0')).toBe(true);
    expect(braceGlob.matchBranch('release-v10.0')).toBe(false);

    const negatedGlob = compileBranchMatcher('!dependabot/*', 'glob');
    expect(negatedGlob.matchBranch('origin/dependabot/npm', 'origin')).toBe(false);
    expect(negatedGlob.matchBranch('main')).toBe(true);
  });

  it('supports full regular expressions and handles invalid regex gracefully', () => {
    const re = compileBranchMatcher('^(feat|fix)/issue-\\d+$', 'regex');
    expect(re.error).toBeUndefined();
    expect(re.matchBranch('feat/issue-42')).toBe(true);
    expect(re.matchBranch('fix/issue-7')).toBe(true);
    expect(re.matchBranch('origin/feat/issue-42', 'origin')).toBe(false);

    const broken = compileBranchMatcher('[unclosed', 'regex');
    expect(broken.error).toBeTruthy();
    expect(broken.matchBranch('main')).toBe(false);
  });
});
