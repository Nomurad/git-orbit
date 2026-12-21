import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { pruneMissingBranchRefs } from '../../shared/branchSelection';
import {
  resolveCommitCheckoutPlan,
  type CommitCheckoutCandidate,
} from '../../shared/commitCheckout';
import { resolveLocale, t } from '../../shared/i18n';
import {
  formatEditorTabTitle,
  parsePersistedOrbitState,
  sanitizeLogFilter,
  type OrbitPersistedState,
} from '../../shared/orbitSessionState';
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
  getCommitComparison,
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
  gitCheckoutDetached,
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
  gitSwitchBranch,
  gitSwitchTrackRemote,
} from '../git/operations';
import { readFastHeadSummary } from '../git/repoScanner';
import { RepoWatcher } from '../git/repoWatcher';
import { discoverWorkspaceRepos } from '../git/vscodeGitBridge';
import {
  openCommitComparisonFileDiff,
  openCommitFileDiff,
  openConflictedFileInMergeEditor,
} from './gitContentProvider';
import { RebasePanelManager } from './rebasePanelProvider';
import { buildWebviewHtml, readFontSettings } from './webviewHtml';

const MAX_DETAILS_CACHE = 100;

interface OrbitSession {
  kind: 'panel' | 'editor';
  webview?: vscode.Webview;
  panel?: vscode.WebviewPanel;
  webviewReady: boolean;
  activeRepoPath?: string;
  filter: LogFilter;
  loadedCommits: GitCommit[];
  hasMoreCommits: boolean;
  selectedSha?: string;
  comparePair?: { baseSha: string; targetSha: string };
  refreshGeneration: number;
  disposed: boolean;
}

function createEmptySession(
  kind: 'panel' | 'editor',
  initialState?: OrbitPersistedState,
): OrbitSession {
  return {
    kind,
    webviewReady: false,
    activeRepoPath: initialState?.activeRepoPath,
    filter: sanitizeLogFilter(initialState?.filter),
    loadedCommits: [],
    hasMoreCommits: false,
    selectedSha: initialState?.selectedSha,
    refreshGeneration: 0,
    disposed: false,
  };
}

