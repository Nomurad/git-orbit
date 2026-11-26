import * as path from 'node:path';
import * as vscode from 'vscode';
import { WORKING_TREE_SHA, type ChangedFile } from '../../shared/types';
import type { GitExecutor } from '../git/gitExecutor';

export const GIT_ORBIT_SCHEME = 'git-orbit';
const EMPTY_REV = '__EMPTY__';

export function buildGitOrbitUri(repoPath: string, rev: string, filePath: string): vscode.Uri {
  const normalizedFile = filePath.replace(/\\/g, '/');
  const query = new URLSearchParams({
    repo: repoPath,
    rev,
    path: normalizedFile,
  }).toString();

  return vscode.Uri.from({
    scheme: GIT_ORBIT_SCHEME,
    path: `/${normalizedFile}`,
    query,
  });
}

export class GitOrbitContentProvider implements vscode.TextDocumentContentProvider {
  constructor(private readonly executor: GitExecutor) {}

  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const params = new URLSearchParams(uri.query);
    const repoPath = params.get('repo');
    const rev = params.get('rev');
    const filePath = params.get('path');

    if (!repoPath || !rev || !filePath || rev === EMPTY_REV) {
      return '';
    }

    const res = await this.executor.exec(['show', `${rev}:${filePath}`], {
      cwd: repoPath,
      allowNonZeroExit: true,
    });
    return res.exitCode === 0 ? res.stdout : '';
  }
}

export async function openCommitFileDiff(
  executor: GitExecutor,
  repoPath: string,
  sha: string,
  file: ChangedFile,
): Promise<void> {
  const fileName = path.basename(file.path);

  if (sha === WORKING_TREE_SHA) {
    const wtUri = vscode.Uri.file(path.resolve(repoPath, file.path));
    if (file.status === '?' || file.status === 'A') {
      const leftUri = buildGitOrbitUri(repoPath, EMPTY_REV, file.path);
      await vscode.commands.executeCommand('vscode.diff', leftUri, wtUri, `${fileName} (Working Tree)`);
      return;
    }
    if (file.status === 'D') {
      const leftUri = buildGitOrbitUri(repoPath, 'HEAD', file.oldPath ?? file.path);
      const rightUri = buildGitOrbitUri(repoPath, EMPTY_REV, file.path);
      await vscode.commands.executeCommand('vscode.diff', leftUri, rightUri, `${fileName} (Deleted in Working Tree)`);
      return;
    }
    const leftUri = buildGitOrbitUri(repoPath, 'HEAD', file.oldPath ?? file.path);
    await vscode.commands.executeCommand('vscode.diff', leftUri, wtUri, `${fileName} (HEAD ↔ Working Tree)`);
    return;
  }

  // Determine first parent of sha
  const parentRes = await executor.exec(['show', '-s', '--format=%P', sha], {
    cwd: repoPath,
    allowNonZeroExit: true,
  });
  const parents = parentRes.exitCode === 0 ? parentRes.stdout.trim().split(' ').filter(Boolean) : [];
  const parentRev = parents[0];
  const shortSha = sha.slice(0, 7);

  if (file.status === 'A' || !parentRev) {
    const leftUri = buildGitOrbitUri(repoPath, EMPTY_REV, file.path);
    const rightUri = buildGitOrbitUri(repoPath, sha, file.path);
    await vscode.commands.executeCommand('vscode.diff', leftUri, rightUri, `${fileName} (${shortSha} · Added)`);
    return;
  }

  if (file.status === 'D') {
    const leftUri = buildGitOrbitUri(repoPath, parentRev, file.oldPath ?? file.path);
    const rightUri = buildGitOrbitUri(repoPath, EMPTY_REV, file.path);
    await vscode.commands.executeCommand('vscode.diff', leftUri, rightUri, `${fileName} (${shortSha} · Deleted)`);
    return;
  }

  const leftUri = buildGitOrbitUri(repoPath, parentRev, file.oldPath ?? file.path);
  const rightUri = buildGitOrbitUri(repoPath, sha, file.path);
  await vscode.commands.executeCommand(
    'vscode.diff',
    leftUri,
    rightUri,
    `${fileName} (${parentRev.slice(0, 7)} ↔ ${shortSha})`,
  );
}

export async function openConflictedFileInMergeEditor(repoPath: string, filePath: string): Promise<void> {
  const fileUri = vscode.Uri.file(path.resolve(repoPath, filePath));
  try {
    await vscode.commands.executeCommand('_workbench.openMergeEditor', fileUri);
  } catch {
    await vscode.commands.executeCommand('vscode.open', fileUri);
  }
}
