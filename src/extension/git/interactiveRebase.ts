import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { RebaseTodoItem } from '../../shared/types';
import type { GitExecutor } from './gitExecutor';

const FIELD_SEP = '\x1f';
const RECORD_SEP = '\x00';

export interface RebasePlanPayload {
  todoLines: string[];
  messageQueue: string[];
}

export function buildRebasePlan(items: RebaseTodoItem[]): RebasePlanPayload {
  const nonDropped = items.filter((it) => it.action !== 'drop');
  if (nonDropped.length === 0) {
    return {
      todoLines: items.map((it) => `drop ${it.sha}`),
      messageQueue: [],
    };
  }

  if (nonDropped[0].action === 'squash' || nonDropped[0].action === 'fixup') {
    throw new Error('Cannot squash or fixup the first commit in the rebase sequence.');
  }

  const todoLines: string[] = [];
  const messageQueue: string[] = [];

  let i = 0;
  while (i < items.length) {
    const current = items[i];
    if (current.action === 'drop') {
      todoLines.push(`drop ${current.sha}`);
      i++;
      continue;
    }

    // Collect subsequent squash / fixup items (skipping drops in between while recording them)
    const followers: RebaseTodoItem[] = [];
    const droppedBetween: RebaseTodoItem[] = [];
    let j = i + 1;
    while (j < items.length) {
      const next = items[j];
      if (next.action === 'drop') {
        droppedBetween.push(next);
        j++;
        continue;
      }
      if (next.action === 'squash' || next.action === 'fixup') {
        followers.push(next);
        j++;
        continue;
      }
      break;
    }

    const hasSquash = followers.some((f) => f.action === 'squash');

    if (hasSquash) {
      // Git opens COMMIT_EDITMSG once at the end of a squash chain; use 'pick' on head so it doesn't open twice
      todoLines.push(`pick ${current.sha}`);
      for (const f of followers) {
        todoLines.push(`${f.action} ${f.sha}`);
      }
      for (const d of droppedBetween) {
        todoLines.push(`drop ${d.sha}`);
      }

      // Determine combined message: prefer explicit newMessage on the last squash item, or head's newMessage, else combine
      const explicitSquash = [...followers]
        .reverse()
        .find((f) => f.action === 'squash' && f.newMessage?.trim());
      const defaultCombined = [current, ...followers.filter((f) => f.action === 'squash')]
        .map((c) => {
          const custom = c.newMessage?.trim();
          if (custom) {
            return custom;
          }
          return c.body ? `${c.subject}\n\n${c.body}` : c.subject;
        })
        .join('\n\n');

      messageQueue.push(explicitSquash?.newMessage?.trim() || defaultCombined);
    } else {
      // Only pick or reword (+ optional fixups which don't open COMMIT_EDITMSG)
      if (current.action === 'reword') {
        todoLines.push(`reword ${current.sha}`);
        const fallback = current.body ? `${current.subject}\n\n${current.body}` : current.subject;
        messageQueue.push(current.newMessage?.trim() || fallback);
      } else {
        todoLines.push(`pick ${current.sha}`);
      }
      for (const f of followers) {
        todoLines.push(`fixup ${f.sha}`);
      }
      for (const d of droppedBetween) {
        todoLines.push(`drop ${d.sha}`);
      }
    }

    i = j;
  }

  return { todoLines, messageQueue };
}

