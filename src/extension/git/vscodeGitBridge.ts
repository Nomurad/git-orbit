import * as vscode from 'vscode';
import type { RepoInfo } from '../../shared/types';
import { GitExecutor, type GitBinaryConfig } from './gitExecutor';
import { scanWorkspaceGitRepositories } from './repoScanner';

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

export async function discoverWorkspaceRepos(_executor: GitExecutor): Promise<RepoInfo[]> {
  const folders = vscode.workspace.workspaceFolders ?? [];
  const workspaceRoots = folders.map((f) => f.uri.fsPath);
  const scanDepth = vscode.workspace
    .getConfiguration('gitOrbit')
    .get<number>('repositoryScanDepth', 2);

  const extraRepos: string[] = [];
  try {
    const ext = vscode.extensions.getExtension<VsCodeGitExtensionExports>('vscode.git');
    if (ext?.isActive) {
      for (const r of ext.exports.getAPI(1).repositories) {
        extraRepos.push(r.rootUri.fsPath);
      }
    }
  } catch {
    // ignore
  }

  // If workspace folder itself is inside a parent Git repo (e.g. opened a subfolder of a repo), check git rev-parse
  if (workspaceRoots.length > 0) {
    const firstScanned = scanWorkspaceGitRepositories(workspaceRoots, scanDepth, extraRepos);
    if (firstScanned.length > 0) {
      return firstScanned;
    }

    for (const folderPath of workspaceRoots) {
      const topRes = await _executor.exec(['rev-parse', '--show-toplevel'], {
        cwd: folderPath,
        allowNonZeroExit: true,
      });
      if (topRes.exitCode === 0 && topRes.stdout.trim()) {
        extraRepos.push(topRes.stdout.trim());
      }
    }
    return scanWorkspaceGitRepositories([], scanDepth, extraRepos);
  }

  return [];
}
