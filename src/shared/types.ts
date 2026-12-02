export const WORKING_TREE_SHA = '__WORKING_TREE__';

export interface RepoInfo {
  path: string;
  name: string;
  isSubmodule: boolean;
  parentPath?: string;
  currentBranch: string | null;
  headSha: string | null;
}

export interface GitRef {
  name: string;
  shortName: string;
  type: 'head' | 'remote' | 'tag' | 'stash';
  isCurrent?: boolean;
  upstream?: string;
  ahead?: number;
  behind?: number;
  remoteName?: string;
  sha: string;
}

export interface BranchInfo {
  name: string;
  shortName: string;
  isRemote: boolean;
  remoteName?: string;
  current: boolean;
  sha: string;
  upstream?: string;
  ahead: number;
  behind: number;
}

export interface TagInfo {
  name: string;
  sha: string;
}

export interface StashEntry {
  index: number;
  ref: string;
  branch: string;
  message: string;
  sha: string;
  date: string;
}

export type SubmoduleStatusType = 'clean' | 'uninitialized' | 'mismatch' | 'dirty' | 'conflict';

export interface SubmoduleInfo {
  name: string;
  path: string;
  fullPath: string;
  sha: string;
  describe?: string;
  status: SubmoduleStatusType;
  hasUncommittedChanges: boolean;
}

export interface GitCommit {
  sha: string;
  shortSha: string;
  parents: string[];
  authorName: string;
  authorEmail: string;
  authorDate: string;
  committerDate: string;
  subject: string;
  body: string;
  refs: GitRef[];
  isWorkingTree?: boolean;
  isStash?: boolean;
}

export type FileChangeStatus = 'A' | 'M' | 'D' | 'R' | 'C' | 'U' | '?';

export interface ChangedFile {
  path: string;
  oldPath?: string;
  status: FileChangeStatus;
  staged?: boolean;
}

export interface CommitDetails {
  sha: string;
  shortSha: string;
  parents: string[];
  authorName: string;
  authorEmail: string;
  authorDate: string;
  subject: string;
  body: string;
  files: ChangedFile[];
  isWorkingTree?: boolean;
}

export interface CommitCompareSummary {
  sha: string;
  shortSha: string;
  subject: string;
  authorName: string;
  authorDate: string;
  isWorkingTree?: boolean;
}

export interface CommitComparison {
  base: CommitCompareSummary;
  target: CommitCompareSummary;
  files: ChangedFile[];
}

export interface InProgressOperation {
  type: 'merge' | 'rebase' | 'cherry-pick' | null;
  currentStep?: number;
  totalSteps?: number;
  onto?: string;
  headName?: string;
  conflictedFiles: string[];
}

export interface LogFilter {
  branches?: string[];
  hideRemotes?: boolean;
  search?: string;
  author?: string;
  filePath?: string;
  maxCount?: number;
  skip?: number;
}

export type RebaseTodoAction = 'pick' | 'reword' | 'squash' | 'fixup' | 'drop';

export interface RebaseTodoItem {
  sha: string;
  shortSha: string;
  subject: string;
  body: string;
  authorName: string;
  authorDate: string;
  action: RebaseTodoAction;
  newMessage?: string;
}

export interface WorkingTreeSummary {
  staged: number;
  unstaged: number;
  untracked: number;
}

export interface RepositoryState {
  repos: RepoInfo[];
  activeRepoPath: string;
  currentBranch: string | null;
  headSha: string | null;
  ahead: number;
  behind: number;
  hasUpstream: boolean;
  branches: BranchInfo[];
  tags: TagInfo[];
  stashes: StashEntry[];
  submodules: SubmoduleInfo[];
  workingTree: WorkingTreeSummary;
  inProgress: InProgressOperation;
  commits: GitCommit[];
  hasMoreCommits: boolean;
  filter: LogFilter;
}
