import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  WORKING_TREE_SHA,
  type BranchInfo,
  type ChangedFile,
  type CommitDetails,
  type FileChangeStatus,
  type GitCommit,
  type GitRef,
  type InProgressOperation,
  type LogFilter,
  type StashEntry,
  type SubmoduleInfo,
  type SubmoduleStatusType,
  type TagInfo,
  type WorkingTreeSummary,
} from '../../shared/types';
import type { GitExecutor } from './gitExecutor';

const FIELD_SEP = '\x1f';
const RECORD_SEP = '\x00';

export function parseForEachRefBranches(raw: string): BranchInfo[] {
  if (!raw.trim()) {
    return [];
  }
  const branches: BranchInfo[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line) {
      continue;
    }
    const [headMark, refname, shortName, sha, upstream, track, symref] = line.split('\x00');
    if (!refname || !sha || symref) {
      continue;
    }
    const isRemote = refname.startsWith('refs/remotes/');
    let remoteName: string | undefined;
    if (isRemote) {
      const slashIdx = shortName.indexOf('/');
      if (slashIdx > 0) {
        remoteName = shortName.slice(0, slashIdx);
      }
    }

    let ahead = 0;
    let behind = 0;
    if (track) {
      const aheadMatch = track.match(/ahead\s+(\d+)/);
      const behindMatch = track.match(/behind\s+(\d+)/);
      if (aheadMatch) {
        ahead = Number.parseInt(aheadMatch[1], 10);
      }
      if (behindMatch) {
        behind = Number.parseInt(behindMatch[1], 10);
      }
    }

    branches.push({
      name: refname,
      shortName,
      isRemote,
      remoteName,
      current: headMark === '*',
      sha,
      upstream: upstream || undefined,
      ahead,
      behind,
    });
  }
  return branches;
}

export async function getBranches(executor: GitExecutor, repoPath: string): Promise<BranchInfo[]> {
  const format =
    '%(HEAD)%00%(refname)%00%(refname:short)%00%(objectname)%00%(upstream:short)%00%(upstream:track,nobracket)%00%(symref)';
  const res = await executor.exec(['for-each-ref', `--format=${format}`, 'refs/heads', 'refs/remotes'], {
    cwd: repoPath,
  });
  return parseForEachRefBranches(res.stdout);
}

export function parseTagsOutput(raw: string): TagInfo[] {
  if (!raw.trim()) {
    return [];
  }
  const tags: TagInfo[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line) {
      continue;
    }
    const [name, objSha, peeledSha] = line.split('\x00');
    if (!name) {
      continue;
    }
    tags.push({
      name,
      sha: peeledSha || objSha,
    });
  }
  return tags;
}

export async function getTags(executor: GitExecutor, repoPath: string): Promise<TagInfo[]> {
  const res = await executor.exec(
    ['for-each-ref', '--sort=-creatordate', '--format=%(refname:short)%00%(objectname)%00%(*objectname)', 'refs/tags'],
    { cwd: repoPath },
  );
  return parseTagsOutput(res.stdout);
}

export function parseStashListOutput(raw: string): StashEntry[] {
  if (!raw.trim()) {
    return [];
  }
  const entries: StashEntry[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line) {
      continue;
    }
    const [ref, sha, date, fullSubject] = line.split(FIELD_SEP);
    if (!ref || !sha) {
      continue;
    }
    const idxMatch = ref.match(/stash@\{(\d+)\}/);
    const index = idxMatch ? Number.parseInt(idxMatch[1], 10) : entries.length;
    let branch = '';
    let message = fullSubject ?? '';
    const colonIdx = message.indexOf(':');
    if (colonIdx > 0) {
      const prefix = message.slice(0, colonIdx);
      const onMatch = prefix.match(/(?:WIP on|On)\s+(.+)/);
      if (onMatch) {
        branch = onMatch[1].trim();
        message = message.slice(colonIdx + 1).trim();
      }
    }
    entries.push({
      index,
      ref,
      branch,
      message: message || ref,
      sha,
      date: date ?? '',
    });
  }
  return entries;
}

