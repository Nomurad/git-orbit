import * as path from 'node:path';
import * as vscode from 'vscode';
import { resolveLocale, t } from '../../shared/i18n';
import type { ExtensionToWebviewMessage, WebviewToExtensionMessage } from '../../shared/protocol';
import {
  WORKING_TREE_SHA,
  type GitCommit,
  type LogFilter,
  type RepoInfo,
  type RepositoryState,
} from '../../shared/types';
import { GitCommandError, type GitExecutor } from '../git/gitExecutor';
import {
  findMatchingRepo,
  LastRepoStore,
  normalizeRepoPath,
  type MementoLike,
} from '../git/lastRepoStore';
import {
  getBranches,
  getCommitDetails,
  getCommitLog,
  getInProgressOperation,
  getStashes,
  getSubmodules,
  getTags,
  getWorkingTreeStatus,
} from '../git/logParser';
import {
  gitCheckout,
  gitConflictOperation,
  gitCreateBranch,
  gitCreateTag,
  gitDeleteBranch,
  gitDeleteTag,
  gitFetch,
  gitMerge,
  gitPull,
  gitPush,
  gitRebase,
  gitRenameBranch,
  gitStashAction,
  gitStashSave,
  gitSubmoduleAction,
} from '../git/operations';
import { RepoWatcher } from '../git/repoWatcher';
import { discoverWorkspaceRepos } from '../git/vscodeGitBridge';
import { openCommitFileDiff, openConflictedFileInMergeEditor } from './gitContentProvider';
import { RebasePanelManager } from './rebasePanelProvider';
import { buildWebviewHtml } from './webviewHtml';

