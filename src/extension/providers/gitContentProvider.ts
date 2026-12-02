import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { resolveLocale, t } from '../../shared/i18n';
import { WORKING_TREE_SHA, type ChangedFile } from '../../shared/types';
import type { GitExecutor } from '../git/gitExecutor';
import { getVsCodeGitApi, tryBuildVsCodeGitUri } from '../git/vscodeGitBridge';
import {
  parseGitOrbitQuery,
  planCommitComparisonFileDiff,
  planCommitFileDiff,
} from './diffUriPlanner';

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
    const parsed = parseGitOrbitQuery(uri.query);
    if (!parsed || parsed.rev === EMPTY_REV) {
      return '';
    }

    const res = await this.executor.exec(['show', `${parsed.rev}:${parsed.filePath}`], {
      cwd: parsed.repoPath,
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
  let parentRev: string | undefined;
  let gitApi;

  if (sha === WORKING_TREE_SHA) {
    gitApi = await getVsCodeGitApi();
  } else {
    const [api, parentRes] = await Promise.all([
      getVsCodeGitApi(),
      executor.exec(['show', '-s', '--format=%P', sha], {
        cwd: repoPath,
        allowNonZeroExit: true,
      }),
    ]);
    gitApi = api;
    const parents = parentRes.exitCode === 0 ? parentRes.stdout.trim().split(' ').filter(Boolean) : [];
    parentRev = parents[0];
  }

  const plan = planCommitFileDiff(
    { sha, parentRev, file },
    {
      workingTreeUri: (filePath) => vscode.Uri.file(path.resolve(repoPath, filePath)),
      revisionUri: (rev, filePath) =>
        tryBuildVsCodeGitUri(repoPath, rev, filePath, gitApi) ??
        buildGitOrbitUri(repoPath, rev, filePath),
      emptyUri: (filePath) => buildGitOrbitUri(repoPath, EMPTY_REV, filePath),
    },
  );

  await vscode.commands.executeCommand('vscode.diff', plan.leftUri, plan.rightUri, plan.title);
}

/**
 * Opens a side-by-side VS Code diff editor comparing a file between `baseSha` and `targetSha`.
 */
export async function openCommitComparisonFileDiff(
  repoPath: string,
  baseSha: string,
  targetSha: string,
  file: ChangedFile,
): Promise<void> {
  const gitApi = await getVsCodeGitApi();
  const plan = planCommitComparisonFileDiff(
    { baseSha, targetSha, file },
    {
      workingTreeUri: (filePath) => vscode.Uri.file(path.resolve(repoPath, filePath)),
      revisionUri: (rev, filePath) =>
        tryBuildVsCodeGitUri(repoPath, rev, filePath, gitApi) ??
        buildGitOrbitUri(repoPath, rev, filePath),
      emptyUri: (filePath) => buildGitOrbitUri(repoPath, EMPTY_REV, filePath),
    },
  );

  await vscode.commands.executeCommand('vscode.diff', plan.leftUri, plan.rightUri, plan.title);
}

function resolveGitOrbitTargetUri(uri?: vscode.Uri): vscode.Uri | undefined {
  if (uri?.scheme === GIT_ORBIT_SCHEME) {
    return uri;
  }

  const activeDocUri = vscode.window.activeTextEditor?.document.uri;
  if (activeDocUri?.scheme === GIT_ORBIT_SCHEME) {
    return activeDocUri;
  }

  const activeTabInput = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
  if (activeTabInput instanceof vscode.TabInputTextDiff) {
    if (activeTabInput.modified.scheme === GIT_ORBIT_SCHEME) {
      return activeTabInput.modified;
    }
    if (activeTabInput.original.scheme === GIT_ORBIT_SCHEME) {
      return activeTabInput.original;
    }
  }

  return undefined;
}

function resolvePreservedSelection(targetUri: vscode.Uri): vscode.Range | undefined {
  const activeEditor = vscode.window.activeTextEditor;
  if (!activeEditor) {
    return undefined;
  }

  const activeUriStr = activeEditor.document.uri.toString();
  const targetUriStr = targetUri.toString();
  if (activeUriStr === targetUriStr) {
    return activeEditor.selection;
  }

  const activeTabInput = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
  if (
    activeTabInput instanceof vscode.TabInputTextDiff &&
    (activeTabInput.modified.toString() === targetUriStr ||
      activeTabInput.original.toString() === targetUriStr) &&
    (activeUriStr === activeTabInput.modified.toString() ||
      activeUriStr === activeTabInput.original.toString())
  ) {
    return activeEditor.selection;
  }

  return undefined;
}

/**
 * Fallback opener for `git-orbit:` diff/revision editors when `vscode.git` does not manage the repo.
 */
export async function openFileFromGitOrbitUri(uri?: vscode.Uri): Promise<void> {
  const targetUri = resolveGitOrbitTargetUri(uri);
  if (!targetUri) {
    return;
  }

  const parsed = parseGitOrbitQuery(targetUri.query);
  if (!parsed) {
    return;
  }

  const absPath = path.resolve(parsed.repoPath, parsed.filePath);
  if (!fs.existsSync(absPath)) {
    const locale = resolveLocale(vscode.env.language);
    void vscode.window.showWarningMessage(t(locale).fileNotFoundInWorkingTree(parsed.filePath));
    return;
  }

  const selection = resolvePreservedSelection(targetUri);
  await vscode.window.showTextDocument(vscode.Uri.file(absPath), {
    selection,
  });
}

export async function openConflictedFileInMergeEditor(repoPath: string, filePath: string): Promise<void> {
  const fileUri = vscode.Uri.file(path.resolve(repoPath, filePath));
  try {
    await vscode.commands.executeCommand('_workbench.openMergeEditor', fileUri);
  } catch {
    await vscode.commands.executeCommand('vscode.open', fileUri);
  }
}
