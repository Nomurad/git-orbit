import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { resolveLocale, t } from '../../shared/i18n';
import type { ExtensionToWebviewMessage, WebviewToExtensionMessage } from '../../shared/protocol';
import {
  WORKING_TREE_SHA,
  type BranchInfo,
  type CommitDetails,
  type GitCommit,
  type LogFilter,
  type RepoInfo,
  type RepositoryState,
  type StashEntry,
  type SubmoduleInfo,
  type TagInfo,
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
  getCommitLogRaw,
  getInProgressOperationSync,
  getRefs,
  getStashes,
  getSubmodules,
  getWorkingTreeStatus,
  parseGitLogOutput,
  readStashShasSync,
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
import { readFastHeadSummary } from '../git/repoScanner';
import { RepoWatcher } from '../git/repoWatcher';
import { discoverWorkspaceRepos } from '../git/vscodeGitBridge';
import { openCommitFileDiff, openConflictedFileInMergeEditor } from './gitContentProvider';
import { RebasePanelManager } from './rebasePanelProvider';
import { buildWebviewHtml, readFontSettings } from './webviewHtml';

const MAX_DETAILS_CACHE = 100;

export class OrbitViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  public static readonly viewType = 'gitOrbit.panelView';

  private view?: vscode.WebviewView;
  private webviewReady = false;
  private repos: RepoInfo[] = [];
  private activeRepoPath?: string;
  private filter: LogFilter = {};
  private loadedCommits: GitCommit[] = [];
  private hasMoreCommits = false;
  private selectedSha?: string;
  private isMutating = false;

  private refreshGeneration = 0;
  private prewarmPromise?: Promise<void>;
  private lastPrewarmCompletedAt = 0;
  private readonly repoStateCache = new Map<string, RepositoryState>();
  private readonly detailsCache = new Map<string, CommitDetails>();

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
    this.webviewReady = false;
    const locale = resolveLocale(vscode.env.language);

    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'dist')],
    };
    webviewView.webview.html = buildWebviewHtml(
      webviewView.webview,
      this.extensionUri,
      'panel',
      locale,
      readFontSettings(),
    );

    webviewView.webview.onDidReceiveMessage((msg: WebviewToExtensionMessage) => {
      void this.handleMessage(msg);
    });

    webviewView.onDidDispose(() => {
      if (this.view === webviewView) {
        this.view = undefined;
        this.webviewReady = false;
      }
    });

    // Warm state immediately in parallel while Webview JS boots
    if (!this.prewarmPromise && Date.now() - this.lastPrewarmCompletedAt > 1500) {
      void this.prewarm();
    }
  }

  async prewarm(): Promise<void> {
    if (this.prewarmPromise) {
      return this.prewarmPromise;
    }

    const task = (async () => {
      try {
        this.repos = await discoverWorkspaceRepos(this.executor);
        const activeRepo = await this.ensureActiveRepo();
        if (!activeRepo) {
          this.postIfReady({ type: 'noRepo' });
          return;
        }
        await this.refreshState();
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.outputChannel.appendLine(`[prewarm error] ${message}`);
      } finally {
        this.lastPrewarmCompletedAt = Date.now();
        this.prewarmPromise = undefined;
      }
    })();

    this.prewarmPromise = task;
    return task;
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
    void this.lastRepoStore.saveLastRepo(resolved);
    void this.watcher.watchRepository(resolved);
    return resolved;
  }

  async refreshReposAndState(): Promise<void> {
    this.repos = await discoverWorkspaceRepos(this.executor);
    const activeRepo = await this.ensureActiveRepo();
    if (!activeRepo) {
      this.postIfReady({ type: 'noRepo' });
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

  private postIfReady(msg: ExtensionToWebviewMessage): void {
    if (this.view && this.webviewReady) {
      void this.view.webview.postMessage(msg);
    }
  }

  /**
   * Reads the latest font configuration and syncs it to active Webviews.
   */
  syncFontSettings(): void {
    const settings = readFontSettings();
    this.postIfReady({ type: 'fontSettings', settings });
    this.rebasePanelManager.syncFontSettings(settings);
  }

  private getPageSize(): number {
    return vscode.workspace.getConfiguration('gitOrbit').get<number>('log.pageSize', 150);
  }

  private getDetailsCacheKey(repoPath: string, sha: string): string {
    return `${repoPath}\x00${sha}`;
  }

  private cacheDetails(repoPath: string, details: CommitDetails): void {
    if (details.isWorkingTree) {
      return;
    }
    const key = this.getDetailsCacheKey(repoPath, details.sha);
    if (this.detailsCache.size >= MAX_DETAILS_CACHE) {
      const oldestKey = this.detailsCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.detailsCache.delete(oldestKey);
      }
    }
    this.detailsCache.set(key, details);
  }

  private hasTextFilter(): boolean {
    return Boolean(
      this.filter.search?.trim() || this.filter.author?.trim() || this.filter.filePath?.trim(),
    );
  }

  private isUnfiltered(): boolean {
    return Boolean(
      !this.hasTextFilter() &&
        !this.filter.hideRemotes &&
        (!this.filter.branches || this.filter.branches.length === 0),
    );
  }

  async refreshState(loadMore = false): Promise<void> {
    if (this.repos.length === 0) {
      this.repos = await discoverWorkspaceRepos(this.executor);
    }
    const repoPath = await this.ensureActiveRepo();
    if (!repoPath) {
      this.postIfReady({ type: 'noRepo' });
      return;
    }

    const gen = ++this.refreshGeneration;

    try {
      const pageSize = this.getPageSize();
      const nonWorkingLoadedCount = this.loadedCommits.filter((c) => !c.isWorkingTree).length;
      const effectiveFilter: LogFilter = {
        ...this.filter,
        maxCount: loadMore ? pageSize : Math.max(pageSize, nonWorkingLoadedCount || pageSize),
        skip: loadMore ? nonWorkingLoadedCount : 0,
      };

      const stashShasSync =
        !this.filter.branches || this.filter.branches.length === 0
          ? readStashShasSync(repoPath)
          : [];

      const needsTrackingBranches = Boolean(
        !effectiveFilter.hideRemotes &&
          effectiveFilter.branches &&
          effectiveFilter.branches.length > 0,
      );

      let refs: { branches: BranchInfo[]; tags: TagInfo[] };
      let rawLog: { rawStdout: string; pageSize: number };
      let stashes: StashEntry[];

      if (needsTrackingBranches) {
        [refs, stashes] = await Promise.all([
          getRefs(this.executor, repoPath),
          getStashes(this.executor, repoPath),
        ]);
        if (gen !== this.refreshGeneration || this.activeRepoPath !== repoPath) {
          return;
        }
        rawLog = await getCommitLogRaw(
          this.executor,
          repoPath,
          effectiveFilter,
          stashShasSync,
          refs.branches,
        );
      } else {
        // Phase 1: Critical First Paint — run refs, commit log, and stashes in parallel
        [refs, rawLog, stashes] = await Promise.all([
          getRefs(this.executor, repoPath),
          getCommitLogRaw(this.executor, repoPath, effectiveFilter, stashShasSync),
          getStashes(this.executor, repoPath),
        ]);
      }

      if (gen !== this.refreshGeneration || this.activeRepoPath !== repoPath) {
        return;
      }

      const { branches, tags } = refs;
      const stashShaSet = new Set(stashes.map((s) => s.sha));
      const parsed = rawLog.rawStdout
        ? parseGitLogOutput(rawLog.rawStdout, branches, stashShaSet)
        : [];
      this.hasMoreCommits = parsed.length > rawLog.pageSize;
      const pageCommits = this.hasMoreCommits ? parsed.slice(0, rawLog.pageSize) : parsed;

      const currentBranchObj = branches.find((b) => b.current && !b.isRemote);
      let headSha = currentBranchObj?.sha ?? null;
      if (!headSha) {
        headSha = readFastHeadSummary(repoPath).headSha;
      }
      if (!headSha) {
        const headRes = await this.executor.exec(['rev-parse', '--verify', 'HEAD'], {
          cwd: repoPath,
          allowNonZeroExit: true,
          noOptionalLocks: true,
        });
        if (gen !== this.refreshGeneration || this.activeRepoPath !== repoPath) {
          return;
        }
        headSha = headRes.exitCode === 0 ? headRes.stdout.trim() : null;
      }

      const cached = this.repoStateCache.get(repoPath);
      const isTextFiltered = this.hasTextFilter();
      const cachedWtRow = !loadMore && !isTextFiltered ? cached?.commits.find((c) => c.isWorkingTree) : undefined;

      if (loadMore) {
        this.loadedCommits = [...this.loadedCommits, ...pageCommits];
      } else {
        this.loadedCommits = cachedWtRow ? [cachedWtRow, ...pageCommits] : [...pageCommits];
      }

      this.repos = this.repos.map((r) =>
        r.path === repoPath
          ? { ...r, currentBranch: currentBranchObj?.shortName ?? null, headSha }
          : r,
      );

      let workingTree = cached?.workingTree ?? { staged: 0, unstaged: 0, untracked: 0 };
      let submodules: SubmoduleInfo[] = cached?.submodules ?? [];
      let inProgress = getInProgressOperationSync(repoPath, cached?.inProgress.conflictedFiles ?? []);

      const buildState = (): RepositoryState => ({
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
        workingTree,
        inProgress,
        commits: this.loadedCommits,
        hasMoreCommits: this.hasMoreCommits,
        filter: this.filter,
      });

      const phase1State = buildState();
      if (!loadMore && this.isUnfiltered()) {
        this.repoStateCache.set(repoPath, phase1State);
      }

      this.postIfReady({ type: 'stateUpdate', state: phase1State });

      // Eagerly fetch CommitDetails in parallel with Phase 2 so Right Pane loads without round-trip delay
      const detailTargetSha =
        this.selectedSha && this.loadedCommits.some((c) => c.sha === this.selectedSha)
          ? this.selectedSha
          : this.loadedCommits[0]?.sha;

      if (detailTargetSha && detailTargetSha !== WORKING_TREE_SHA) {
        const cacheKey = this.getDetailsCacheKey(repoPath, detailTargetSha);
        const cachedDetails = this.detailsCache.get(cacheKey);
        if (cachedDetails) {
          this.postIfReady({ type: 'commitDetails', details: cachedDetails });
        } else {
          const preloaded = this.loadedCommits.find((c) => c.sha === detailTargetSha);
          void getCommitDetails(this.executor, repoPath, detailTargetSha, preloaded)
            .then((details) => {
              this.cacheDetails(repoPath, details);
              if (gen === this.refreshGeneration && this.activeRepoPath === repoPath) {
                this.postIfReady({ type: 'commitDetails', details });
              }
            })
            .catch(() => {
              // ignore background detail fetch failure
            });
        }
      }

      if (loadMore) {
        return;
      }

      // Phase 2: Non-blocking Background Hydration (working tree status + submodules)
      const hasGitmodules = fs.existsSync(path.join(repoPath, '.gitmodules'));
      const wtPromise = getWorkingTreeStatus(this.executor, repoPath);
      const subPromise = hasGitmodules
        ? getSubmodules(this.executor, repoPath)
        : Promise.resolve<SubmoduleInfo[]>([]);

      const wtTask = wtPromise.then((wtStatus) => {
        if (gen !== this.refreshGeneration || this.activeRepoPath !== repoPath) {
          return;
        }
        workingTree = wtStatus.summary;
        inProgress = getInProgressOperationSync(repoPath, wtStatus.conflictedFiles);

        const hasUncommitted =
          wtStatus.summary.staged + wtStatus.summary.unstaged + wtStatus.summary.untracked > 0;

        const baseCommits = this.loadedCommits.filter((c) => !c.isWorkingTree);
        if (hasUncommitted && !isTextFiltered) {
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
          this.loadedCommits = [wtCommit, ...baseCommits];
        } else {
          this.loadedCommits = baseCommits;
        }

        const updatedState = buildState();
        if (this.isUnfiltered()) {
          this.repoStateCache.set(repoPath, updatedState);
        }
        this.postIfReady({ type: 'stateUpdate', state: updatedState });

        if (this.selectedSha === WORKING_TREE_SHA && hasUncommitted) {
          this.postIfReady({
            type: 'commitDetails',
            details: {
              sha: WORKING_TREE_SHA,
              shortSha: 'WORKTREE',
              parents: ['HEAD'],
              authorName: 'Working Tree',
              authorEmail: '',
              authorDate: new Date().toISOString(),
              subject: 'Uncommitted Changes',
              body: '',
              files: wtStatus.files,
              isWorkingTree: true,
            },
          });
        }
      });

      const subTask = hasGitmodules
        ? subPromise.then(async (nextSubmodules) => {
            await wtTask.catch(() => {});
            if (gen !== this.refreshGeneration || this.activeRepoPath !== repoPath) {
              return;
            }
            submodules = nextSubmodules;
            const updatedState = buildState();
            if (this.isUnfiltered()) {
              this.repoStateCache.set(repoPath, updatedState);
            }
            this.postIfReady({ type: 'stateUpdate', state: updatedState });
          })
        : Promise.resolve();

      await Promise.all([wtTask, subTask]);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.outputChannel.appendLine(`[refresh error] ${message}`);
      this.postIfReady({ type: 'toast', level: 'error', message });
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
      case 'ready': {
        this.webviewReady = true;
        this.post({ type: 'fontSettings', settings: readFontSettings() });
        if (this.activeRepoPath) {
          const cached = this.repoStateCache.get(this.activeRepoPath);
          if (cached) {
            this.post({ type: 'stateUpdate', state: cached });
            const firstSha =
              (this.selectedSha && cached.commits.some((c) => c.sha === this.selectedSha)
                ? this.selectedSha
                : cached.commits[0]?.sha) ?? undefined;
            if (firstSha && firstSha !== WORKING_TREE_SHA) {
              const cachedDetails = this.detailsCache.get(
                this.getDetailsCacheKey(this.activeRepoPath, firstSha),
              );
              if (cachedDetails) {
                this.post({ type: 'commitDetails', details: cachedDetails });
              }
            }
          }
        }
        if (this.prewarmPromise) {
          await this.prewarmPromise;
          return;
        }
        if (Date.now() - this.lastPrewarmCompletedAt > 1500) {
          await this.refreshReposAndState();
        }
        return;
      }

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
        void this.lastRepoStore.saveLastRepo(nextRepoPath);
        void this.watcher.watchRepository(nextRepoPath);

        const cached = this.repoStateCache.get(nextRepoPath);
        if (cached) {
          this.loadedCommits = cached.commits;
          this.post({ type: 'stateUpdate', state: cached });
          const firstSha = cached.commits[0]?.sha;
          if (firstSha && firstSha !== WORKING_TREE_SHA) {
            const cachedDetails = this.detailsCache.get(this.getDetailsCacheKey(nextRepoPath, firstSha));
            if (cachedDetails) {
              this.post({ type: 'commitDetails', details: cachedDetails });
            }
          }
        }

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

      case 'selectCommit': {
        if (!this.activeRepoPath) {
          return;
        }
        const repoPath = this.activeRepoPath;
        this.selectedSha = msg.sha;
        if (msg.sha !== WORKING_TREE_SHA) {
          const cached = this.detailsCache.get(this.getDetailsCacheKey(repoPath, msg.sha));
          if (cached) {
            this.post({ type: 'commitDetails', details: cached });
            return;
          }
        }
        try {
          const preloaded = this.loadedCommits.find((c) => c.sha === msg.sha);
          const details = await getCommitDetails(this.executor, repoPath, msg.sha, preloaded);
          this.cacheDetails(repoPath, details);
          if (this.activeRepoPath === repoPath && this.selectedSha === msg.sha) {
            this.post({ type: 'commitDetails', details });
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          this.post({ type: 'toast', level: 'error', message });
        }
        return;
      }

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
