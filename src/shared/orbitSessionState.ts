import type { LogFilter } from './types';

export interface OrbitPersistedState {
  activeRepoPath?: string;
  filter?: LogFilter;
  selectedSha?: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Sanitizes a persisted or incoming LogFilter, stripping pagination fields
 * (`maxCount`, `skip`) and invalid/empty values.
 */
export function sanitizeLogFilter(raw: unknown): LogFilter {
  if (!isPlainObject(raw)) {
    return {};
  }

  const filter: LogFilter = {};

  if (Array.isArray(raw.branches)) {
    const branches = raw.branches
      .filter((b): b is string => typeof b === 'string' && b.trim().length > 0)
      .map((b) => b.trim());
    if (branches.length > 0) {
      filter.branches = branches;
    }
  }

  if (typeof raw.hideRemotes === 'boolean' && raw.hideRemotes) {
    filter.hideRemotes = true;
  }

  if (typeof raw.search === 'string' && raw.search.trim().length > 0) {
    filter.search = raw.search;
  }

  if (typeof raw.author === 'string' && raw.author.trim().length > 0) {
    filter.author = raw.author;
  }

  if (typeof raw.filePath === 'string' && raw.filePath.trim().length > 0) {
    filter.filePath = raw.filePath;
  }

  return filter;
}

/**
 * Safely parses unknown state returned from VS Code Webview persistence.
 */
export function parsePersistedOrbitState(raw: unknown): OrbitPersistedState {
  if (!isPlainObject(raw)) {
    return {};
  }

  const result: OrbitPersistedState = {};

  if (typeof raw.activeRepoPath === 'string' && raw.activeRepoPath.trim().length > 0) {
    result.activeRepoPath = raw.activeRepoPath.trim();
  }

  if (typeof raw.selectedSha === 'string' && raw.selectedSha.trim().length > 0) {
    result.selectedSha = raw.selectedSha.trim();
  }

  if (isPlainObject(raw.filter)) {
    result.filter = sanitizeLogFilter(raw.filter);
  }

  return result;
}

/**
 * Formats the VS Code editor tab title for a Git Orbit editor panel.
 */
export function formatEditorTabTitle(repoName: string | undefined): string {
  const trimmed = repoName?.trim();
  return trimmed ? `Git Orbit: ${trimmed}` : 'Git Orbit';
}
