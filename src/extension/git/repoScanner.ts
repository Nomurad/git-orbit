import * as fs from 'node:fs';
import * as path from 'node:path';
import type { RepoInfo } from '../../shared/types';
import { normalizeRepoPath } from './lastRepoStore';

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'out',
  'build',
  'target',
  'vendor',
  '.next',
  '.nuxt',
  '.venv',
  'venv',
  '__pycache__',
  'coverage',
  '$RECYCLE.BIN',
  'System Volume Information',
]);

export function resolveGitDirSync(repoRoot: string): string | undefined {
  const dotGit = path.join(repoRoot, '.git');
  try {
    const stat = fs.statSync(dotGit);
    if (stat.isDirectory()) {
      return dotGit;
    }
    if (stat.isFile()) {
      const content = fs.readFileSync(dotGit, 'utf8').trim();
      const match = content.match(/^gitdir:\s*(.+)$/i);
      if (match) {
        const rawTarget = match[1].trim();
        return path.isAbsolute(rawTarget) ? rawTarget : path.resolve(repoRoot, rawTarget);
      }
    }
  } catch {
    // not a git root
  }
  return undefined;
}

export function readFastHeadSummary(repoRoot: string): {
  currentBranch: string | null;
  headSha: string | null;
} {
  const gitDir = resolveGitDirSync(repoRoot);
  if (!gitDir) {
    return { currentBranch: null, headSha: null };
  }

  try {
    const headRaw = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
    if (headRaw.startsWith('ref:')) {
      const refPath = headRaw.slice(4).trim();
      const currentBranch = refPath.startsWith('refs/heads/')
        ? refPath.slice('refs/heads/'.length)
        : refPath;

      const looseRefFile = path.join(gitDir, ...refPath.split('/'));
      if (fs.existsSync(looseRefFile)) {
        const sha = fs.readFileSync(looseRefFile, 'utf8').trim();
        return { currentBranch, headSha: sha || null };
      }

      const packedRefsFile = path.join(gitDir, 'packed-refs');
      if (fs.existsSync(packedRefsFile)) {
        const packed = fs.readFileSync(packedRefsFile, 'utf8');
        for (const line of packed.split(/\r?\n/)) {
          if (!line || line.startsWith('#') || line.startsWith('^')) {
            continue;
          }
          const [sha, name] = line.trim().split(/\s+/);
          if (name === refPath && sha) {
            return { currentBranch, headSha: sha };
          }
        }
      }

      return { currentBranch, headSha: null };
    }

    if (/^[0-9a-fA-F]{40}$/.test(headRaw)) {
      return { currentBranch: null, headSha: headRaw };
    }
  } catch {
    // ignore unreadable HEAD
  }

  return { currentBranch: null, headSha: null };
}

function parseGitmodulesPaths(repoRoot: string): string[] {
  const gitmodulesFile = path.join(repoRoot, '.gitmodules');
  if (!fs.existsSync(gitmodulesFile)) {
    return [];
  }
  try {
    const content = fs.readFileSync(gitmodulesFile, 'utf8');
    const subPaths: string[] = [];
    for (const line of content.split(/\r?\n/)) {
      const match = line.match(/^\s*path\s*=\s*(.+)$/);
      if (match && match[1].trim()) {
        subPaths.push(match[1].trim());
      }
    }
    return subPaths;
  } catch {
    return [];
  }
}

function formatRepoDisplayName(repoRoot: string, workspaceRoot: string, multiWorkspace: boolean): string {
  const rel = path.relative(workspaceRoot, repoRoot).replace(/\\/g, '/');
  if (!rel || rel === '.') {
    return path.basename(repoRoot);
  }
  if (!rel.startsWith('..')) {
    return multiWorkspace ? `${path.basename(workspaceRoot)}/${rel}` : rel;
  }
  return path.basename(repoRoot);
}

