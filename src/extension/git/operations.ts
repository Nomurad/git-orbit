import type { GitExecutor } from './gitExecutor';
import { createGitEditorLauncher } from './interactiveRebase';

export async function gitFetch(
  executor: GitExecutor,
  repoPath: string,
  options: { prune?: boolean; remote?: string } = {},
): Promise<void> {
  const args = ['fetch'];
  if (options.prune) {
    args.push('--prune');
  }
  if (options.remote) {
    args.push(options.remote);
  } else {
    args.push('--all');
  }
  await executor.exec(args, { cwd: repoPath });
}

export async function gitPull(
  executor: GitExecutor,
  repoPath: string,
  options: { rebase?: boolean } = {},
): Promise<void> {
  const args = ['pull'];
  if (options.rebase) {
    args.push('--rebase');
  }
  await executor.exec(args, { cwd: repoPath });
}

export async function gitPush(
  executor: GitExecutor,
  repoPath: string,
  options: {
    forceWithLease?: boolean;
    setUpstream?: boolean;
    branchName?: string;
    remote?: string;
  } = {},
): Promise<void> {
  const args = ['push'];
  if (options.forceWithLease) {
    args.push('--force-with-lease');
  }
  if (options.setUpstream && options.branchName) {
    args.push('--set-upstream', options.remote ?? 'origin', options.branchName);
  }
  await executor.exec(args, { cwd: repoPath });
}

