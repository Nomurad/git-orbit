import * as vscode from 'vscode';
import type { RepoInfo } from '../../shared/types';
import { resolveVsCodeGitUri } from '../providers/diffUriPlanner';
import { GitExecutor, type GitBinaryConfig } from './gitExecutor';
import { scanWorkspaceGitRepositories } from './repoScanner';

export interface VsCodeGitApi {
  git: { path: string };
  repositories: Array<{ rootUri: vscode.Uri }>;
  getRepository?(uri: vscode.Uri): { rootUri: vscode.Uri } | null;
  toGitUri?(uri: vscode.Uri, ref: string): vscode.Uri;
}

interface VsCodeGitExtensionExports {
  getAPI(version: 1): VsCodeGitApi;
}

/**
 * Returns the active `vscode.git` API if available, activating the built-in extension when needed.
 */
export async function getVsCodeGitApi(): Promise<VsCodeGitApi | undefined> {
  try {
    const ext = vscode.extensions.getExtension<VsCodeGitExtensionExports>('vscode.git');
    if (!ext) {
      return undefined;
    }
    if (!ext.isActive) {
      await ext.activate();
    }
    return ext.exports?.getAPI(1);
  } catch {
    return undefined;
  }
}

/**
 * Builds a native `git:` URI using the `vscode.git` extension API when the repository is managed by it.
 */
export function tryBuildVsCodeGitUri(
  repoPath: string,
  rev: string,
  filePath: string,
  api?: VsCodeGitApi,
): vscode.Uri | undefined {
  try {
    return resolveVsCodeGitUri({
      repoPath,
      rev,
      filePath,
      api,
      joinRepoFileUri: (rootUri, segments) => vscode.Uri.joinPath(rootUri, ...segments),
    });
  } catch {
    return undefined;
  }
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
  const cfg = vscode.workspace.getConfiguration('gitOrbit');
  const scanDepth = cfg.get<number>('repositoryScanDepth', 2);
  const recursiveSubmodules = cfg.get<boolean>('submodule.recursive', false);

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
    const firstScanned = scanWorkspaceGitRepositories(
      workspaceRoots,
      scanDepth,
      extraRepos,
      recursiveSubmodules,
    );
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
    return scanWorkspaceGitRepositories([], scanDepth, extraRepos, recursiveSubmodules);
  }

  return [];
}
