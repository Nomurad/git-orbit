import { describe, expect, it } from 'vitest';
import {
  pruneMissingBranchRefs,
  selectBranchRange,
  toggleBranchSelection,
} from '../src/shared/branchSelection';

describe('branchSelection', () => {
  describe('toggleBranchSelection', () => {
    it('adds missing ref and removes existing ref while preserving order', () => {
      expect(toggleBranchSelection([], 'main')).toEqual(['main']);
      expect(toggleBranchSelection(['main', 'feat/a'], 'feat/b')).toEqual([
        'main',
        'feat/a',
        'feat/b',
      ]);
      expect(toggleBranchSelection(['main', 'feat/a', 'feat/b'], 'feat/a')).toEqual([
        'main',
        'feat/b',
      ]);
    });
  });

  describe('selectBranchRange', () => {
    const visible = ['main', 'feat/a', 'feat/b', 'feat/c', 'origin/main'];

    it('selects forward and reverse contiguous ranges', () => {
      expect(selectBranchRange([], visible, 'feat/a', 'feat/c')).toEqual([
        'feat/a',
        'feat/b',
        'feat/c',
      ]);
      expect(selectBranchRange([], visible, 'feat/c', 'feat/a')).toEqual([
        'feat/a',
        'feat/b',
        'feat/c',
      ]);
    });

    it('unions range into current selection when additive is true', () => {
      expect(selectBranchRange(['origin/main'], visible, 'main', 'feat/b', true)).toEqual([
        'origin/main',
        'main',
        'feat/a',
        'feat/b',
      ]);
    });

    it('falls back cleanly when anchor is missing or absent from visibleRefs', () => {
      expect(selectBranchRange(['main'], visible, undefined, 'feat/b', false)).toEqual(['feat/b']);
      expect(selectBranchRange(['main'], visible, 'deleted', 'feat/b', true)).toEqual([
        'main',
        'feat/b',
      ]);
    });
  });

  describe('pruneMissingBranchRefs', () => {
    it('keeps existing local/remote branches and tags while dropping deleted refs', () => {
      const branches = [
        { name: 'refs/heads/main', shortName: 'main' },
        { name: 'refs/remotes/origin/main', shortName: 'origin/main' },
      ];
      const tags = [{ name: 'v1.0.0' }];

      expect(
        pruneMissingBranchRefs(
          ['main', 'deleted-branch', 'origin/main', 'v1.0.0', 'refs/tags/v1.0.0', 'main'],
          branches,
          tags,
        ),
      ).toEqual(['main', 'origin/main', 'v1.0.0', 'refs/tags/v1.0.0']);
    });
  });
});