export async function gitCheckout(
  executor: GitExecutor,
  repoPath: string,
  target: string,
): Promise<void> {
  // If checking out a remote tracking ref like "origin/feature", track it as a local branch if not existing
  if (target.startsWith('refs/remotes/')) {
    const shortRemote = target.replace(/^refs\/remotes\//, '');
    const slashIdx = shortRemote.indexOf('/');
    const localName = slashIdx > 0 ? shortRemote.slice(slashIdx + 1) : shortRemote;
    const checkLocal = await executor.exec(['show-ref', '--verify', `refs/heads/${localName}`], {
      cwd: repoPath,
      allowNonZeroExit: true,
    });
    if (checkLocal.exitCode === 0) {
      await executor.exec(['checkout', localName], { cwd: repoPath });
    } else {
      await executor.exec(['checkout', '--track', shortRemote], { cwd: repoPath });
    }
    return;
  }

  const normalized = target.replace(/^refs\/heads\//, '').replace(/^refs\/tags\//, '');
  const checkRemote = await executor.exec(['show-ref', '--verify', `refs/remotes/${normalized}`], {
    cwd: repoPath,
    allowNonZeroExit: true,
  });
  if (checkRemote.exitCode === 0) {
    const slashIdx = normalized.indexOf('/');
    const localName = slashIdx > 0 ? normalized.slice(slashIdx + 1) : normalized;
    const checkLocal = await executor.exec(['show-ref', '--verify', `refs/heads/${localName}`], {
      cwd: repoPath,
      allowNonZeroExit: true,
    });
    if (checkLocal.exitCode === 0) {
      await executor.exec(['checkout', localName], { cwd: repoPath });
    } else {
      await executor.exec(['checkout', '--track', normalized], { cwd: repoPath });
    }
    return;
  }

  await executor.exec(['checkout', normalized], { cwd: repoPath });
}

export async function gitSwitchBranch(
  executor: GitExecutor,
  repoPath: string,
  branchName: string,
): Promise<void> {
  const localName = branchName.replace(/^refs\/heads\//, '');
  await executor.exec(['switch', localName], { cwd: repoPath });
}

export async function gitSwitchTrackRemote(
  executor: GitExecutor,
  repoPath: string,
  remoteRef: string,
  localName: string,
): Promise<void> {
  const normalizedRef = remoteRef.startsWith('refs/remotes/')
    ? remoteRef
    : `refs/remotes/${remoteRef}`;
  await executor.exec(['switch', '-c', localName, '--track', normalizedRef], { cwd: repoPath });
}

export async function gitCheckoutDetached(
  executor: GitExecutor,
  repoPath: string,
  sha: string,
): Promise<void> {
  await executor.exec(['switch', '--detach', sha], { cwd: repoPath });
}

export async function gitCreateBranch(
  executor: GitExecutor,
  repoPath: string,
  name: string,
  startPoint?: string,
  checkout = true,
): Promise<void> {
  const args = checkout ? ['checkout', '-b', name] : ['branch', name];
  if (startPoint) {
    args.push(startPoint);
  }
  await executor.exec(args, { cwd: repoPath });
}

export async function gitDeleteBranch(
  executor: GitExecutor,
  repoPath: string,
  options: { name: string; isRemote?: boolean; remoteName?: string; force?: boolean },
): Promise<void> {
  if (options.isRemote) {
    const short = options.name.replace(/^refs\/remotes\//, '');
    const slashIdx = short.indexOf('/');
    const remote = options.remoteName ?? (slashIdx > 0 ? short.slice(0, slashIdx) : 'origin');
    const branchOnRemote = slashIdx > 0 ? short.slice(slashIdx + 1) : short;
    await executor.exec(['push', remote, '--delete', branchOnRemote], { cwd: repoPath });
    return;
  }
  const localName = options.name.replace(/^refs\/heads\//, '');
  await executor.exec(['branch', options.force ? '-D' : '-d', localName], { cwd: repoPath });
}

export async function gitRenameBranch(
  executor: GitExecutor,
  repoPath: string,
  oldName: string,
  newName: string,
): Promise<void> {
  const cleanOld = oldName.replace(/^refs\/heads\//, '');
  await executor.exec(['branch', '-m', cleanOld, newName], { cwd: repoPath });
}

export async function gitCreateTag(
  executor: GitExecutor,
  repoPath: string,
  name: string,
  target: string,
  message?: string,
): Promise<void> {
  const args = message ? ['tag', '-a', name, target, '-m', message] : ['tag', name, target];
  await executor.exec(args, { cwd: repoPath });
}

export async function gitDeleteTag(
  executor: GitExecutor,
  repoPath: string,
  name: string,
): Promise<void> {
  await executor.exec(['tag', '-d', name], { cwd: repoPath });
}

export async function gitMerge(
  executor: GitExecutor,
  repoPath: string,
  target: string,
  mode: 'default' | 'no-ff' | 'squash' = 'default',
): Promise<void> {
  const cleanTarget = target.replace(/^refs\/heads\//, '').replace(/^refs\/remotes\//, '');
  const args = ['merge'];
  if (mode === 'no-ff') {
    args.push('--no-ff');
  } else if (mode === 'squash') {
    args.push('--squash');
  }
  args.push(cleanTarget);
  await executor.exec(args, { cwd: repoPath });
}

export async function gitRebase(
  executor: GitExecutor,
  repoPath: string,
  onto: string,
): Promise<void> {
  const cleanOnto = onto.replace(/^refs\/heads\//, '').replace(/^refs\/remotes\//, '');
  await executor.exec(['rebase', cleanOnto], { cwd: repoPath });
}

export async function gitStashSave(
  executor: GitExecutor,
  repoPath: string,
  message?: string,
  includeUntracked = false,
): Promise<void> {
  const args = ['stash', 'push'];
  if (includeUntracked) {
    args.push('--include-untracked');
  }
  if (message?.trim()) {
    args.push('-m', message.trim());
  }
  await executor.exec(args, { cwd: repoPath });
}

export async function gitStashAction(
  executor: GitExecutor,
  repoPath: string,
  index: number,
  action: 'apply' | 'pop' | 'drop',
): Promise<void> {
  await executor.exec(['stash', action, `stash@{${index}}`], { cwd: repoPath });
}

export function buildSubmoduleActionArgs(
  action: 'init' | 'update' | 'sync' | 'remoteUpdate',
  submodulePath?: string,
  options: { recursive?: boolean } = {},
): string[] {
  const recursive = Boolean(options.recursive);
  let args: string[];
  switch (action) {
    case 'init':
      args = ['submodule', 'init'];
      break;
    case 'update':
      args = recursive
        ? ['submodule', 'update', '--init', '--recursive']
        : ['submodule', 'update', '--init'];
      break;
    case 'sync':
      args = recursive ? ['submodule', 'sync', '--recursive'] : ['submodule', 'sync'];
      break;
    case 'remoteUpdate':
      args = ['submodule', 'update', '--init', '--remote'];
      break;
  }
  if (submodulePath) {
    args.push('--', submodulePath);
  }
  return args;
}

export async function gitSubmoduleAction(
  executor: GitExecutor,
  repoPath: string,
  action: 'init' | 'update' | 'sync' | 'remoteUpdate',
  submodulePath?: string,
  options: { recursive?: boolean } = {},
): Promise<void> {
  const args = buildSubmoduleActionArgs(action, submodulePath, options);
  await executor.exec(args, { cwd: repoPath });
}

export async function gitConflictOperation(
  executor: GitExecutor,
  repoPath: string,
  target: 'merge' | 'rebase' | 'cherry-pick',
  action: 'continue' | 'skip' | 'abort',
  helperScriptPath: string,
): Promise<void> {
  const args = [target, `--${action}`];
  const launcher =
    action === 'continue'
      ? createGitEditorLauncher(helperScriptPath, { GIT_ORBIT_NOOP_EDITOR: '1' })
      : undefined;
  try {
    await executor.exec(args, { cwd: repoPath, env: launcher?.env });
  } finally {
    launcher?.cleanup();
  }
}