export async function getStashes(executor: GitExecutor, repoPath: string): Promise<StashEntry[]> {
  const res = await executor.exec(['stash', 'list', '--format=%gd%x1f%H%x1f%aI%x1f%gs'], {
    cwd: repoPath,
    allowNonZeroExit: true,
  });
  if (res.exitCode !== 0) {
    return [];
  }
  return parseStashListOutput(res.stdout);
}

export function parseDecorations(
  decorationStr: string,
  sha: string,
  branchesByShortName?: Map<string, BranchInfo>,
): GitRef[] {
  if (!decorationStr.trim()) {
    return [];
  }
  const refs: GitRef[] = [];
  const parts = decorationStr.split(',').map((s) => s.trim()).filter(Boolean);

  for (const part of parts) {
    if (part.startsWith('HEAD -> ')) {
      const shortName = part.slice('HEAD -> '.length).trim();
      const b = branchesByShortName?.get(shortName);
      refs.push({
        name: `refs/heads/${shortName}`,
        shortName,
        type: 'head',
        isCurrent: true,
        upstream: b?.upstream,
        ahead: b?.ahead,
        behind: b?.behind,
        sha,
      });
    } else if (part === 'HEAD') {
      continue;
    } else if (part.startsWith('tag: ')) {
      const tagName = part.slice('tag: '.length).trim();
      refs.push({
        name: `refs/tags/${tagName}`,
        shortName: tagName,
        type: 'tag',
        sha,
      });
    } else if (part === 'refs/stash') {
      refs.push({
        name: 'refs/stash',
        shortName: 'stash',
        type: 'stash',
        sha,
      });
    } else if (part.endsWith('/HEAD')) {
      continue;
    } else {
      const b = branchesByShortName?.get(part);
      const isRemote = b ? b.isRemote : part.includes('/');
      refs.push({
        name: b?.name ?? (isRemote ? `refs/remotes/${part}` : `refs/heads/${part}`),
        shortName: part,
        type: isRemote ? 'remote' : 'head',
        isCurrent: b?.current ?? false,
        upstream: b?.upstream,
        ahead: b?.ahead,
        behind: b?.behind,
        remoteName: b?.remoteName,
        sha,
      });
    }
  }
  return refs;
}

export function parseGitLogOutput(
  raw: string,
  branches: BranchInfo[] = [],
  stashShas: Set<string> = new Set(),
): GitCommit[] {
  if (!raw) {
    return [];
  }
  const branchMap = new Map<string, BranchInfo>();
  for (const b of branches) {
    branchMap.set(b.shortName, b);
  }

  const records = raw.split(RECORD_SEP);
  const commits: GitCommit[] = [];

  for (const rec of records) {
    const trimmed = rec.replace(/^\r?\n/, '');
    if (!trimmed) {
      continue;
    }
    const fields = trimmed.split(FIELD_SEP);
    if (fields.length < 9) {
      continue;
    }
    const [sha, shortSha, parentsRaw, authorName, authorEmail, authorDate, committerDate, decorations, subject, body = ''] =
      fields;
    if (!sha) {
      continue;
    }
    const parents = parentsRaw ? parentsRaw.split(' ').filter(Boolean) : [];
    const refs = parseDecorations(decorations, sha, branchMap);

    commits.push({
      sha,
      shortSha,
      parents,
      authorName,
      authorEmail,
      authorDate,
      committerDate,
      subject,
      body: body.trimEnd(),
      refs,
      isStash: stashShas.has(sha),
    });
  }
  return commits;
}

export async function hasHeadCommit(executor: GitExecutor, repoPath: string): Promise<boolean> {
  const res = await executor.exec(['rev-parse', '--verify', 'HEAD'], {
    cwd: repoPath,
    allowNonZeroExit: true,
  });
  return res.exitCode === 0;
}

