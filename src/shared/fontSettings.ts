export const DEFAULT_FONT_SIZE = 13;
export const MIN_FONT_SIZE = 8;
export const MAX_FONT_SIZE = 32;
export const DEFAULT_UI_FONT_FAMILY = 'var(--vscode-font-family, system-ui, -apple-system, sans-serif)';

export interface FontSettings {
  fontFamily: string;
  fontSize: number;
}

const GENERIC_FONT_FAMILIES = new Set([
  'serif',
  'sans-serif',
  'monospace',
  'cursive',
  'fantasy',
  'system-ui',
  'ui-serif',
  'ui-sans-serif',
  'ui-monospace',
  'ui-rounded',
  'emoji',
  'math',
  'fangsong',
]);

const SIMPLE_IDENTIFIER_RE = /^[a-zA-Z_-][a-zA-Z0-9_-]*$/;

/**
 * Normalizes a font-family configuration value by removing unsafe characters
 * and trimming surrounding whitespace.
 */
export function normalizeFontFamily(raw: unknown): string {
  if (typeof raw !== 'string') {
    return '';
  }
  return raw.replace(/[\r\n\t;{}<>]/g, '').trim();
}

/**
 * Normalizes a font-size configuration value to an integer clamped within
 * [MIN_FONT_SIZE, MAX_FONT_SIZE].
 */
export function normalizeFontSize(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return DEFAULT_FONT_SIZE;
  }
  const rounded = Math.round(raw);
  return Math.max(MIN_FONT_SIZE, Math.min(MAX_FONT_SIZE, rounded));
}

/**
 * Normalizes a partial FontSettings object into valid FontSettings.
 */
export function normalizeFontSettings(raw?: {
  fontFamily?: unknown;
  fontSize?: unknown;
}): FontSettings {
  return {
    fontFamily: normalizeFontFamily(raw?.fontFamily),
    fontSize: normalizeFontSize(raw?.fontSize),
  };
}

/**
 * Formats a user-provided font-family string into a valid CSS font-family value
 * with the default VS Code UI font stack appended as fallback.
 */
export function buildCssFontFamily(fontFamily: string): string {
  const normalized = normalizeFontFamily(fontFamily);
  if (!normalized) {
    return DEFAULT_UI_FONT_FAMILY;
  }

  const tokens = normalized
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);

  const formatted: string[] = [];
  for (const token of tokens) {
    const isSingleQuoted = token.length >= 2 && token.startsWith("'") && token.endsWith("'");
    const isDoubleQuoted = token.length >= 2 && token.startsWith('"') && token.endsWith('"');
    if (isSingleQuoted || isDoubleQuoted) {
      if (token.slice(1, -1).trim().length > 0) {
        formatted.push(token);
      }
      continue;
    }

    if (GENERIC_FONT_FAMILIES.has(token.toLowerCase())) {
      formatted.push(token);
      continue;
    }

    if (SIMPLE_IDENTIFIER_RE.test(token)) {
      formatted.push(token);
      continue;
    }

    const escaped = token.replace(/"/g, '\\"');
    formatted.push(`"${escaped}"`);
  }

  if (formatted.length === 0) {
    return DEFAULT_UI_FONT_FAMILY;
  }

  return `${formatted.join(', ')}, ${DEFAULT_UI_FONT_FAMILY}`;
}

/**
 * Computes an even commit-graph row height in pixels scaled to fontSize.
 * Evaluates to 28px at the default 13px font size.
 */
export function computeRowHeight(fontSize: number): number {
  const size = normalizeFontSize(fontSize);
  return Math.max(22, Math.round((size * 2.15) / 2) * 2);
}
