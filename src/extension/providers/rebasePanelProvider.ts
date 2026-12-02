import * as path from 'node:path';
import * as vscode from 'vscode';
import type { FontSettings } from '../../shared/fontSettings';
import { resolveLocale, t } from '../../shared/i18n';
import type { ExtensionToWebviewMessage, WebviewToExtensionMessage } from '../../shared/protocol';
import type { GitExecutor } from '../git/gitExecutor';
import { getInteractiveRebaseRange, runInteractiveRebase } from '../git/interactiveRebase';
import { getInProgressOperation, getWorkingTreeStatus } from '../git/logParser';
import { buildWebviewHtml, readFontSettings } from './webviewHtml';

export interface RebaseOpenOptions {
  viewColumn?: vscode.ViewColumn;
  onConflictReturn?: () => void;
}

export class RebasePanelManager {
  private activePanel?: vscode.WebviewPanel;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly executor: GitExecutor,
    private readonly onRebaseFinished: (repoPath: string) => Promise<void>,
  ) {}

  async open(
    repoPath: string,
    branchName: string,
    clickedSha: string,
    options?: RebaseOpenOptions,
  ): Promise<void> {
    const locale = resolveLocale(vscode.env.language);
    const range = await getInteractiveRebaseRange(this.executor, repoPath, clickedSha);

    if (range.commits.length === 0) {
      void vscode.window.showInformationMessage(
        locale === 'ja'
          ? '選択したコミットは現在の HEAD の履歴上にないため Interactive Rebase できません。'
          : 'Selected commit is not an ancestor of HEAD for interactive rebase.',
      );
      return;
    }

    if (this.activePanel) {
      this.activePanel.dispose();
    }

    const panel = vscode.window.createWebviewPanel(
      'gitOrbit.interactiveRebase',
      `Interactive Rebase (${branchName})`,
      options?.viewColumn ?? vscode.ViewColumn.Active,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'dist')],
      },
    );

    panel.iconPath = {
      light: vscode.Uri.joinPath(this.extensionUri, 'resources', 'orbit-icon-light.svg'),
      dark: vscode.Uri.joinPath(this.extensionUri, 'resources', 'orbit-icon-dark.svg'),
    };

    this.activePanel = panel;
    panel.webview.html = buildWebviewHtml(
      panel.webview,
      this.extensionUri,
      'interactive-rebase',
      locale,
      readFontSettings(),
    );

    const post = (msg: ExtensionToWebviewMessage) => {
      void panel.webview.postMessage(msg);
    };

    const helperScriptPath = path.join(this.extensionUri.fsPath, 'dist', 'rebaseEditorHelper.cjs');

    panel.webview.onDidReceiveMessage(async (msg: WebviewToExtensionMessage) => {
      if (msg.type === 'rebasePanelReady') {
        post({ type: 'fontSettings', settings: readFontSettings() });
        post({
          type: 'interactiveRebaseInit',
          locale,
          repoPath,
          branchName,
          baseSha: range.baseArg,
          baseShortSha: range.baseDisplay,
          commits: range.commits,
        });
        return;
      }

      if (msg.type === 'cancelInteractiveRebase') {
        panel.dispose();
        return;
      }

      if (msg.type === 'executeInteractiveRebase') {
        post({ type: 'interactiveRebaseProgress', busy: true });
        try {
          await runInteractiveRebase(this.executor, repoPath, msg.baseSha, msg.items, helperScriptPath);
          panel.dispose();
          await this.onRebaseFinished(repoPath);
          void vscode.window.showInformationMessage(
            locale === 'ja' ? 'Interactive Rebase が完了しました。' : 'Interactive Rebase completed successfully.',
          );
        } catch (err) {
          const wt = await getWorkingTreeStatus(this.executor, repoPath);
          const inProg = await getInProgressOperation(this.executor, repoPath, wt.conflictedFiles);
          if (inProg.type === 'rebase') {
            // Paused due to conflict -> close modal tab and guide user to Conflict Banner in originating view
            panel.dispose();
            await this.onRebaseFinished(repoPath);
            if (options?.onConflictReturn) {
              options.onConflictReturn();
            } else {
              void vscode.commands.executeCommand('gitOrbit.panelView.focus');
            }
            void vscode.window.showWarningMessage(
              locale === 'ja'
                ? `${t(locale).inProgressRebase}: コンフリクトが発生しました。Git Orbit 上部のバナーから解消して Continue してください。`
                : 'Rebase paused due to conflicts. Resolve them from the Git Orbit banner and click Continue.',
            );
          } else {
            const errMsg = err instanceof Error ? err.message : String(err);
            post({ type: 'interactiveRebaseProgress', busy: false, error: errMsg });
          }
        }
      }
    });

    panel.onDidDispose(() => {
      if (this.activePanel === panel) {
        this.activePanel = undefined;
      }
    });
  }

  /**
   * Pushes updated font settings to an open Interactive Rebase panel if active.
   */
  syncFontSettings(settings: FontSettings): void {
    if (this.activePanel) {
      void this.activePanel.webview.postMessage({ type: 'fontSettings', settings });
    }
  }
}