export async function getCommitLog(
  executor: GitExecutor,
  repoPath: string,
  filter: LogFilter,
  branches: BranchInfo[],
  stashes: StashEntry[],
): Promise<{ commits: GitCommit[]; hasMore: boolean }> {
  if (!(await hasHeadCommit(executor, repoPath))) {
    return { commits: [], hasMore: false };
  }

  const pageSize = filter.maxCount ?? 300;
  const format = '%H%x1f%h%x1f%P%x1f%an%x1f%ae%x1f%aI%x1f%cI%x1f%D%x1f%s%x1f%b%x00';
  const args: string[] = ['log', '--topo-order', `--max-count=${pageSize + 1}`, `--format=${format}`];

  if (filter.skip && filter.skip > 0) {
    args.push(`--skip=${filter.skip}`);
  }

  const search = filter.search?.trim();
  const author = filter.author?.trim();
  if (search || author) {
    args.push('--regexp-ignore-case');
  }
  if (search) {
    args.push(`--grep=${search}`);
  }
  if (author) {
    args.push(`--author=${author}`);
  }

  if (filter.branches && filter.branches.length > 0) {
    args.push(...filter.branches);
  } else {
    args.push('--branches', '--tags', 'HEAD');
    if (!filter.hideRemotes) {
      args.push('--remotes');
    }
    for (const s of stashes) {
      args.push(s.sha);
    }
  }

  if (filter.filePath?.trim()) {
    args.push('--', filter.filePath.trim());
  }

  const stashShaSet = new Set(stashes.map((s) => s.sha));
  const res = await executor.exec(args, { cwd: repoPath, allowNonZeroExit: true });
  let parsed = res.exitCode === 0 ? parseGitLogOutput(res.stdout, branches, stashShaSet) : [];

  // Fallback: if searching by hex commit SHA directly and --grep returned nothing
  if (parsed.length === 0 && search && /^[0-9a-fA-F]{5,40}$/.test(search) && !filter.skip) {
    const verify = await executor.exec(['rev-parse', '--verify', `${search}^{commit}`], {
      cwd: repoPath,
      allowNonZeroExit: true,
    });
    if (verify.exitCode === 0) {
      const targetSha = verify.stdout.trim();
      const singleRes = await executor.exec(['show', '-s', `--format=${format}`, targetSha], {
        cwd: repoPath,
        allowNonZeroExit: true,
      });
      if (singleRes.exitCode === 0) {
        parsed = parseGitLogOutput(singleRes.stdout, branches, stashShaSet);
      }
    }
  }

  const hasMore = parsed.length > pageSize;
  const commits = hasMore ? parsed.slice(0, pageSize) : parsed;
  return { commits, hasMore };
}

const CONFLICT_CODES = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU']);

export function parsePorcelainStatusZ(raw: string): {
  summary: WorkingTreeSummary;
  files: ChangedFile[];
  conflictedFiles: string[];
} {
  let staged = 0;
  let unstaged = 0;
  let untracked = 0;
  const files: ChangedFile[] = [];
  const conflictedFiles: string[] = [];

  if (!raw) {
    return { summary: { staged: 0, unstaged: 0, untracked: 0 }, files, conflictedFiles };
  }

  const tokens = raw.split('\x00');
  for (let i = 0; i < tokens.length; i++) {
    const entry = tokens[i];
    if (!entry || entry.length < 4) {
      continue;
    }
    const xy = entry.slice(0, 2);
    const x = xy[0];
    const y = xy[1];
    const filePath = entry.slice(3);

    let oldPath: string | undefined;
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') {
      oldPath = tokens[i + 1];
      i++;
    }

    if (xy === '??') {
      untracked++;
      files.push({ path: filePath, status: '?', staged: false });
      continue;
    }

    if (CONFLICT_CODES.has(xy)) {
      conflictedFiles.push(filePath);
      unstaged++;
      files.push({ path: filePath, status: 'U', staged: false });
      continue;
    }

    if (x !== ' ' && x !== '?') {
      staged++;
    }
    if (y !== ' ' && y !== '?') {
      unstaged++;
    }

    const effectiveCode = (y !== ' ' ? y : x) as FileChangeStatus;
    const status: FileChangeStatus = ['A', 'M', 'D', 'R', 'C', 'U'].includes(effectiveCode)
      ? effectiveCode
      : 'M';

    files.push({
      path: filePath,
      oldPath,
      status,
      staged: x !== ' ' && y === ' ',
    });
  }

  return {
    summary: { staged, unstaged, untracked },
    files,
    conflictedFiles,
  };
}

