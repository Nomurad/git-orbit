import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { GitExecutor } from './gitExecutor';
import { resolveGitDir } from './logParser';
import { gitFetch } from './operations';
import { resolveGitDirSync } from './repoScanner';

const IGNORED_WATCH_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'out',
  'build',
  '.venv',
  'venv',
  '__pycache__',
]);

export class RepoWatcher implements vscode.Disposable {
  private fsWatchers: fs.FSWatcher[] = [];
  private wsWatcher?: vscode.FileSystemWatcher;
  private debounceTimer?: NodeJS.Timeout;
  private autoFetchTimer?: NodeJS.Timeout;
  private configSub?: vscode.Disposable;
  private watchedRepoPath?: string;

  constructor(
    private readonly executor: GitExecutor,
    private readonly onRepoChanged: () => void,
  ) {
    this.configSub = vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('gitOrbit.autoFetch')) {
        this.resetAutoFetchTimer();
      }
    });
  }

  async watchRepository(repoPath: string): Promise<void> {
    this.clearWatchers();
    this.watchedRepoPath = repoPath;

    try {
      const gitDir = resolveGitDirSync(repoPath) ?? (await resolveGitDir(this.executor, repoPath));
      this.tryWatchDir(gitDir);
      this.tryWatchDir(path.join(gitDir, 'refs'));
      this.tryWatchDir(path.join(gitDir, 'refs', 'heads'));
      this.tryWatchDir(path.join(gitDir, 'refs', 'remotes'));
      this.tryWatchDir(path.join(gitDir, 'refs', 'tags'));
    } catch {
      // ignore if repo not ready
    }

    // Watch working tree changes inside repo
    const pattern = new vscode.RelativePattern(vscode.Uri.file(repoPath), '**/*');
    this.wsWatcher = vscode.workspace.createFileSystemWatcher(pattern);
    const triggerWt = (uri: vscode.Uri) => {
      const rel = path.relative(repoPath, uri.fsPath);
      const firstSegment = rel.split(/[\\/]/)[0];
      if (!firstSegment || IGNORED_WATCH_DIRS.has(firstSegment)) {
        return;
      }
      this.scheduleRefresh();
    };
    this.wsWatcher.onDidChange(triggerWt);
    this.wsWatcher.onDidCreate(triggerWt);
    this.wsWatcher.onDidDelete(triggerWt);

    this.resetAutoFetchTimer();
  }

  private tryWatchDir(dirPath: string): void {
    if (!fs.existsSync(dirPath)) {
      return;
    }
    try {
      const watcher = fs.watch(dirPath, (_event, filename) => {
        if (filename && filename.endsWith('.lock')) {
          return;
        }
        this.scheduleRefresh();
      });
      this.fsWatchers.push(watcher);
    } catch {
      // Platform watch fallback ignored safely
    }
  }

  private scheduleRefresh(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.onRepoChanged();
    }, 500);
  }

  private resetAutoFetchTimer(): void {
    if (this.autoFetchTimer) {
      clearInterval(this.autoFetchTimer);
      this.autoFetchTimer = undefined;
    }
    if (!this.watchedRepoPath) {
      return;
    }
    const cfg = vscode.workspace.getConfiguration('gitOrbit');
    const enabled = cfg.get<boolean>('autoFetch.enabled', false);
    const minutes = Math.max(1, cfg.get<number>('autoFetch.intervalMinutes', 5));

    if (enabled) {
      const targetRepo = this.watchedRepoPath;
      this.autoFetchTimer = setInterval(() => {
        void gitFetch(this.executor, targetRepo).catch(() => {
          // Silent background failure; logged in OutputChannel
        });
      }, minutes * 60 * 1000);
    }
  }

  private clearWatchers(): void {
    for (const w of this.fsWatchers) {
      try {
        w.close();
      } catch {
        // ignore
      }
    }
    this.fsWatchers = [];
    this.wsWatcher?.dispose();
    this.wsWatcher = undefined;
  }

  dispose(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }
    if (this.autoFetchTimer) {
      clearInterval(this.autoFetchTimer);
    }
    this.configSub?.dispose();
    this.clearWatchers();
  }
}
