import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import {
  DEFAULT_FONT_SIZE,
  normalizeFontSettings,
  type FontSettings,
} from '../../shared/fontSettings';
import type { LocaleCode, WebviewMode } from '../../shared/protocol';

/**
 * Reads and normalizes Git Orbit font settings from VS Code workspace configuration.
 */
export function readFontSettings(): FontSettings {
  const cfg = vscode.workspace.getConfiguration('gitOrbit');
  return normalizeFontSettings({
    fontFamily: cfg.get<string>('fontFamily', ''),
    fontSize: cfg.get<number>('fontSize', DEFAULT_FONT_SIZE),
  });
}

export function buildWebviewHtml(
  webview: vscode.Webview,
  extensionUri: vscode.Uri,
  mode: WebviewMode,
  locale: LocaleCode,
  fontSettings: FontSettings = readFontSettings(),
): string {
  const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'dist', 'webview', 'main.js'));
  const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'dist', 'webview', 'main.css'));
  const nonce = randomBytes(16).toString('hex');

  const bootConfig = JSON.stringify({
    mode,
    locale,
    fontSettings: normalizeFontSettings(fontSettings),
  })
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026');

  return `<!DOCTYPE html>
<html lang="${locale}" data-orbit-host="${mode}">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} data:; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'; font-src ${webview.cspSource};" />
  <link rel="stylesheet" href="${styleUri}" />
  <title>Git Orbit</title>
</head>
<body>
  <div id="root"></div>
  <script nonce="${nonce}">
    window.__GIT_ORBIT_BOOT__ = ${bootConfig};
  </script>
  <script nonce="${nonce}" type="module" src="${scriptUri}"></script>
</body>
</html>`;
}
