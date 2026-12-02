import { describe, expect, it } from 'vitest';
import {
  formatEditorTabTitle,
  parsePersistedOrbitState,
  sanitizeLogFilter,
} from '../src/shared/orbitSessionState';

describe('orbitSessionState', () => {
  describe('sanitizeLogFilter', () => {
    it('keeps valid filter fields and strips pagination and invalid entries', () => {
      const sanitized = sanitizeLogFilter({
        branches: ['main', '  ', 123, 'feat/orbit'],
        hideRemotes: true,
        search: 'fix bug',
        author: 'alice',
        filePath: 'src/index.ts',
        maxCount: 300,
        skip: 150,
      });

      expect(sanitized).toEqual({
        branches: ['main', 'feat/orbit'],
        hideRemotes: true,
        search: 'fix bug',
        author: 'alice',
        filePath: 'src/index.ts',
      });
    });

    it('drops empty strings, false hideRemotes, and non-object inputs', () => {
      expect(sanitizeLogFilter(null)).toEqual({});
      expect(sanitizeLogFilter(['main'])).toEqual({});
      expect(
        sanitizeLogFilter({
          branches: ['  '],
          hideRemotes: false,
          search: '   ',
          author: '',
          filePath: 42,
        }),
      ).toEqual({});
    });
  });

  describe('parsePersistedOrbitState', () => {
    it('returns empty object for null, undefined, or primitive inputs', () => {
      expect(parsePersistedOrbitState(null)).toEqual({});
      expect(parsePersistedOrbitState(undefined)).toEqual({});
      expect(parsePersistedOrbitState('invalid')).toEqual({});
      expect(parsePersistedOrbitState([])).toEqual({});
    });

    it('parses partial and full persisted state safely', () => {
      expect(
        parsePersistedOrbitState({
          activeRepoPath: '  e:\\repos\\git-orbit  ',
          selectedSha: 'abc1234',
          filter: {
            branches: ['main'],
            search: 'init',
            maxCount: 150,
            skip: 50,
          },
        }),
      ).toEqual({
        activeRepoPath: 'e:\\repos\\git-orbit',
        selectedSha: 'abc1234',
        filter: {
          branches: ['main'],
          search: 'init',
        },
      });

      expect(
        parsePersistedOrbitState({
          activeRepoPath: '   ',
          selectedSha: 123,
          filter: 'invalid',
        }),
      ).toEqual({});
    });
  });

  describe('formatEditorTabTitle', () => {
    it('includes repo name when present and falls back when empty', () => {
      expect(formatEditorTabTitle('git-orbit')).toBe('Git Orbit: git-orbit');
      expect(formatEditorTabTitle('  my-repo  ')).toBe('Git Orbit: my-repo');
      expect(formatEditorTabTitle('')).toBe('Git Orbit');
      expect(formatEditorTabTitle('   ')).toBe('Git Orbit');
      expect(formatEditorTabTitle(undefined)).toBe('Git Orbit');
    });
  });
});