export async function getWorkingTreeStatus(
  executor: GitExecutor,
  repoPath: string,
): Promise<{
  summary: WorkingTreeSummary;
  files: ChangedFile[];
  conflictedFiles: string[];
}> {
  const res = await executor.exec(['status', '--porcelain=v1', '-z', '-uall'], {
    cwd: repoPath,
  });
  return parsePorcelainStatusZ(res.stdout);
}

function readTrimmedIfExists(filePath: string): string | undefined {
  try {
    if (fs.existsSync(filePath)) {
      return fs.readFileSync(filePath, 'utf8').trim();
    }
  } catch {
    // ignore
  }
  return undefined;
}

export async function resolveGitDir(executor: GitExecutor, repoPath: string): Promise<string> {
  const res = await executor.exec(['rev-parse', '--git-dir'], { cwd: repoPath });
  const rawDir = res.stdout.trim();
  return path.isAbsolute(rawDir) ? rawDir : path.resolve(repoPath, rawDir);
}

export async function getInProgressOperation(
  executor: GitExecutor,
  repoPath: string,
  conflictedFiles: string[],
): Promise<InProgressOperation> {
  const gitDir = await resolveGitDir(executor, repoPath);

  const rebaseMergeDir = path.join(gitDir, 'rebase-merge');
  const rebaseApplyDir = path.join(gitDir, 'rebase-apply');

  if (fs.existsSync(rebaseMergeDir)) {
    const msgnum = readTrimmedIfExists(path.join(rebaseMergeDir, 'msgnum'));
    const end = readTrimmedIfExists(path.join(rebaseMergeDir, 'end'));
    const headName = readTrimmedIfExists(path.join(rebaseMergeDir, 'head-name'))?.replace(/^refs\/heads\//, '');
    const onto = readTrimmedIfExists(path.join(rebaseMergeDir, 'onto'))?.slice(0, 7);
    return {
      type: 'rebase',
      currentStep: msgnum ? Number.parseInt(msgnum, 10) : undefined,
      totalSteps: end ? Number.parseInt(end, 10) : undefined,
      headName,
      onto,
      conflictedFiles,
    };
  }

  if (fs.existsSync(rebaseApplyDir)) {
    const next = readTrimmedIfExists(path.join(rebaseApplyDir, 'next'));
    const last = readTrimmedIfExists(path.join(rebaseApplyDir, 'last'));
    return {
      type: 'rebase',
      currentStep: next ? Number.parseInt(next, 10) : undefined,
      totalSteps: last ? Number.parseInt(last, 10) : undefined,
      conflictedFiles,
    };
  }

  if (fs.existsSync(path.join(gitDir, 'MERGE_HEAD'))) {
    return {
      type: 'merge',
      conflictedFiles,
    };
  }

  if (fs.existsSync(path.join(gitDir, 'CHERRY_PICK_HEAD'))) {
    return {
      type: 'cherry-pick',
      conflictedFiles,
    };
  }

  return {
    type: null,
    conflictedFiles,
  };
}

export function parseSubmoduleStatusLines(raw: string, repoPath: string): SubmoduleInfo[] {
  if (!raw.trim()) {
    return [];
  }
  const submodules: SubmoduleInfo[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line || line.length < 3) {
      continue;
    }
    const prefix = line[0];
    const rest = line.slice(1).trim();
    const match = rest.match(/^([0-9a-fA-F]+)\s+([^\s]+)(?:\s+\((.+)\))?$/);
    if (!match) {
      continue;
    }
    const [, sha, subPath, describe] = match;
    let status: SubmoduleStatusType = 'clean';
    if (prefix === '-') {
      status = 'uninitialized';
    } else if (prefix === '+') {
      status = 'mismatch';
    } else if (prefix === 'U') {
      status = 'conflict';
    }

    submodules.push({
      name: path.basename(subPath),
      path: subPath,
      fullPath: path.resolve(repoPath, subPath),
      sha,
      describe,
      status,
      hasUncommittedChanges: false,
    });
  }
  return submodules;
}

