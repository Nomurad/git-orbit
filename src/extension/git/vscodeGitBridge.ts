import * as path from 'node:path';
import * as vscode from 'vscode';
import type { RepoInfo } from '../../shared/types';
import { GitExecutor, type GitBinaryConfig } from './gitExecutor';
import { getBranches, getSubmodules } from './logParser';

interface VsCodeGitExtensionExports {
  getAPI(version: 1): {
    git: { path: string };
    repositories: Array<{ rootUri: vscode.Uri }>;
  };
}

export function createVsCodeGitExecutor(outputChannel: vscode.OutputChannel): GitExecutor {
  const resolveBinary = (): GitBinaryConfig => {
    try {
      const ext = vscode.extensions.getExtension<VsCodeGitExtensionExports>('vscode.git');
      if (ext?.isActive) {
        const api = ext.exports.getAPI(1);
        if (api?.git?.path) {
          return { path: api.git.path };
        }
      }
    } catch {
      // Fallback to PATH git
    }
    return { path: 'git' };
  };

  return new GitExecutor(resolveBinary, {
    appendLine: (line: string) => outputChannel.appendLine(line),
  });
}

function normalizeFsPath(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.charAt(0).toLowerCase() + resolved.slice(1) : resolved;
}

export async function discoverWorkspaceRepos(executor: GitExecutor): Promise<RepoInfo[]> {
  const folders = vscode.workspace.workspaceFolders ?? [];
  const seen = new Set<string>();
  const repos: RepoInfo[] = [];

  const candidatePaths: string[] = folders.map((f) => f.uri.fsPath);

  try {
    const ext = vscode.extensions.getExtension<VsCodeGitExtensionExports>('vscode.git');
    if (ext?.isActive) {
      for (const r of ext.exports.getAPI(1).repositories) {
        candidatePaths.push(r.rootUri.fsPath);
      }
    }
  } catch {
    // ignore
  }

  for (const folderPath of candidatePaths) {
    const topRes = await executor.exec(['rev-parse', '--show-toplevel'], {
      cwd: folderPath,
      allowNonZeroExit: true,
    });
    if (topRes.exitCode !== 0) {
      continue;
    }
    const rootPath = normalizeFsPath(topRes.stdout.trim());
    if (seen.has(rootPath)) {
      continue;
    }
    seen.add(rootPath);

    const headInfo = await readHeadSummary(executor, rootPath);
    repos.push({
      path: rootPath,
      name: path.basename(rootPath),
      isSubmodule: false,
      currentBranch: headInfo.currentBranch,
      headSha: headInfo.headSha,
    });

    // Also include initialized submodules so user can switch directly
    const submodules = await getSubmodules(executor, rootPath);
    for (const sub of submodules) {
      if (sub.status === 'uninitialized') {
        continue;
      }
      const subNorm = normalizeFsPath(sub.fullPath);
      if (seen.has(subNorm)) {
        continue;
      }
      seen.add(subNorm);
      const subHead = await readHeadSummary(executor, subNorm);
      repos.push({
        path: subNorm,
        name: `${path.basename(rootPath)} / ${sub.path}`,
        isSubmodule: true,
        parentPath: rootPath,
        currentBranch: subHead.currentBranch,
        headSha: subHead.headSha,
      });
    }
  }

  return repos;
}

async function readHeadSummary(
  executor: GitExecutor,
  repoPath: string,
): Promise<{ currentBranch: string | null; headSha: string | null }> {
  const branches = await getBranches(executor, repoPath);
  const current = branches.find((b) => b.current);
  if (current) {
    return { currentBranch: current.shortName, headSha: current.sha };
  }
  const headRes = await executor.exec(['rev-parse', '--verify', 'HEAD'], {
    cwd: repoPath,
    allowNonZeroExit: true,
  });
  return {
    currentBranch: null,
    headSha: headRes.exitCode === 0 ? headRes.stdout.trim() : null,
  };
}
