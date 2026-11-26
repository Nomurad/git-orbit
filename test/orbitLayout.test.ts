import { describe, expect, it } from 'vitest';
import { WORKING_TREE_SHA, type GitCommit } from '../src/shared/types';
import { computeOrbitLayout, segmentToSvgPath } from '../src/webview/graph/orbitLayout';

function makeCommit(sha: string, parents: string[], isWorkingTree = false): GitCommit {
  return {
    sha,
    shortSha: sha.slice(0, 7),
    parents,
    authorName: 'Dev',
    authorEmail: 'dev@example.com',
    authorDate: '2026-11-27T00:00:00Z',
    committerDate: '2026-11-27T00:00:00Z',
    subject: `Commit ${sha}`,
    body: '',
    refs: [],
    isWorkingTree,
  };
}

describe('orbitLayout', () => {
  it('computes clean single-lane layout for linear commits with Working Tree and HEAD', () => {
    const commits: GitCommit[] = [
      makeCommit(WORKING_TREE_SHA, ['c2'], true),
      makeCommit('c2', ['c1']),
      makeCommit('c1', []),
    ];

    const { rows, maxLanes } = computeOrbitLayout(commits, 'c2');
    expect(maxLanes).toBe(1);
    expect(rows).toHaveLength(3);
    expect(rows[0].isWorkingTree).toBe(true);
    expect(rows[0].segments[0]?.dashed).toBe(true);
    expect(rows[1].isHead).toBe(true);
    expect(rows[1].nodeLane).toBe(0);
    expect(rows[2].nodeLane).toBe(0);
  });

  it('allocates a second lane for merge commits and converges back into ancestor lane', () => {
    // m1 merges b1 into c2; both c2 and b1 descend from root c1
    const commits: GitCommit[] = [
      makeCommit('m1', ['c2', 'b1']),
      makeCommit('b1', ['c1']),
      makeCommit('c2', ['c1']),
      makeCommit('c1', []),
    ];

    const { rows, maxLanes } = computeOrbitLayout(commits, 'm1');
    expect(maxLanes).toBe(2);
    expect(rows[0].isMerge).toBe(true);
    expect(rows[0].nodeLane).toBe(0);
    // b1 sits on lane 1 while c2 passes through on lane 0
    expect(rows[1].nodeLane).toBe(1);
    // c1 receives converging lanes onto a single node
    expect(rows[3].sha).toBe('c1');

    // Verify Bezier SVG path generation
    for (const row of rows) {
      for (const seg of row.segments) {
        const d = segmentToSvgPath(seg);
        expect(d.startsWith('M ')).toBe(true);
      }
    }
  });
});
