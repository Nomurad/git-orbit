import type { FontSettings } from './fontSettings';
import type {
  ChangedFile,
  CommitComparison,
  CommitDetails,
  LogFilter,
  RebaseTodoItem,
  RepositoryState,
} from './types';

export type LocaleCode = 'ja' | 'en';
export type WebviewMode = 'panel' | 'editor' | 'interactive-rebase';

export type WebviewToExtensionMessage =
  | { type: 'ready' }
  | { type: 'refresh' }
  | { type: 'selectRepo'; repoPath: string }
  | { type: 'setFilter'; filter: LogFilter }
  | { type: 'loadMoreCommits' }
  | { type: 'selectCommit'; sha: string }
  | { type: 'compareCommits'; baseSha: string; targetSha: string }
  | { type: 'clearComparison' }
  | { type: 'openDiff'; sha: string; file: ChangedFile }
  | { type: 'openCompareDiff'; baseSha: string; targetSha: string; file: ChangedFile }
  | { type: 'openConflictFile'; filePath: string }
  | { type: 'fetch'; prune?: boolean; remote?: string }
  | { type: 'pull'; rebase?: boolean }
  | { type: 'push'; forceWithLease?: boolean; setUpstream?: boolean }
  | { type: 'checkout'; target: string }
  | { type: 'checkoutCommit'; sha: string }
  | { type: 'createBranch'; startPoint?: string }
  | { type: 'deleteBranch'; name: string; isRemote?: boolean; remoteName?: string; force?: boolean }
  | { type: 'renameBranch'; oldName: string }
  | { type: 'createTag'; target: string }
  | { type: 'deleteTag'; name: string }
  | { type: 'merge'; target: string; mode?: 'default' | 'no-ff' | 'squash' }
  | { type: 'rebase'; onto: string }
  | { type: 'openInteractiveRebase'; baseSha: string }
  | { type: 'stashSave'; includeUntracked?: boolean }
  | { type: 'stashAction'; index: number; action: 'apply' | 'pop' | 'drop' }
  | { type: 'submoduleAction'; submodulePath?: string; action: 'init' | 'update' | 'sync' | 'remoteUpdate' }
  | { type: 'conflictOperation'; target: 'merge' | 'rebase' | 'cherry-pick'; action: 'continue' | 'skip' | 'abort' }
  | { type: 'copyToClipboard'; text: string }
  | { type: 'openOutput' }
  | { type: 'rebasePanelReady' }
  | { type: 'executeInteractiveRebase'; baseSha: string; items: RebaseTodoItem[] }
  | { type: 'cancelInteractiveRebase' };

export type ExtensionToWebviewMessage =
  | { type: 'init'; locale: LocaleCode; mode: WebviewMode }
  | { type: 'fontSettings'; settings: FontSettings }
  | { type: 'stateUpdate'; state: RepositoryState; appendCommits?: boolean }
  | { type: 'commitDetails'; details: CommitDetails }
  | { type: 'commitComparison'; comparison: CommitComparison | null }
  | { type: 'loading'; busy: boolean; label?: string }
  | { type: 'toast'; level: 'info' | 'error'; message: string }
  | { type: 'noRepo' }
  | {
      type: 'interactiveRebaseInit';
      locale: LocaleCode;
      repoPath: string;
      branchName: string;
      baseSha: string;
      baseShortSha: string;
      commits: RebaseTodoItem[];
    }
  | { type: 'interactiveRebaseProgress'; busy: boolean; error?: string };
