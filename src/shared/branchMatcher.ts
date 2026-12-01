export type BranchFilterMode = 'glob' | 'regex';

export interface CompiledBranchMatcher {
  isActive: boolean;
  error?: string;
  matchBranch: (shortName: string, remoteName?: string) => boolean;
  matchText: (text: string) => boolean;
}

function escapeRegexChar(ch: string): string {
  return /[.+^$()|\\]/.test(ch) ? `\\${ch}` : ch;
}

function globSegmentToRegexSource(pattern: string, allowBraceExpansion = true): string {
  let out = '';
  let i = 0;

  while (i < pattern.length) {
    const ch = pattern[i];

    if (ch === '*') {
      while (pattern[i + 1] === '*') {
        i++;
      }
      out += '.*';
      i++;
      continue;
    }

    if (ch === '?') {
      out += '.';
      i++;
      continue;
    }

    if (ch === '[') {
      const closeIdx = pattern.indexOf(']', i + 1);
      if (closeIdx > i + 1) {
        let content = pattern.slice(i + 1, closeIdx);
        if (content.startsWith('!')) {
          content = '^' + content.slice(1);
        }
        out += `[${content}]`;
        i = closeIdx + 1;
        continue;
      }
      out += '\\[';
      i++;
      continue;
    }

    if (allowBraceExpansion && ch === '{') {
      const closeIdx = pattern.indexOf('}', i + 1);
      if (closeIdx > i + 1) {
        const inner = pattern.slice(i + 1, closeIdx);
        const parts = inner
          .split(',')
          .map((p) => globSegmentToRegexSource(p.trim(), false));
        out += `(?:${parts.join('|')})`;
        i = closeIdx + 1;
        continue;
      }
      out += '\\{';
      i++;
      continue;
    }

    out += escapeRegexChar(ch);
    i++;
  }

  return out;
}

export function compileBranchMatcher(
  rawQuery: string,
  mode: BranchFilterMode,
): CompiledBranchMatcher {
  const query = mode === 'glob' ? rawQuery.trim() : rawQuery;
  if (!query) {
    return {
      isActive: false,
      matchBranch: () => true,
      matchText: () => true,
    };
  }

  if (mode === 'regex') {
    try {
      const re = new RegExp(query, 'i');
      return {
        isActive: true,
        matchBranch: (shortName: string) => re.test(shortName),
        matchText: (text: string) => re.test(text),
      };
    } catch (err) {
      return {
        isActive: true,
        error: err instanceof Error ? err.message : 'Invalid regular expression',
        matchBranch: () => false,
        matchText: () => false,
      };
    }
  }

  // Glob mode (supports optional leading '!' negation, plain substring when no glob tokens, or full glob)
  const negated = query.startsWith('!') && query.length > 1;
  const body = negated ? query.slice(1).trim() : query;
  if (!body) {
    return {
      isActive: false,
      matchBranch: () => true,
      matchText: () => true,
    };
  }

  const hasGlobSyntax = /[*?[\]{}]/.test(body);
  let testSingle: (val: string) => boolean;

  if (!hasGlobSyntax) {
    const needle = body.toLowerCase();
    testSingle = (val: string) => val.toLowerCase().includes(needle);
  } else {
    try {
      const regexSource = `^${globSegmentToRegexSource(body)}$`;
      const re = new RegExp(regexSource, 'i');
      testSingle = (val: string) => re.test(val);
    } catch (err) {
      return {
        isActive: true,
        error: err instanceof Error ? err.message : 'Invalid glob pattern',
        matchBranch: () => false,
        matchText: () => false,
      };
    }
  }

  return {
    isActive: true,
    matchBranch: (shortName: string, remoteName?: string) => {
      const withoutRemote =
        remoteName && shortName.startsWith(`${remoteName}/`)
          ? shortName.slice(remoteName.length + 1)
          : undefined;
      const hit = testSingle(shortName) || (withoutRemote ? testSingle(withoutRemote) : false);
      return negated ? !hit : hit;
    },
    matchText: (text: string) => {
      const hit = testSingle(text);
      return negated ? !hit : hit;
    },
  };
}