function isNestedInsideDir(parentNorm: string, candidateNorm: string): boolean {
  const rel = path.relative(parentNorm, candidateNorm);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * Scans each workspace folder up to `maxDepth` directory levels to discover Git repositories
 * and their initialized submodules without spawning child `git` processes per folder.
 */
export function scanWorkspaceGitRepositories(
  workspaceRoots: readonly string[],
  maxDepth = 2,
  extraRepoRoots: readonly string[] = [],
  recursiveSubmodules = false,
): RepoInfo[] {
  const clampedDepth = Math.max(0, Math.min(6, Math.floor(maxDepth)));
  const seen = new Set<string>();
  const repos: RepoInfo[] = [];
  const multiWorkspace = workspaceRoots.length > 1;

  const collectSubmodules = (parentDir: string, parentDisplayName: string, parentNorm: string) => {
    for (const subRelPath of parseGitmodulesPaths(parentDir)) {
      const subFull = path.resolve(parentDir, subRelPath);
      if (!resolveGitDirSync(subFull)) {
        continue;
      }
      const subNorm = normalizeRepoPath(subFull);
      if (!subNorm || seen.has(subNorm)) {
        continue;
      }
      seen.add(subNorm);
      const subHead = readFastHeadSummary(subFull);
      const subDisplayName = `${parentDisplayName} / ${subRelPath.replace(/\\/g, '/')}`;
      repos.push({
        path: subNorm,
        name: subDisplayName,
        isSubmodule: true,
        parentPath: parentNorm,
        currentBranch: subHead.currentBranch,
        headSha: subHead.headSha,
      });

      if (recursiveSubmodules) {
        collectSubmodules(subFull, subDisplayName, subNorm);
      }
    }
  };

  const addDiscoveredRepo = (dirPath: string, wsRoot: string) => {
    const norm = normalizeRepoPath(dirPath);
    if (!norm || seen.has(norm)) {
      return;
    }
    seen.add(norm);

    const displayName = formatRepoDisplayName(dirPath, wsRoot, multiWorkspace);
    const head = readFastHeadSummary(dirPath);

    repos.push({
      path: norm,
      name: displayName,
      isSubmodule: false,
      currentBranch: head.currentBranch,
      headSha: head.headSha,
    });

    // Include initialized submodules directly under this repository (and deeper only if recursiveSubmodules)
    collectSubmodules(dirPath, displayName, norm);
  };

  const walk = (currentDir: string, wsRoot: string, depth: number) => {
    if (resolveGitDirSync(currentDir)) {
      addDiscoveredRepo(currentDir, wsRoot);
      // Stop descending into a Git repository's working tree (submodules are handled above)
      return;
    }

    if (depth >= clampedDepth) {
      return;
    }

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (!entry.isDirectory()) {
        continue;
      }
      if (IGNORED_DIRS.has(entry.name) || (entry.name.startsWith('.') && entry.name !== '.config')) {
        continue;
      }
      walk(path.join(currentDir, entry.name), wsRoot, depth + 1);
    }
  };

  for (const wsRoot of workspaceRoots) {
    walk(wsRoot, wsRoot, 0);
  }

  // Include any additional repositories reported by vscode.git (shallowest first)
  const sortedExtras = [...extraRepoRoots].sort(
    (a, b) => normalizeRepoPath(a).length - normalizeRepoPath(b).length,
  );
  for (const extra of sortedExtras) {
    if (!resolveGitDirSync(extra)) {
      continue;
    }
    const extraNorm = normalizeRepoPath(extra);
    if (!extraNorm || seen.has(extraNorm)) {
      continue;
    }
    // When recursiveSubmodules is false, ignore nested submodules (2nd level+) reported by vscode.git
    if (!recursiveSubmodules && repos.some((r) => isNestedInsideDir(r.path, extraNorm))) {
      continue;
    }
    const matchingWs =
      workspaceRoots.find((ws) => {
        const rel = path.relative(ws, extra);
        return !rel.startsWith('..') && !path.isAbsolute(rel);
      }) ?? extra;
    addDiscoveredRepo(extra, matchingWs);
  }

  return repos;
}
