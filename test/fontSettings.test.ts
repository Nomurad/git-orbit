import { describe, expect, it } from 'vitest';
import {
  buildCssFontFamily,
  computeRowHeight,
  DEFAULT_FONT_SIZE,
  DEFAULT_UI_FONT_FAMILY,
  MAX_FONT_SIZE,
  MIN_FONT_SIZE,
  normalizeFontFamily,
  normalizeFontSettings,
  normalizeFontSize,
} from '../src/shared/fontSettings';

describe('fontSettings', () => {
  describe('normalizeFontSize', () => {
    it('returns default font size for non-numeric or non-finite values', () => {
      expect(normalizeFontSize(undefined)).toBe(DEFAULT_FONT_SIZE);
      expect(normalizeFontSize(null)).toBe(DEFAULT_FONT_SIZE);
      expect(normalizeFontSize('16')).toBe(DEFAULT_FONT_SIZE);
      expect(normalizeFontSize(Number.NaN)).toBe(DEFAULT_FONT_SIZE);
      expect(normalizeFontSize(Number.POSITIVE_INFINITY)).toBe(DEFAULT_FONT_SIZE);
    });

    it('clamps out-of-range values and rounds fractional numbers', () => {
      expect(normalizeFontSize(4)).toBe(MIN_FONT_SIZE);
      expect(normalizeFontSize(8)).toBe(MIN_FONT_SIZE);
      expect(normalizeFontSize(15.6)).toBe(16);
      expect(normalizeFontSize(32)).toBe(MAX_FONT_SIZE);
      expect(normalizeFontSize(99)).toBe(MAX_FONT_SIZE);
    });
  });

  describe('normalizeFontFamily', () => {
    it('returns empty string for non-strings and strips unsafe characters', () => {
      expect(normalizeFontFamily(undefined)).toBe('');
      expect(normalizeFontFamily(123)).toBe('');
      expect(normalizeFontFamily('  Inter  ')).toBe('Inter');
      expect(normalizeFontFamily('Inter; color: red\n<script>{}')).toBe('Inter color: redscript');
    });
  });

  describe('normalizeFontSettings', () => {
    it('normalizes both fontFamily and fontSize together', () => {
      expect(normalizeFontSettings()).toEqual({
        fontFamily: '',
        fontSize: DEFAULT_FONT_SIZE,
      });
      expect(normalizeFontSettings({ fontFamily: '  BIZ UDPGothic  ', fontSize: 18 })).toEqual({
        fontFamily: 'BIZ UDPGothic',
        fontSize: 18,
      });
    });
  });

  describe('buildCssFontFamily', () => {
    it('returns default VS Code UI font stack when empty', () => {
      expect(buildCssFontFamily('')).toBe(DEFAULT_UI_FONT_FAMILY);
      expect(buildCssFontFamily('   ,  ')).toBe(DEFAULT_UI_FONT_FAMILY);
      expect(buildCssFontFamily('""')).toBe(DEFAULT_UI_FONT_FAMILY);
    });

    it('formats simple identifiers, multi-word names, digit-prefixed names, generics, and quotes', () => {
      expect(buildCssFontFamily('Inter')).toBe(`Inter, ${DEFAULT_UI_FONT_FAMILY}`);
      expect(buildCssFontFamily('BIZ UDPGothic')).toBe(
        `"BIZ UDPGothic", ${DEFAULT_UI_FONT_FAMILY}`,
      );
      expect(buildCssFontFamily('0xProto')).toBe(`"0xProto", ${DEFAULT_UI_FONT_FAMILY}`);
      expect(buildCssFontFamily(`'M PLUS 1p', Segoe UI, sans-serif`)).toBe(
        `'M PLUS 1p', "Segoe UI", sans-serif, ${DEFAULT_UI_FONT_FAMILY}`,
      );
    });
  });

  describe('computeRowHeight', () => {
    it('matches 28px at default font size and scales monotonically as even numbers >= 22', () => {
      expect(computeRowHeight(13)).toBe(28);
      let prev = 0;
      for (let size = MIN_FONT_SIZE; size <= MAX_FONT_SIZE; size++) {
        const h = computeRowHeight(size);
        expect(h).toBeGreaterThanOrEqual(22);
        expect(h % 2).toBe(0);
        expect(h).toBeGreaterThanOrEqual(prev);
        prev = h;
      }
    });
  });
});
