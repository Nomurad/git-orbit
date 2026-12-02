import * as vscode from 'vscode';
import { createVsCodeGitExecutor } from './git/vscodeGitBridge';
import {
  GIT_ORBIT_SCHEME,
  GitOrbitContentProvider,
  openFileFromGitOrbitUri,
} from './providers/gitContentProvider';
import { OrbitViewProvider } from './providers/orbitViewProvider';

export function activate(context: vscode.ExtensionContext): void {
  const outputChannel = vscode.window.createOutputChannel('Git Orbit');
  const executor = createVsCodeGitExecutor(outputChannel);

  const contentProvider = new GitOrbitContentProvider(executor);
  const orbitProvider = new OrbitViewProvider(
    context.extensionUri,
    executor,
    outputChannel,
    context.workspaceState,
  );

  const prewarmTimer = setTimeout(() => {
    void orbitProvider.prewarm();
  }, 100);

  context.subscriptions.push(
    { dispose: () => clearTimeout(prewarmTimer) },
    outputChannel,
    orbitProvider,
    vscode.workspace.registerTextDocumentContentProvider(GIT_ORBIT_SCHEME, contentProvider),
    vscode.window.registerWebviewViewProvider(OrbitViewProvider.viewType, orbitProvider, {
      webviewOptions: {
        retainContextWhenHidden: true,
      },
    }),
    vscode.window.registerWebviewPanelSerializer(OrbitViewProvider.editorViewType, orbitProvider),
    vscode.commands.registerCommand('gitOrbit.focus', () => {
      void vscode.commands.executeCommand('gitOrbit.panelView.focus');
    }),
    vscode.commands.registerCommand('gitOrbit.openInEditor', () => {
      orbitProvider.openInEditor();
    }),
    vscode.commands.registerCommand('gitOrbit.refresh', () => {
      void orbitProvider.refreshReposAndState();
    }),
    vscode.commands.registerCommand('gitOrbit.fetch', () => {
      void orbitProvider.triggerFetchCommand();
    }),
    vscode.commands.registerCommand('gitOrbit.openOutput', () => {
      outputChannel.show(true);
    }),
    vscode.commands.registerCommand('gitOrbit.openFile', (uri?: vscode.Uri) => {
      void openFileFromGitOrbitUri(uri);
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      void orbitProvider.refreshReposAndState();
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (
        e.affectsConfiguration('gitOrbit.repositoryScanDepth') ||
        e.affectsConfiguration('gitOrbit.submodule.recursive')
      ) {
        void orbitProvider.refreshReposAndState();
      }
      if (
        e.affectsConfiguration('gitOrbit.fontFamily') ||
        e.affectsConfiguration('gitOrbit.fontSize')
      ) {
        orbitProvider.syncFontSettings();
      }
    }),
  );
}

export function deactivate(): void {
  // Disposables cleaned up via context.subscriptions
}
