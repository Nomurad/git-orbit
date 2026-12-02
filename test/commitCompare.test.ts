import { describe, expect, it } from 'vitest';
import {
  orderCommitsForCompare,
  resolveCtrlClickCompareAction,
} from '../src/shared/commitCompare';

describe('commitCompare', () => {
  const commits = [{ sha: 'c3-newest' }, { sha: 'c2-middle' }, { sha: 'c1-oldest' }];

  describe('orderCommitsForCompare', () => {
    it('places the older commit as baseSha and newer commit as targetSha regardless of argument order', () => {
      expect(orderCommitsForCompare(commits, 'c3-newest', 'c1-oldest')).toEqual({
        baseSha: 'c1-oldest',
        targetSha: 'c3-newest',
      });
      expect(orderCommitsForCompare(commits, 'c1-oldest', 'c3-newest')).toEqual({
        baseSha: 'c1-oldest',
        targetSha: 'c3-newest',
      });
    });

    it('falls back to preserving input order when either commit is missing from list', () => {
      expect(orderCommitsForCompare(commits, 'c3-newest', 'unloaded-sha')).toEqual({
        baseSha: 'c3-newest',
        targetSha: 'unloaded-sha',
      });
    });
  });

  describe('resolveCtrlClickCompareAction', () => {
    it('starts comparison between selectedSha and Ctrl+clicked commit', () => {
      expect(
        resolveCtrlClickCompareAction({
          clickedSha: 'c1-oldest',
          selectedSha: 'c3-newest',
          commits,
        }),
      ).toEqual({
        kind: 'compare',
        pair: { baseSha: 'c1-oldest', targetSha: 'c3-newest' },
      });
    });

    it('prefers compareAnchorSha when set', () => {
      expect(
        resolveCtrlClickCompareAction({
          clickedSha: 'c2-middle',
          selectedSha: 'c3-newest',
          compareAnchorSha: 'c1-oldest',
          commits,
        }),
      ).toEqual({
        kind: 'compare',
        pair: { baseSha: 'c1-oldest', targetSha: 'c2-middle' },
      });
    });

    it('exits compare mode cleanly when Ctrl+clicking base or target, and switches when clicking a 3rd commit', () => {
      const activePair = { baseSha: 'c1-oldest', targetSha: 'c3-newest' };

      expect(
        resolveCtrlClickCompareAction({
          clickedSha: 'c1-oldest',
          comparePair: activePair,
          commits,
        }),
      ).toEqual({ kind: 'single', sha: 'c3-newest' });

      expect(
        resolveCtrlClickCompareAction({
          clickedSha: 'c3-newest',
          comparePair: activePair,
          commits,
        }),
      ).toEqual({ kind: 'single', sha: 'c1-oldest' });

      expect(
        resolveCtrlClickCompareAction({
          clickedSha: 'c2-middle',
          comparePair: activePair,
          commits,
        }),
      ).toEqual({
        kind: 'compare',
        pair: { baseSha: 'c1-oldest', targetSha: 'c2-middle' },
      });
    });
  });
});