export async function getInteractiveRebaseRange(
  executor: GitExecutor,
  repoPath: string,
  clickedSha: string,
): Promise<{
  baseArg: string;
  baseDisplay: string;
  commits: RebaseTodoItem[];
}> {
  // Check parents of clickedSha so clickedSha itself is included as the oldest editable commit
  const parentRes = await executor.exec(['show', '-s', '--format=%P', clickedSha], {
    cwd: repoPath,
  });
  const parents = parentRes.stdout.trim().split(' ').filter(Boolean);
  const isRoot = parents.length === 0;
  const baseArg = isRoot ? '--root' : parents[0];
  const baseDisplay = isRoot ? '(root)' : parents[0].slice(0, 7);

  const rangeArgs = isRoot
    ? ['log', '--reverse', '--format=%H%x1f%h%x1f%an%x1f%aI%x1f%s%x1f%b%x00', 'HEAD']
    : ['log', '--reverse', '--format=%H%x1f%h%x1f%an%x1f%aI%x1f%s%x1f%b%x00', `${parents[0]}..HEAD`];

  const logRes = await executor.exec(rangeArgs, { cwd: repoPath });
  const commits: RebaseTodoItem[] = [];

  for (const rec of logRes.stdout.split(RECORD_SEP)) {
    const trimmed = rec.replace(/^\r?\n/, '');
    if (!trimmed) {
      continue;
    }
    const [sha, shortSha, authorName, authorDate, subject, body = ''] = trimmed.split(FIELD_SEP);
    if (!sha) {
      continue;
    }
    const cleanBody = body.trimEnd();
    commits.push({
      sha,
      shortSha,
      authorName,
      authorDate,
      subject,
      body: cleanBody,
      action: 'pick',
      newMessage: cleanBody ? `${subject}\n\n${cleanBody}` : subject,
    });
  }

  return {
    baseArg,
    baseDisplay,
    commits,
  };
}

export interface PreparedGitEditor {
  env: NodeJS.ProcessEnv;
  cleanup: () => void;
}

export function createGitEditorLauncher(
  helperScriptPath: string,
  extraEnv: NodeJS.ProcessEnv = {},
): PreparedGitEditor {
  const id = randomUUID();
  const cleanupFiles: string[] = [];

  if (process.platform === 'win32') {
    const cmdPath = path.join(os.tmpdir(), `git-orbit-ed-${id}.cmd`);
    fs.writeFileSync(
      cmdPath,
      '@echo off\r\n"%GIT_ORBIT_NODE_EXE%" "%GIT_ORBIT_HELPER_SCRIPT%" %*\r\n',
      'utf8',
    );
    cleanupFiles.push(cmdPath);

    const cmdFwd = cmdPath.replace(/\\/g, '/');
    // Avoid quotes when path has no spaces so Git spawns directly via Win32 without MSYS2 sh.exe
    const editorValue = /\s/.test(cmdFwd) ? `"${cmdFwd}"` : cmdFwd;

    return {
      env: {
        ELECTRON_RUN_AS_NODE: '1',
        GIT_ORBIT_NODE_EXE: process.execPath,
        GIT_ORBIT_HELPER_SCRIPT: helperScriptPath,
        GIT_SEQUENCE_EDITOR: editorValue,
        GIT_EDITOR: editorValue,
        ...extraEnv,
      },
      cleanup: () => {
        for (const f of cleanupFiles) {
          try {
            if (fs.existsSync(f)) {
              fs.unlinkSync(f);
            }
          } catch {
            // ignore
          }
        }
      },
    };
  }

  const execPathFwd = process.execPath.replace(/\\/g, '/');
  const scriptFwd = helperScriptPath.replace(/\\/g, '/');
  const editorCmd = `"${execPathFwd}" "${scriptFwd}"`;

  return {
    env: {
      ELECTRON_RUN_AS_NODE: '1',
      GIT_SEQUENCE_EDITOR: editorCmd,
      GIT_EDITOR: editorCmd,
      ...extraEnv,
    },
    cleanup: () => {},
  };
}

export async function runInteractiveRebase(
  executor: GitExecutor,
  repoPath: string,
  baseArg: string,
  items: RebaseTodoItem[],
  helperScriptPath: string,
): Promise<void> {
  const plan = buildRebasePlan(items);
  const statePath = path.join(os.tmpdir(), `git-orbit-rebase-${randomUUID()}.json`);
  fs.writeFileSync(statePath, JSON.stringify(plan, null, 2), 'utf8');

  const launcher = createGitEditorLauncher(helperScriptPath, {
    GIT_ORBIT_REBASE_STATE: statePath,
  });

  const args = baseArg === '--root' ? ['rebase', '-i', '--root'] : ['rebase', '-i', baseArg];

  try {
    await executor.exec(args, {
      cwd: repoPath,
      env: launcher.env,
    });
  } finally {
    launcher.cleanup();
    if (fs.existsSync(statePath)) {
      try {
        fs.unlinkSync(statePath);
      } catch {
        // ignore cleanup error
      }
    }
  }
}