export async function getSubmodules(executor: GitExecutor, repoPath: string): Promise<SubmoduleInfo[]> {
  if (!fs.existsSync(path.join(repoPath, '.gitmodules'))) {
    return [];
  }
  const res = await executor.exec(['submodule', 'status'], {
    cwd: repoPath,
    allowNonZeroExit: true,
  });
  if (res.exitCode !== 0) {
    return [];
  }
  const list = parseSubmoduleStatusLines(res.stdout, repoPath);

  await Promise.all(
    list.map(async (sub) => {
      if (sub.status === 'uninitialized' || !fs.existsSync(sub.fullPath)) {
        return;
      }
      const st = await executor.exec(['status', '--porcelain'], {
        cwd: sub.fullPath,
        allowNonZeroExit: true,
      });
      if (st.exitCode === 0 && st.stdout.trim().length > 0) {
        sub.hasUncommittedChanges = true;
        if (sub.status === 'clean') {
          sub.status = 'dirty';
        }
      }
    }),
  );

  return list;
}

export function parseDiffTreeZ(raw: string): ChangedFile[] {
  if (!raw) {
    return [];
  }
  const tokens = raw.split('\x00').filter(Boolean);
  const files: ChangedFile[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const statusToken = tokens[i];
    if (!statusToken) {
      continue;
    }
    const code = statusToken[0] as FileChangeStatus;
    if (code === 'R' || code === 'C') {
      const oldPath = tokens[i + 1];
      const newPath = tokens[i + 2];
      i += 2;
      if (newPath) {
        files.push({ path: newPath, oldPath, status: code });
      }
    } else {
      const filePath = tokens[i + 1];
      i += 1;
      if (filePath) {
        files.push({
          path: filePath,
          status: ['A', 'M', 'D', 'U'].includes(code) ? code : 'M',
        });
      }
    }
  }
  return files;
}

export async function getCommitDetails(
  executor: GitExecutor,
  repoPath: string,
  sha: string,
): Promise<CommitDetails> {
  if (sha === WORKING_TREE_SHA) {
    const wt = await getWorkingTreeStatus(executor, repoPath);
    return {
      sha: WORKING_TREE_SHA,
      shortSha: 'WORKTREE',
      parents: ['HEAD'],
      authorName: 'Working Tree',
      authorEmail: '',
      authorDate: new Date().toISOString(),
      subject: 'Uncommitted Changes',
      body: '',
      files: wt.files,
      isWorkingTree: true,
    };
  }

  const metaRes = await executor.exec(
    ['show', '-s', '--format=%H%x1f%h%x1f%P%x1f%an%x1f%ae%x1f%aI%x1f%s%x1f%b', sha],
    { cwd: repoPath },
  );
  const [fullSha, shortSha, parentsRaw, authorName, authorEmail, authorDate, subject, body = ''] =
    metaRes.stdout.split(FIELD_SEP);
  const parents = parentsRaw ? parentsRaw.split(' ').filter(Boolean) : [];

  const diffArgs =
    parents.length === 0
      ? ['diff-tree', '--root', '-r', '--no-commit-id', '--name-status', '-M', '-z', sha]
      : ['diff-tree', '-m', '--first-parent', '-r', '--no-commit-id', '--name-status', '-M', '-z', sha];

  const filesRes = await executor.exec(diffArgs, { cwd: repoPath });
  const files = parseDiffTreeZ(filesRes.stdout);

  return {
    sha: fullSha.trim(),
    shortSha: shortSha.trim(),
    parents,
    authorName,
    authorEmail,
    authorDate,
    subject,
    body: body.trim(),
    files,
  };
}