export class OrbitViewProvider
  implements vscode.WebviewViewProvider, vscode.WebviewPanelSerializer, vscode.Disposable
{
  public static readonly viewType = 'gitOrbit.panelView';
  public static readonly editorViewType = 'gitOrbit.editorPanel';

  private readonly panelSession: OrbitSession = createEmptySession('panel');
  private readonly editorSessions = new Set<OrbitSession>();
  private lastFocusedSession?: OrbitSession;

  private repos: RepoInfo[] = [];
  private repoDiscoveryPromise?: Promise<RepoInfo[]>;
  private prewarmPromise?: Promise<void>;
  private lastPrewarmCompletedAt = 0;

  private readonly repoStateCache = new Map<string, RepositoryState>();
  private readonly detailsCache = new Map<string, CommitDetails>();
  private readonly watchers = new Map<string, RepoWatcher>();
  private readonly mutatingRepoCounts = new Map<string, number>();

  private readonly rebasePanelManager: RebasePanelManager;
  private readonly lastRepoStore: LastRepoStore;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly executor: GitExecutor,
    private readonly outputChannel: vscode.OutputChannel,
    workspaceState?: MementoLike,
  ) {
    this.lastRepoStore = new LastRepoStore(workspaceState);
    this.rebasePanelManager = new RebasePanelManager(
      this.extensionUri,
      this.executor,
      async (repoPath) => {
        await this.refreshSessionsForRepo(repoPath);
      },
    );
  }

  private getSessionIconPath(): { light: vscode.Uri; dark: vscode.Uri } {
    return {
      light: vscode.Uri.joinPath(this.extensionUri, 'resources', 'orbit-icon-light.svg'),
      dark: vscode.Uri.joinPath(this.extensionUri, 'resources', 'orbit-icon-dark.svg'),
    };
  }

  private getAllLiveSessions(): OrbitSession[] {
    const sessions: OrbitSession[] = [];
    if (!this.panelSession.disposed) {
      sessions.push(this.panelSession);
    }
    for (const session of this.editorSessions) {
      if (!session.disposed) {
        sessions.push(session);
      }
    }
    return sessions;
  }

  private getActiveSessionsForRepo(repoPath: string): OrbitSession[] {
    return this.getAllLiveSessions().filter((s) => s.activeRepoPath === repoPath);
  }

  private getTargetSession(): OrbitSession {
    for (const session of this.editorSessions) {
      if (!session.disposed && session.panel?.active) {
        return session;
      }
    }
    if (this.lastFocusedSession && !this.lastFocusedSession.disposed) {
      return this.lastFocusedSession;
    }
    return this.panelSession;
  }

  private updateEditorPanelTitle(session: OrbitSession): void {
    if (session.kind !== 'editor' || !session.panel || session.disposed) {
      return;
    }
    const repo = this.repos.find((r) => r.path === session.activeRepoPath);
    session.panel.title = formatEditorTabTitle(repo?.name);
  }

  private isRepoMutating(repoPath: string): boolean {
    return (this.mutatingRepoCounts.get(repoPath) ?? 0) > 0;
  }

  private syncRepoWatchers(): void {
    const neededRepos = new Set<string>();
    for (const session of this.getAllLiveSessions()) {
      if (session.activeRepoPath) {
        neededRepos.add(session.activeRepoPath);
      }
    }

    for (const [watchedPath, watcher] of this.watchers) {
      if (!neededRepos.has(watchedPath)) {
        watcher.dispose();
        this.watchers.delete(watchedPath);
      }
    }

    for (const repoPath of neededRepos) {
      if (!this.watchers.has(repoPath)) {
        const watcher = new RepoWatcher(this.executor, () => {
          if (!this.isRepoMutating(repoPath)) {
            void this.refreshSessionsForRepo(repoPath);
          }
        });
        this.watchers.set(repoPath, watcher);
        void watcher.watchRepository(repoPath);
      }
    }
  }

  private async discoverRepos(force = false): Promise<RepoInfo[]> {
    if (!force && this.repos.length > 0) {
      return this.repos;
    }
    if (this.repoDiscoveryPromise) {
      return this.repoDiscoveryPromise;
    }

    const task = (async () => {
      try {
        const discovered = await discoverWorkspaceRepos(this.executor);
        this.repos = discovered;
        return discovered;
      } finally {
        this.repoDiscoveryPromise = undefined;
      }
    })();

    this.repoDiscoveryPromise = task;
    return task;
  }

  resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken,
  ): void {
    this.panelSession.webview = webviewView.webview;
    this.panelSession.webviewReady = false;
    this.lastFocusedSession = this.panelSession;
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
      this.lastFocusedSession = this.panelSession;
      void this.handleMessage(this.panelSession, msg);
    });

    webviewView.onDidChangeVisibility(() => {
      if (webviewView.visible) {
        this.lastFocusedSession = this.panelSession;
      }
    });

    webviewView.onDidDispose(() => {
      if (this.panelSession.webview === webviewView.webview) {
        this.panelSession.webview = undefined;
        this.panelSession.webviewReady = false;
      }
      if (this.lastFocusedSession === this.panelSession) {
        this.lastFocusedSession = undefined;
      }
    });

    // Warm state immediately in parallel while Webview JS boots
    if (!this.prewarmPromise && Date.now() - this.lastPrewarmCompletedAt > 1500) {
      void this.prewarm();
    }
  }

  /**
   * Opens a new independent Git Orbit WebviewPanel in the editor area.
   */
  openInEditor(initialState?: OrbitPersistedState): void {
    const preferred = this.getTargetSession();
    const activeRepoPath =
      initialState?.activeRepoPath ?? preferred.activeRepoPath ?? this.panelSession.activeRepoPath;
    const initialRepo = this.repos.find((r) => r.path === activeRepoPath);

    const panel = vscode.window.createWebviewPanel(
      OrbitViewProvider.editorViewType,
      formatEditorTabTitle(initialRepo?.name),
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'dist')],
      },
    );

    this.attachEditorPanel(panel, {
      activeRepoPath,
      filter: sanitizeLogFilter(initialState?.filter),
      selectedSha: initialState?.selectedSha,
    });
  }

  /**
   * Restores a Git Orbit editor tab across VS Code restarts.
   */
  async deserializeWebviewPanel(webviewPanel: vscode.WebviewPanel, state: unknown): Promise<void> {
    const parsed = parsePersistedOrbitState(state);
    this.attachEditorPanel(webviewPanel, parsed);
  }

  private attachEditorPanel(panel: vscode.WebviewPanel, initialState: OrbitPersistedState): void {
    const locale = resolveLocale(vscode.env.language);
    panel.iconPath = this.getSessionIconPath();
    panel.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'dist')],
    };

    const session = createEmptySession('editor', initialState);
    session.panel = panel;
    session.webview = panel.webview;

    this.editorSessions.add(session);
    this.lastFocusedSession = session;
    this.updateEditorPanelTitle(session);

    panel.webview.html = buildWebviewHtml(
      panel.webview,
      this.extensionUri,
      'editor',
      locale,
      readFontSettings(),
    );

    panel.webview.onDidReceiveMessage((msg: WebviewToExtensionMessage) => {
      this.lastFocusedSession = session;
      void this.handleMessage(session, msg);
    });

    panel.onDidChangeViewState((e) => {
      if (e.webviewPanel.active) {
        this.lastFocusedSession = session;
      }
    });

    panel.onDidDispose(() => {
      session.disposed = true;
      session.webviewReady = false;
      session.webview = undefined;
      session.panel = undefined;
      this.editorSessions.delete(session);
      if (this.lastFocusedSession === session) {
        this.lastFocusedSession = undefined;
      }
      this.syncRepoWatchers();
    });

    if (this.repos.length === 0) {
      void this.discoverRepos().catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        this.outputChannel.appendLine(`[editor repo discovery error] ${message}`);
      });
    }
  }

  async prewarm(): Promise<void> {
    if (this.prewarmPromise) {
      return this.prewarmPromise;
    }

    const task = (async () => {
      try {
        await this.discoverRepos(true);
        const activeRepo = await this.ensureSessionActiveRepo(this.panelSession);
        if (!activeRepo) {
          this.postToSessionIfReady(this.panelSession, { type: 'noRepo' });
          return;
        }
        await this.refreshSessionState(this.panelSession);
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

  private async ensureSessionActiveRepo(session: OrbitSession): Promise<string | undefined> {
    if (this.repos.length === 0) {
      session.activeRepoPath = undefined;
      this.updateEditorPanelTitle(session);
      this.syncRepoWatchers();
      return undefined;
    }

    const existingMatch = findMatchingRepo(this.repos, session.activeRepoPath);
    if (existingMatch) {
      session.activeRepoPath = existingMatch;
      this.updateEditorPanelTitle(session);
      this.syncRepoWatchers();
      return existingMatch;
    }

    const resolved = this.lastRepoStore.resolveInitialRepo(this.repos);
    if (!resolved) {
      session.activeRepoPath = undefined;
      this.updateEditorPanelTitle(session);
      this.syncRepoWatchers();
      return undefined;
    }

    const previousRepo = session.activeRepoPath;
    session.activeRepoPath = resolved;
    if (previousRepo !== resolved) {
      session.loadedCommits = [];
      session.selectedSha = undefined;
      session.comparePair = undefined;
      session.filter = {};
    }
    void this.lastRepoStore.saveLastRepo(resolved);
    this.updateEditorPanelTitle(session);
    this.syncRepoWatchers();
    return resolved;
  }

  async refreshReposAndState(): Promise<void> {
    await this.discoverRepos(true);

    const targets = this.getAllLiveSessions().filter(
      (s) => s.kind === 'editor' || s.webview !== undefined || this.editorSessions.size === 0,
    );

    await Promise.all(
      targets.map(async (session) => {
        const activeRepo = await this.ensureSessionActiveRepo(session);
        if (!activeRepo) {
          this.postToSessionIfReady(session, { type: 'noRepo' });
          return;
        }
        await this.refreshSessionState(session);
      }),
    );
  }

  private async refreshSessionsForRepo(repoPath: string): Promise<void> {
    const targets = this.getActiveSessionsForRepo(repoPath).filter(
      (s) => s.kind === 'editor' || s.webview !== undefined || this.repoStateCache.has(repoPath),
    );
    await Promise.all(targets.map((session) => this.refreshSessionState(session)));
  }

  async triggerFetchCommand(): Promise<void> {
    const target = this.getTargetSession();
    if (!target.activeRepoPath) {
      await this.discoverRepos();
      await this.ensureSessionActiveRepo(target);
    }
    if (!target.activeRepoPath) {
      return;
    }
    await this.runGitOperation(target, 'Fetch', async (repo) => {
      await gitFetch(this.executor, repo, { prune: false });
    });
  }

  private postToSession(session: OrbitSession, msg: ExtensionToWebviewMessage): void {
    if (!session.disposed && session.webview) {
      void session.webview.postMessage(msg);
    }
  }

  private postToSessionIfReady(session: OrbitSession, msg: ExtensionToWebviewMessage): void {
    if (!session.disposed && session.webview && session.webviewReady) {
      void session.webview.postMessage(msg);
    }
  }

  /**
   * Reads the latest font configuration and syncs it to active Webviews.
   */
  syncFontSettings(): void {
    const settings = readFontSettings();
    for (const session of this.getAllLiveSessions()) {
      this.postToSessionIfReady(session, { type: 'fontSettings', settings });
    }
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

  private hasSessionTextFilter(session: OrbitSession): boolean {
    return Boolean(
      session.filter.search?.trim() ||
        session.filter.author?.trim() ||
        session.filter.filePath?.trim(),
    );
  }

  private isSessionUnfiltered(session: OrbitSession): boolean {
    return Boolean(
      !this.hasSessionTextFilter(session) &&
        !session.filter.hideRemotes &&
        (!session.filter.branches || session.filter.branches.length === 0),
    );
  }

  private pushCachedSessionState(session: OrbitSession, repoPath: string): boolean {
    if (!this.isSessionUnfiltered(session)) {
      return false;
    }
    const cached = this.repoStateCache.get(repoPath);
    if (!cached) {
      return false;
    }

    session.loadedCommits = cached.commits;
    session.hasMoreCommits = cached.hasMoreCommits;
    this.postToSession(session, {
      type: 'stateUpdate',
      state: { ...cached, repos: this.repos },
    });

    const targetSha =
      (session.selectedSha && cached.commits.some((c) => c.sha === session.selectedSha)
        ? session.selectedSha
        : cached.commits[0]?.sha) ?? undefined;

    if (targetSha && targetSha !== WORKING_TREE_SHA) {
      const cachedDetails = this.detailsCache.get(this.getDetailsCacheKey(repoPath, targetSha));
      if (cachedDetails) {
        this.postToSession(session, { type: 'commitDetails', details: cachedDetails });
      }
    }
    return true;
  }

  private async refreshSessionState(session: OrbitSession, loadMore = false): Promise<void> {
    if (session.disposed) {
      return;
    }
    if (this.repos.length === 0) {
      await this.discoverRepos();
    }
    const repoPath = await this.ensureSessionActiveRepo(session);
    if (!repoPath) {
      this.postToSessionIfReady(session, { type: 'noRepo' });
      return;
    }

    const gen = ++session.refreshGeneration;

    try {
      const pageSize = this.getPageSize();
      const nonWorkingLoadedCount = session.loadedCommits.filter((c) => !c.isWorkingTree).length;
      const effectiveFilter: LogFilter = {
        ...session.filter,
        maxCount: loadMore ? pageSize : Math.max(pageSize, nonWorkingLoadedCount || pageSize),
        skip: loadMore ? nonWorkingLoadedCount : 0,
      };

      let stashShasSync =
        !session.filter.branches || session.filter.branches.length === 0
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
        if (session.disposed || gen !== session.refreshGeneration || session.activeRepoPath !== repoPath) {
          return;
        }
        if (effectiveFilter.branches && effectiveFilter.branches.length > 0) {
          const pruned = pruneMissingBranchRefs(effectiveFilter.branches, refs.branches, refs.tags);
          if (pruned.length !== effectiveFilter.branches.length) {
            const nextBranches = pruned.length > 0 ? pruned : undefined;
            session.filter = { ...session.filter, branches: nextBranches };
            effectiveFilter.branches = nextBranches;
            if (!nextBranches) {
              stashShasSync = readStashShasSync(repoPath);
            }
          }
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
        if (session.disposed || gen !== session.refreshGeneration || session.activeRepoPath !== repoPath) {
          return;
        }
        if (effectiveFilter.branches && effectiveFilter.branches.length > 0) {
          const pruned = pruneMissingBranchRefs(effectiveFilter.branches, refs.branches, refs.tags);
          if (pruned.length !== effectiveFilter.branches.length) {
            const nextBranches = pruned.length > 0 ? pruned : undefined;
            session.filter = { ...session.filter, branches: nextBranches };
            effectiveFilter.branches = nextBranches;
            if (!nextBranches) {
              stashShasSync = readStashShasSync(repoPath);
            }
            rawLog = await getCommitLogRaw(
              this.executor,
              repoPath,
              effectiveFilter,
              stashShasSync,
              refs.branches,
            );
          }
        }
      }

      if (session.disposed || gen !== session.refreshGeneration || session.activeRepoPath !== repoPath) {
        return;
      }

      const { branches, tags } = refs;
      const stashShaSet = new Set(stashes.map((s) => s.sha));
      const parsed = rawLog.rawStdout
        ? parseGitLogOutput(rawLog.rawStdout, branches, stashShaSet)
        : [];
      session.hasMoreCommits = parsed.length > rawLog.pageSize;
      const pageCommits = session.hasMoreCommits ? parsed.slice(0, rawLog.pageSize) : parsed;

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
        if (session.disposed || gen !== session.refreshGeneration || session.activeRepoPath !== repoPath) {
          return;
        }
        headSha = headRes.exitCode === 0 ? headRes.stdout.trim() : null;
      }

      const cached = this.repoStateCache.get(repoPath);
      const isTextFiltered = this.hasSessionTextFilter(session);
      const cachedWtRow =
        !loadMore && !isTextFiltered ? cached?.commits.find((c) => c.isWorkingTree) : undefined;

      if (loadMore) {
        session.loadedCommits = [...session.loadedCommits, ...pageCommits];
      } else {
        session.loadedCommits = cachedWtRow ? [cachedWtRow, ...pageCommits] : [...pageCommits];
      }

      this.repos = this.repos.map((r) =>
        r.path === repoPath
          ? { ...r, currentBranch: currentBranchObj?.shortName ?? null, headSha }
          : r,
      );
      this.updateEditorPanelTitle(session);

      const recursiveSubmodules = vscode.workspace
        .getConfiguration('gitOrbit')
        .get<boolean>('submodule.recursive', false);
      const activeRepoInfo = this.repos.find((r) => r.path === repoPath);
      const shouldScanSubmodules =
        fs.existsSync(path.join(repoPath, '.gitmodules')) &&
        (recursiveSubmodules || !activeRepoInfo?.isSubmodule);

      let workingTree = cached?.workingTree ?? { staged: 0, unstaged: 0, untracked: 0 };
      let submodules: SubmoduleInfo[] = shouldScanSubmodules ? (cached?.submodules ?? []) : [];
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
        commits: session.loadedCommits,
        hasMoreCommits: session.hasMoreCommits,
        filter: session.filter,
      });

      const phase1State = buildState();
      if (!loadMore && this.isSessionUnfiltered(session)) {
        this.repoStateCache.set(repoPath, phase1State);
      }

      this.postToSessionIfReady(session, { type: 'stateUpdate', state: phase1State });

      // Eagerly fetch CommitDetails in parallel with Phase 2 so Right Pane loads without round-trip delay
      const detailTargetSha =
        session.selectedSha && session.loadedCommits.some((c) => c.sha === session.selectedSha)
          ? session.selectedSha
          : session.loadedCommits[0]?.sha;

      if (detailTargetSha && detailTargetSha !== WORKING_TREE_SHA) {
        const cacheKey = this.getDetailsCacheKey(repoPath, detailTargetSha);
        const cachedDetails = this.detailsCache.get(cacheKey);
        if (cachedDetails) {
          this.postToSessionIfReady(session, { type: 'commitDetails', details: cachedDetails });
        } else {
          const preloaded = session.loadedCommits.find((c) => c.sha === detailTargetSha);
          void getCommitDetails(this.executor, repoPath, detailTargetSha, preloaded)
            .then((details) => {
              this.cacheDetails(repoPath, details);
              if (
                !session.disposed &&
                gen === session.refreshGeneration &&
                session.activeRepoPath === repoPath
              ) {
                this.postToSessionIfReady(session, { type: 'commitDetails', details });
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
      const wtPromise = getWorkingTreeStatus(this.executor, repoPath);
      const subPromise = shouldScanSubmodules
        ? getSubmodules(this.executor, repoPath)
        : Promise.resolve<SubmoduleInfo[]>([]);

      const wtTask = wtPromise.then((wtStatus) => {
        if (session.disposed || gen !== session.refreshGeneration || session.activeRepoPath !== repoPath) {
          return;
        }
        workingTree = wtStatus.summary;
        inProgress = getInProgressOperationSync(repoPath, wtStatus.conflictedFiles);

        const hasUncommitted =
          wtStatus.summary.staged + wtStatus.summary.unstaged + wtStatus.summary.untracked > 0;

        const baseCommits = session.loadedCommits.filter((c) => !c.isWorkingTree);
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
          session.loadedCommits = [wtCommit, ...baseCommits];
        } else {
          session.loadedCommits = baseCommits;
        }

        const updatedState = buildState();
        if (this.isSessionUnfiltered(session)) {
          this.repoStateCache.set(repoPath, updatedState);
        }
        this.postToSessionIfReady(session, { type: 'stateUpdate', state: updatedState });

        if (session.selectedSha === WORKING_TREE_SHA && hasUncommitted) {
          this.postToSessionIfReady(session, {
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

        const pair = session.comparePair;
        if (
          pair &&
          (pair.baseSha === WORKING_TREE_SHA || pair.targetSha === WORKING_TREE_SHA)
        ) {
          const preloadedBase = session.loadedCommits.find((c) => c.sha === pair.baseSha);
          const preloadedTarget = session.loadedCommits.find((c) => c.sha === pair.targetSha);
          void getCommitComparison(
            this.executor,
            repoPath,
            pair.baseSha,
            pair.targetSha,
            preloadedBase,
            preloadedTarget,
          )
            .then((comparison) => {
              if (
                !session.disposed &&
                gen === session.refreshGeneration &&
                session.activeRepoPath === repoPath &&
                session.comparePair?.baseSha === pair.baseSha &&
                session.comparePair?.targetSha === pair.targetSha
              ) {
                this.postToSessionIfReady(session, { type: 'commitComparison', comparison });
              }
            })
            .catch(() => {
              // ignore background compare refresh failure
            });
        }
      });

      const subTask = shouldScanSubmodules
        ? subPromise.then(async (nextSubmodules) => {
            await wtTask.catch(() => {});
            if (
              session.disposed ||
              gen !== session.refreshGeneration ||
              session.activeRepoPath !== repoPath
            ) {
              return;
            }
            submodules = nextSubmodules;
            const updatedState = buildState();
            if (this.isSessionUnfiltered(session)) {
              this.repoStateCache.set(repoPath, updatedState);
            }
            this.postToSessionIfReady(session, { type: 'stateUpdate', state: updatedState });
          })
        : Promise.resolve();

      await Promise.all([wtTask, subTask]);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.outputChannel.appendLine(`[refresh error] ${message}`);
      this.postToSessionIfReady(session, { type: 'toast', level: 'error', message });
    }
  }

  private beginRepoMutation(repoPath: string, label: string): void {
    const current = this.mutatingRepoCounts.get(repoPath) ?? 0;
    this.mutatingRepoCounts.set(repoPath, current + 1);
    for (const target of this.getActiveSessionsForRepo(repoPath)) {
      this.postToSession(target, { type: 'loading', busy: true, label });
    }
  }

  private endRepoMutation(repoPath: string): void {
    const next = (this.mutatingRepoCounts.get(repoPath) ?? 1) - 1;
    if (next <= 0) {
      this.mutatingRepoCounts.delete(repoPath);
    } else {
      this.mutatingRepoCounts.set(repoPath, next);
    }
    for (const target of this.getActiveSessionsForRepo(repoPath)) {
      this.postToSession(target, { type: 'loading', busy: false });
    }
  }

  private async runGitOperation(
    session: OrbitSession,
    label: string,
    fn: (repoPath: string) => Promise<void>,
  ): Promise<void> {
    if (!session.activeRepoPath) {
      return;
    }
    const repoPath = session.activeRepoPath;
    this.beginRepoMutation(repoPath, label);
    try {
      await fn(repoPath);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.outputChannel.appendLine(`[${label} failed] ${message}`);
      void vscode.window.showErrorMessage(`Git Orbit (${label}): ${message}`);
    } finally {
      this.endRepoMutation(repoPath);
      await this.refreshSessionsForRepo(repoPath);
    }
  }

  private async handleMessage(session: OrbitSession, msg: WebviewToExtensionMessage): Promise<void> {
    if (session.disposed) {
      return;
    }
    const locale = resolveLocale(vscode.env.language);
    const dict = t(locale);

    switch (msg.type) {
      case 'ready': {
        session.webviewReady = true;
        this.postToSession(session, { type: 'fontSettings', settings: readFontSettings() });

        if (session === this.panelSession && this.prewarmPromise) {
          await this.prewarmPromise;
          if (!session.disposed && session.activeRepoPath) {
            this.pushCachedSessionState(session, session.activeRepoPath);
          }
          return;
        }

        await this.discoverRepos();
        const activeRepo = await this.ensureSessionActiveRepo(session);
        if (!activeRepo) {
          this.postToSession(session, { type: 'noRepo' });
          return;
        }

        const pushedCache = this.pushCachedSessionState(session, activeRepo);
        if (
          session === this.panelSession &&
          pushedCache &&
          Date.now() - this.lastPrewarmCompletedAt <= 1500
        ) {
          return;
        }

        await this.refreshSessionState(session);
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
        session.activeRepoPath = nextRepoPath;
        session.loadedCommits = [];
        session.selectedSha = undefined;
        session.comparePair = undefined;
        session.filter = {};
        void this.lastRepoStore.saveLastRepo(nextRepoPath);
        this.updateEditorPanelTitle(session);
        this.syncRepoWatchers();

        this.pushCachedSessionState(session, nextRepoPath);
        await this.refreshSessionState(session);
        return;
      }

      case 'setFilter':
        session.filter = sanitizeLogFilter(msg.filter);
        session.loadedCommits = [];
        await this.refreshSessionState(session);
        return;

      case 'loadMoreCommits':
        await this.refreshSessionState(session, true);
        return;

      case 'selectCommit': {
        if (!session.activeRepoPath) {
          return;
        }
        const repoPath = session.activeRepoPath;
        session.selectedSha = msg.sha;
        session.comparePair = undefined;
        if (msg.sha !== WORKING_TREE_SHA) {
          const cached = this.detailsCache.get(this.getDetailsCacheKey(repoPath, msg.sha));
          if (cached) {
            this.postToSession(session, { type: 'commitDetails', details: cached });
            return;
          }
        }
        try {
          const preloaded = session.loadedCommits.find((c) => c.sha === msg.sha);
          const details = await getCommitDetails(this.executor, repoPath, msg.sha, preloaded);
          this.cacheDetails(repoPath, details);
          if (!session.disposed && session.activeRepoPath === repoPath && session.selectedSha === msg.sha) {
            this.postToSession(session, { type: 'commitDetails', details });
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          this.postToSession(session, { type: 'toast', level: 'error', message });
        }
        return;
      }

      case 'compareCommits': {
        if (!session.activeRepoPath) {
          return;
        }
        const repoPath = session.activeRepoPath;
        session.comparePair = { baseSha: msg.baseSha, targetSha: msg.targetSha };
        try {
          const preloadedBase = session.loadedCommits.find((c) => c.sha === msg.baseSha);
          const preloadedTarget = session.loadedCommits.find((c) => c.sha === msg.targetSha);
          const comparison = await getCommitComparison(
            this.executor,
            repoPath,
            msg.baseSha,
            msg.targetSha,
            preloadedBase,
            preloadedTarget,
          );
          if (
            !session.disposed &&
            session.activeRepoPath === repoPath &&
            session.comparePair?.baseSha === msg.baseSha &&
            session.comparePair?.targetSha === msg.targetSha
          ) {
            this.postToSession(session, { type: 'commitComparison', comparison });
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          this.postToSession(session, { type: 'toast', level: 'error', message });
        }
        return;
      }

      case 'clearComparison':
        session.comparePair = undefined;
        this.postToSession(session, { type: 'commitComparison', comparison: null });
        return;

      case 'openDiff':
        if (!session.activeRepoPath) {
          return;
        }
        await openCommitFileDiff(this.executor, session.activeRepoPath, msg.sha, msg.file);
        return;

      case 'openCompareDiff':
        if (!session.activeRepoPath) {
          return;
        }
        await openCommitComparisonFileDiff(
          session.activeRepoPath,
          msg.baseSha,
          msg.targetSha,
          msg.file,
        );
        return;

      case 'openConflictFile':
        if (!session.activeRepoPath) {
          return;
        }
        await openConflictedFileInMergeEditor(session.activeRepoPath, msg.filePath);
        return;

      case 'fetch':
        await this.runGitOperation(session, 'Fetch', (repo) =>
          gitFetch(this.executor, repo, { prune: msg.prune, remote: msg.remote }),
        );
        return;

      case 'pull':
        await this.runGitOperation(session, msg.rebase ? 'Pull --rebase' : 'Pull', (repo) =>
          gitPull(this.executor, repo, { rebase: msg.rebase }),
        );
        return;

      case 'push': {
        if (!session.activeRepoPath) {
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
        const branches = await getBranches(this.executor, session.activeRepoPath);
        const current = branches.find((b) => b.current && !b.isRemote);
        const needsUpstream = Boolean(current && !current.upstream);
        await this.runGitOperation(session, 'Push', (repo) =>
          gitPush(this.executor, repo, {
            forceWithLease: msg.forceWithLease,
            setUpstream: msg.setUpstream || needsUpstream,
            branchName: current?.shortName,
          }),
        );
        return;
      }

      case 'checkout':
        await this.runGitOperation(session, `Checkout ${msg.target}`, (repo) =>
          gitCheckout(this.executor, repo, msg.target),
        );
        return;

      case 'checkoutCommit': {
        if (!session.activeRepoPath) {
          return;
        }
        const repoPath = session.activeRepoPath;
        let branches: BranchInfo[];
        let headSha: string | null;
        try {
          branches = await getBranches(this.executor, repoPath);
          headSha =
            branches.find((b) => b.current && !b.isRemote)?.sha ??
            readFastHeadSummary(repoPath).headSha;
          if (!headSha) {
            const headRes = await this.executor.exec(['rev-parse', '--verify', 'HEAD'], {
              cwd: repoPath,
              allowNonZeroExit: true,
              noOptionalLocks: true,
            });
            headSha = headRes.exitCode === 0 ? headRes.stdout.trim() : null;
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          this.outputChannel.appendLine(`[checkoutCommit failed] ${message}`);
          void vscode.window.showErrorMessage(`Git Orbit (Checkout): ${message}`);
          return;
        }
        if (session.disposed || session.activeRepoPath !== repoPath) {
          return;
        }

        const shortSha = msg.sha.slice(0, 7);
        const plan = resolveCommitCheckoutPlan(msg.sha, branches, headSha);

        switch (plan.kind) {
          case 'switch-local':
            if (plan.alreadyCurrent) {
              return;
            }
            await this.runGitOperation(session, `Checkout ${plan.branch.shortName}`, (repo) =>
              gitSwitchBranch(this.executor, repo, plan.branch.shortName),
            );
            return;
          case 'track-remote':
            await this.runGitOperation(session, `Checkout ${plan.localName}`, (repo) =>
              gitSwitchTrackRemote(this.executor, repo, plan.branch.name, plan.localName),
            );
            return;
          case 'detached':
            if (plan.alreadyDetachedAtCommit) {
              return;
            }
            await this.runGitOperation(session, `Checkout (Detached) ${shortSha}`, (repo) =>
              gitCheckoutDetached(this.executor, repo, plan.sha),
            );
            return;
          case 'select-branch': {
            type CheckoutPickItem = vscode.QuickPickItem & {
              choice?: CommitCheckoutCandidate | { kind: 'detached'; sha: string };
            };
            const pickItems: CheckoutPickItem[] = plan.candidates.map((candidate) => {
              if (candidate.kind === 'local') {
                const descParts: string[] = [];
                if (candidate.branch.current) {
                  descParts.push(dict.quickPickCurrentBranch);
                }
                if (candidate.branch.upstream) {
                  descParts.push(candidate.branch.upstream);
                }
                return {
                  label: `$(git-branch) ${candidate.branch.shortName}`,
                  description:
                    descParts.length > 0 ? descParts.join(' · ') : dict.quickPickLocalBranch,
                  choice: candidate,
                };
              }
              return {
                label: `$(cloud) ${candidate.branch.shortName}`,
                description: dict.quickPickTrackRemoteDesc(candidate.localName),
                choice: candidate,
              };
            });
            pickItems.push(
              { label: '', kind: vscode.QuickPickItemKind.Separator },
              {
                label: `$(git-commit) ${dict.quickPickDetachedLabel(shortSha)}`,
                description: plan.alreadyDetachedAtCommit
                  ? dict.quickPickAlreadyDetachedDesc
                  : dict.quickPickDetachedDesc,
                choice: { kind: 'detached', sha: plan.sha },
              },
            );

            const picked = await vscode.window.showQuickPick(pickItems, {
              placeHolder: dict.quickPickCheckoutPlaceholder(shortSha),
              matchOnDescription: true,
            });
            const choice = picked?.choice;
            if (!choice || session.disposed || session.activeRepoPath !== repoPath) {
              return;
            }

            if (choice.kind === 'local') {
              if (choice.branch.current) {
                return;
              }
              await this.runGitOperation(
                session,
                `Checkout ${choice.branch.shortName}`,
                (repo) => gitSwitchBranch(this.executor, repo, choice.branch.shortName),
              );
            } else if (choice.kind === 'remote') {
              await this.runGitOperation(session, `Checkout ${choice.localName}`, (repo) =>
                gitSwitchTrackRemote(this.executor, repo, choice.branch.name, choice.localName),
              );
            } else if (!plan.alreadyDetachedAtCommit) {
              await this.runGitOperation(session, `Checkout (Detached) ${shortSha}`, (repo) =>
                gitCheckoutDetached(this.executor, repo, choice.sha),
              );
            }
            return;
          }
        }
      }

      case 'createBranch': {
        const name = await vscode.window.showInputBox({
          prompt: dict.promptNewBranch,
          placeHolder: 'feature/my-branch',
        });
        if (!name?.trim()) {
          return;
        }
        await this.runGitOperation(session, `Create Branch ${name.trim()}`, (repo) =>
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
        if (!session.activeRepoPath) {
          return;
        }
        const repo = session.activeRepoPath;
        this.beginRepoMutation(repo, `Delete ${display}`);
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
          this.endRepoMutation(repo);
          await this.refreshSessionsForRepo(repo);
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
        await this.runGitOperation(session, `Rename ${cleanOld} → ${newName.trim()}`, (repo) =>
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
        await this.runGitOperation(session, `Create Tag ${tagName.trim()}`, (repo) =>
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
        await this.runGitOperation(session, `Delete Tag ${msg.name}`, (repo) =>
          gitDeleteTag(this.executor, repo, msg.name),
        );
        return;
      }

      case 'merge':
        await this.runGitOperation(session, `Merge ${msg.target}`, (repo) =>
          gitMerge(this.executor, repo, msg.target, msg.mode ?? 'default'),
        );
        return;

      case 'rebase':
        await this.runGitOperation(session, `Rebase onto ${msg.onto}`, (repo) =>
          gitRebase(this.executor, repo, msg.onto),
        );
        return;

      case 'openInteractiveRebase': {
        if (!session.activeRepoPath) {
          return;
        }
        const branches = await getBranches(this.executor, session.activeRepoPath);
        const curName = branches.find((b) => b.current && !b.isRemote)?.shortName ?? 'HEAD';
        await this.rebasePanelManager.open(session.activeRepoPath, curName, msg.baseSha, {
          viewColumn:
            session.kind === 'editor'
              ? (session.panel?.viewColumn ?? vscode.ViewColumn.Active)
              : vscode.ViewColumn.Active,
          onConflictReturn: () => {
            if (session.kind === 'editor' && session.panel && !session.disposed) {
              session.panel.reveal(session.panel.viewColumn, false);
            } else {
              void vscode.commands.executeCommand('gitOrbit.panelView.focus');
            }
          },
        });
        return;
      }

      case 'stashSave': {
        const stashMsg = await vscode.window.showInputBox({
          prompt: dict.promptStashMessage,
        });
        if (stashMsg === undefined) {
          return;
        }
        await this.runGitOperation(session, 'Stash Save', (repo) =>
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
        await this.runGitOperation(session, `Stash ${msg.action}`, (repo) =>
          gitStashAction(this.executor, repo, msg.index, msg.action),
        );
        return;
      }

      case 'submoduleAction': {
        if (!session.activeRepoPath) {
          return;
        }
        const repoPath = session.activeRepoPath;
        this.beginRepoMutation(repoPath, `Submodule ${msg.action}`);
        try {
          const recursiveSubmodules = vscode.workspace
            .getConfiguration('gitOrbit')
            .get<boolean>('submodule.recursive', false);
          await gitSubmoduleAction(this.executor, repoPath, msg.action, msg.submodulePath, {
            recursive: recursiveSubmodules,
          });
          await this.discoverRepos(true);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          this.outputChannel.appendLine(`[Submodule ${msg.action} failed] ${message}`);
          void vscode.window.showErrorMessage(`Git Orbit (Submodule ${msg.action}): ${message}`);
        } finally {
          this.endRepoMutation(repoPath);
          await this.refreshReposAndState();
        }
        return;
      }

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
        await this.runGitOperation(session, `${msg.target} --${msg.action}`, (repo) =>
          gitConflictOperation(this.executor, repo, msg.target, msg.action, helperScriptPath),
        );
        return;
      }

      case 'copyToClipboard':
        await vscode.env.clipboard.writeText(msg.text);
        this.postToSession(session, { type: 'toast', level: 'info', message: dict.copied });
        return;

      case 'openOutput':
        this.outputChannel.show(true);
        return;

      default:
        return;
    }
  }

  dispose(): void {
    this.panelSession.disposed = true;
    for (const watcher of this.watchers.values()) {
      watcher.dispose();
    }
    this.watchers.clear();
    for (const session of Array.from(this.editorSessions)) {
      session.panel?.dispose();
    }
    this.editorSessions.clear();
  }
}