export class OrbitViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  public static readonly viewType = 'gitOrbit.panelView';

  private view?: vscode.WebviewView;
  private repos: RepoInfo[] = [];
  private activeRepoPath?: string;
  private filter: LogFilter = {};
  private loadedCommits: GitCommit[] = [];
  private hasMoreCommits = false;
  private selectedSha?: string;
  private isMutating = false;

  private readonly watcher: RepoWatcher;
  private readonly rebasePanelManager: RebasePanelManager;
  private readonly lastRepoStore: LastRepoStore;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly executor: GitExecutor,
    private readonly outputChannel: vscode.OutputChannel,
    workspaceState?: MementoLike,
  ) {
    this.lastRepoStore = new LastRepoStore(workspaceState);
    this.watcher = new RepoWatcher(this.executor, () => {
      if (!this.isMutating) {
        void this.refreshState();
      }
    });
    this.rebasePanelManager = new RebasePanelManager(this.extensionUri, this.executor, async () => {
      await this.refreshState();
    });
  }

  resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken,
  ): void {
    this.view = webviewView;
    const locale = resolveLocale(vscode.env.language);

    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'dist')],
    };
    webviewView.webview.html = buildWebviewHtml(webviewView.webview, this.extensionUri, 'panel', locale);

    webviewView.webview.onDidReceiveMessage((msg: WebviewToExtensionMessage) => {
      void this.handleMessage(msg);
    });

    webviewView.onDidDispose(() => {
      if (this.view === webviewView) {
        this.view = undefined;
      }
    });
  }

  private async ensureActiveRepo(): Promise<string | undefined> {
    if (this.repos.length === 0) {
      this.activeRepoPath = undefined;
      return undefined;
    }

    const existingMatch = findMatchingRepo(this.repos, this.activeRepoPath);
    if (existingMatch) {
      this.activeRepoPath = existingMatch;
      return existingMatch;
    }

    const resolved = this.lastRepoStore.resolveInitialRepo(this.repos);
    if (!resolved) {
      this.activeRepoPath = undefined;
      return undefined;
    }

    const previousRepo = this.activeRepoPath;
    this.activeRepoPath = resolved;
    if (previousRepo && previousRepo !== resolved) {
      this.loadedCommits = [];
      this.selectedSha = undefined;
      this.filter = {};
    }
    await this.lastRepoStore.saveLastRepo(resolved);
    await this.watcher.watchRepository(resolved);
    return resolved;
  }

  async refreshReposAndState(): Promise<void> {
    this.repos = await discoverWorkspaceRepos(this.executor);
    const activeRepo = await this.ensureActiveRepo();
    if (!activeRepo) {
      this.post({ type: 'noRepo' });
      return;
    }

    await this.refreshState();
  }

  async triggerFetchCommand(): Promise<void> {
    if (!this.activeRepoPath) {
      await this.refreshReposAndState();
    }
    if (!this.activeRepoPath) {
      return;
    }
    await this.runGitOperation('Fetch', async (repo) => {
      await gitFetch(this.executor, repo, { prune: false });
    });
  }

  private post(msg: ExtensionToWebviewMessage): void {
    if (this.view) {
      void this.view.webview.postMessage(msg);
    }
  }

  private getPageSize(): number {
    return vscode.workspace.getConfiguration('gitOrbit').get<number>('log.pageSize', 300);
  }

  async refreshState(loadMore = false): Promise<void> {
    if (!this.view) {
      return;
    }

    if (this.repos.length === 0) {
      this.repos = await discoverWorkspaceRepos(this.executor);
    }
    const repoPath = await this.ensureActiveRepo();
    if (!repoPath) {
      this.post({ type: 'noRepo' });
      return;
    }

    try {
      const [branches, tags, stashes, wtStatus, submodules] = await Promise.all([
        getBranches(this.executor, repoPath),
        getTags(this.executor, repoPath),
        getStashes(this.executor, repoPath),
        getWorkingTreeStatus(this.executor, repoPath),
        getSubmodules(this.executor, repoPath),
      ]);

      const inProgress = await getInProgressOperation(this.executor, repoPath, wtStatus.conflictedFiles);
      const currentBranchObj = branches.find((b) => b.current && !b.isRemote);

      let headSha = currentBranchObj?.sha ?? null;
      if (!headSha) {
        const headRes = await this.executor.exec(['rev-parse', '--verify', 'HEAD'], {
          cwd: repoPath,
          allowNonZeroExit: true,
        });
        headSha = headRes.exitCode === 0 ? headRes.stdout.trim() : null;
      }

      const pageSize = this.getPageSize();
      const nonWorkingLoadedCount = this.loadedCommits.filter((c) => !c.isWorkingTree).length;
      const effectiveFilter: LogFilter = {
        ...this.filter,
        maxCount: loadMore ? pageSize : Math.max(pageSize, nonWorkingLoadedCount || pageSize),
        skip: loadMore ? nonWorkingLoadedCount : 0,
      };

      const logResult = await getCommitLog(this.executor, repoPath, effectiveFilter, branches, stashes);
      this.hasMoreCommits = logResult.hasMore;

      const hasUncommitted =
        wtStatus.summary.staged + wtStatus.summary.unstaged + wtStatus.summary.untracked > 0;
      const isFiltered = Boolean(
        this.filter.search?.trim() || this.filter.author?.trim() || this.filter.filePath?.trim(),
      );

      let nextCommits: GitCommit[];
      if (loadMore) {
        nextCommits = [...this.loadedCommits, ...logResult.commits];
      } else {
        nextCommits = [...logResult.commits];
        if (hasUncommitted && !isFiltered) {
          const locale = resolveLocale(vscode.env.language);
          const msg = t(locale);
          const wtCommit: GitCommit = {
            sha: WORKING_TREE_SHA,
            shortSha: 'WORKTREE',
            parents: headSha ? [headSha] : [],
            authorName: 'Working Tree',
            authorEmail: '',
            authorDate: new Date().toISOString(),
            committerDate: new Date().toISOString(),
            subject: msg.workingTreeTitle,
            body: msg.workingTreeSummary(
              wtStatus.summary.staged,
              wtStatus.summary.unstaged,
              wtStatus.summary.untracked,
            ),
            refs: [],
            isWorkingTree: true,
          };
          nextCommits.unshift(wtCommit);
        }
      }

      this.loadedCommits = nextCommits;

      // Update active repo summary in cached repo list
      this.repos = this.repos.map((r) =>
        r.path === repoPath
          ? { ...r, currentBranch: currentBranchObj?.shortName ?? null, headSha }
          : r,
      );

      const state: RepositoryState = {
        repos: this.repos,
        activeRepoPath: repoPath,
        currentBranch: currentBranchObj?.shortName ?? null,
        headSha,
        ahead: currentBranchObj?.ahead ?? 0,
        behind: currentBranchObj?.behind ?? 0,
        hasUpstream: Boolean(currentBranchObj?.upstream),
        branches,
        tags,
        stashes,
        submodules,
        workingTree: wtStatus.summary,
        inProgress,
        commits: this.loadedCommits,
        hasMoreCommits: this.hasMoreCommits,
        filter: this.filter,
      };

      this.post({ type: 'stateUpdate', state });

      // Refresh selected commit details if still present
      if (this.selectedSha && this.loadedCommits.some((c) => c.sha === this.selectedSha)) {
        const details = await getCommitDetails(this.executor, repoPath, this.selectedSha);
        this.post({ type: 'commitDetails', details });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.outputChannel.appendLine(`[refresh error] ${message}`);
      this.post({ type: 'toast', level: 'error', message });
    }
  }

  private async runGitOperation(label: string, fn: (repoPath: string) => Promise<void>): Promise<void> {
    if (!this.activeRepoPath) {
      return;
    }
    const repoPath = this.activeRepoPath;
    this.isMutating = true;
    this.post({ type: 'loading', busy: true, label });
    try {
      await fn(repoPath);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.outputChannel.appendLine(`[${label} failed] ${message}`);
      void vscode.window.showErrorMessage(`Git Orbit (${label}): ${message}`);
    } finally {
      this.isMutating = false;
      this.post({ type: 'loading', busy: false });
      await this.refreshState();
    }
  }

  private async handleMessage(msg: WebviewToExtensionMessage): Promise<void> {
    const locale = resolveLocale(vscode.env.language);
    const dict = t(locale);

    switch (msg.type) {
      case 'ready':
      case 'refresh':
        await this.refreshReposAndState();
        return;

      case 'selectRepo': {
        const nextRepoPath =
          findMatchingRepo(this.repos, msg.repoPath) ?? normalizeRepoPath(msg.repoPath);
        if (!nextRepoPath) {
          return;
        }
        this.activeRepoPath = nextRepoPath;
        this.loadedCommits = [];
        this.selectedSha = undefined;
        this.filter = {};
        await this.lastRepoStore.saveLastRepo(nextRepoPath);
        await this.watcher.watchRepository(nextRepoPath);
        await this.refreshState();
        return;
      }

      case 'setFilter':
        this.filter = msg.filter;
        this.loadedCommits = [];
        await this.refreshState();
        return;

      case 'loadMoreCommits':
        await this.refreshState(true);
        return;

      case 'selectCommit':
        if (!this.activeRepoPath) {
          return;
        }
        this.selectedSha = msg.sha;
        try {
          const details = await getCommitDetails(this.executor, this.activeRepoPath, msg.sha);
          this.post({ type: 'commitDetails', details });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          this.post({ type: 'toast', level: 'error', message });
        }
        return;

      case 'openDiff':
        if (!this.activeRepoPath) {
          return;
        }
        await openCommitFileDiff(this.executor, this.activeRepoPath, msg.sha, msg.file);
        return;

      case 'openConflictFile':
        if (!this.activeRepoPath) {
          return;
        }
        await openConflictedFileInMergeEditor(this.activeRepoPath, msg.filePath);
        return;

      case 'fetch':
        await this.runGitOperation('Fetch', (repo) =>
          gitFetch(this.executor, repo, { prune: msg.prune, remote: msg.remote }),
        );
        return;

      case 'pull':
        await this.runGitOperation(msg.rebase ? 'Pull --rebase' : 'Pull', (repo) =>
          gitPull(this.executor, repo, { rebase: msg.rebase }),
        );
        return;

      case 'push': {
        if (!this.activeRepoPath) {
          return;
        }
        if (msg.forceWithLease) {
          const confirm = await vscode.window.showWarningMessage(
            dict.confirmForcePush,
            { modal: true },
            'Push (--force-with-lease)',
          );
          if (confirm !== 'Push (--force-with-lease)') {
            return;
          }
        }
        const branches = await getBranches(this.executor, this.activeRepoPath);
        const current = branches.find((b) => b.current && !b.isRemote);
        const needsUpstream = Boolean(current && !current.upstream);
        await this.runGitOperation('Push', (repo) =>
          gitPush(this.executor, repo, {
            forceWithLease: msg.forceWithLease,
            setUpstream: msg.setUpstream || needsUpstream,
            branchName: current?.shortName,
          }),
        );
        return;
      }

      case 'checkout':
        await this.runGitOperation(`Checkout ${msg.target}`, (repo) =>
          gitCheckout(this.executor, repo, msg.target),
        );
        return;

      case 'createBranch': {
        const name = await vscode.window.showInputBox({
          prompt: dict.promptNewBranch,
          placeHolder: 'feature/my-branch',
        });
        if (!name?.trim()) {
          return;
        }
        await this.runGitOperation(`Create Branch ${name.trim()}`, (repo) =>
          gitCreateBranch(this.executor, repo, name.trim(), msg.startPoint, true),
        );
        return;
      }

      case 'deleteBranch': {
        const display = msg.name.replace(/^refs\/heads\//, '').replace(/^refs\/remotes\//, '');
        const promptText = msg.isRemote
          ? dict.confirmDeleteRemoteBranch(display)
          : dict.confirmDeleteBranch(display);
        const confirm = await vscode.window.showWarningMessage(promptText, { modal: true }, 'Delete');
        if (confirm !== 'Delete') {
          return;
        }
        if (!this.activeRepoPath) {
          return;
        }
        const repo = this.activeRepoPath;
        this.isMutating = true;
        this.post({ type: 'loading', busy: true, label: `Delete ${display}` });
        try {
          await gitDeleteBranch(this.executor, repo, {
            name: msg.name,
            isRemote: msg.isRemote,
            remoteName: msg.remoteName,
            force: msg.force,
          });
        } catch (err) {
          if (!msg.isRemote && !msg.force && err instanceof GitCommandError) {
            const forceBtn = 'Force Delete (-D)';
            const retry = await vscode.window.showWarningMessage(
              err.message,
              { modal: true },
              forceBtn,
            );
            if (retry === forceBtn) {
              await gitDeleteBranch(this.executor, repo, {
                name: msg.name,
                isRemote: false,
                force: true,
              });
            }
          } else {
            const message = err instanceof Error ? err.message : String(err);
            void vscode.window.showErrorMessage(`Git Orbit: ${message}`);
          }
        } finally {
          this.isMutating = false;
          this.post({ type: 'loading', busy: false });
          await this.refreshState();
        }
        return;
      }

      case 'renameBranch': {
        const cleanOld = msg.oldName.replace(/^refs\/heads\//, '');
        const newName = await vscode.window.showInputBox({
          prompt: dict.promptRenameBranch(cleanOld),
          value: cleanOld,
        });
        if (!newName?.trim() || newName.trim() === cleanOld) {
          return;
        }
        await this.runGitOperation(`Rename ${cleanOld} → ${newName.trim()}`, (repo) =>
          gitRenameBranch(this.executor, repo, cleanOld, newName.trim()),
        );
        return;
      }

      case 'createTag': {
        const tagName = await vscode.window.showInputBox({
          prompt: dict.promptNewTag,
          placeHolder: 'v1.0.0',
        });
        if (!tagName?.trim()) {
          return;
        }
        await this.runGitOperation(`Create Tag ${tagName.trim()}`, (repo) =>
          gitCreateTag(this.executor, repo, tagName.trim(), msg.target),
        );
        return;
      }

      case 'deleteTag': {
        const confirm = await vscode.window.showWarningMessage(
          dict.confirmDeleteTag(msg.name),
          { modal: true },
          'Delete Tag',
        );
        if (confirm !== 'Delete Tag') {
          return;
        }
        await this.runGitOperation(`Delete Tag ${msg.name}`, (repo) =>
          gitDeleteTag(this.executor, repo, msg.name),
        );
        return;
      }

      case 'merge':
        await this.runGitOperation(`Merge ${msg.target}`, (repo) =>
          gitMerge(this.executor, repo, msg.target, msg.mode ?? 'default'),
        );
        return;

      case 'rebase':
        await this.runGitOperation(`Rebase onto ${msg.onto}`, (repo) =>
          gitRebase(this.executor, repo, msg.onto),
        );
        return;

      case 'openInteractiveRebase': {
        if (!this.activeRepoPath) {
          return;
        }
        const branches = await getBranches(this.executor, this.activeRepoPath);
        const curName = branches.find((b) => b.current && !b.isRemote)?.shortName ?? 'HEAD';
        await this.rebasePanelManager.open(this.activeRepoPath, curName, msg.baseSha);
        return;
      }

      case 'stashSave': {
        const stashMsg = await vscode.window.showInputBox({
          prompt: dict.promptStashMessage,
        });
        if (stashMsg === undefined) {
          return;
        }
        await this.runGitOperation('Stash Save', (repo) =>
          gitStashSave(this.executor, repo, stashMsg, Boolean(msg.includeUntracked)),
        );
        return;
      }

      case 'stashAction': {
        if (msg.action === 'drop') {
          const ref = `stash@{${msg.index}}`;
          const confirm = await vscode.window.showWarningMessage(
            dict.confirmDropStash(ref),
            { modal: true },
            'Drop',
          );
          if (confirm !== 'Drop') {
            return;
          }
        }
        await this.runGitOperation(`Stash ${msg.action}`, (repo) =>
          gitStashAction(this.executor, repo, msg.index, msg.action),
        );
        return;
      }

      case 'submoduleAction':
        await this.runGitOperation(`Submodule ${msg.action}`, async (repo) => {
          await gitSubmoduleAction(this.executor, repo, msg.action, msg.submodulePath);
          this.repos = await discoverWorkspaceRepos(this.executor);
        });
        return;

      case 'conflictOperation': {
        if (msg.action === 'abort') {
          const confirm = await vscode.window.showWarningMessage(
            dict.confirmAbortOp(msg.target),
            { modal: true },
            'Abort',
          );
          if (confirm !== 'Abort') {
            return;
          }
        }
        const helperScriptPath = path.join(this.extensionUri.fsPath, 'dist', 'rebaseEditorHelper.cjs');
        await this.runGitOperation(`${msg.target} --${msg.action}`, (repo) =>
          gitConflictOperation(this.executor, repo, msg.target, msg.action, helperScriptPath),
        );
        return;
      }

      case 'copyToClipboard':
        await vscode.env.clipboard.writeText(msg.text);
        this.post({ type: 'toast', level: 'info', message: dict.copied });
        return;

      case 'openOutput':
        this.outputChannel.show(true);
        return;

      default:
        return;
    }
  }

  dispose(): void {
    this.watcher.dispose();
  }
}
