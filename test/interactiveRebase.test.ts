import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { GitExecutor } from '../src/extension/git/gitExecutor';
import {
  buildRebasePlan,
  getInteractiveRebaseRange,
  runInteractiveRebase,
} from '../src/extension/git/interactiveRebase';
import type { RebaseTodoItem } from '../src/shared/types';

const tempDirs: string[] = [];

function makeTempRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'git-orbit-irebase-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe('interactiveRebase', () => {
  it('builds exact todoLines and messageQueue for reword + squash + fixup + drop', () => {
    const items: RebaseTodoItem[] = [
      {
        sha: '111',
        shortSha: '111',
        subject: 'First',
        body: '',
        authorName: 'A',
        authorDate: '',
        action: 'reword',
        newMessage: 'First Renamed',
      },
      {
        sha: '222',
        shortSha: '222',
        subject: 'Second',
        body: '',
        authorName: 'A',
        authorDate: '',
        action: 'pick',
      },
      {
        sha: '333',
        shortSha: '333',
        subject: 'Third',
        body: '',
        authorName: 'A',
        authorDate: '',
        action: 'squash',
        newMessage: 'Combined Second + Third',
      },
      {
        sha: '444',
        shortSha: '444',
        subject: 'Fourth',
        body: '',
        authorName: 'A',
        authorDate: '',
        action: 'drop',
      },
    ];

    const plan = buildRebasePlan(items);
    expect(plan.todoLines).toEqual([
      'reword 111',
      'pick 222',
      'squash 333',
      'drop 444',
    ]);
    expect(plan.messageQueue).toEqual(['First Renamed', 'Combined Second + Third']);
  });

  it('rejects leading squash when there is no previous commit', () => {
    const items: RebaseTodoItem[] = [
      {
        sha: '111',
        shortSha: '111',
        subject: 'First',
        body: '',
        authorName: 'A',
        authorDate: '',
        action: 'squash',
      },
    ];
    expect(() => buildRebasePlan(items)).toThrow();
  });

  it('executes non-interactive reorder + reword + squash + drop end-to-end against real Git', async () => {
    const repo = makeTempRepo();
    const executor = new GitExecutor();
    const helperPath = path.resolve(__dirname, '../src/extension/scripts/rebaseEditorHelper.cjs');

    await executor.exec(['init', '-b', 'main'], { cwd: repo });
    await executor.exec(['config', 'user.name', 'Rebase Tester'], { cwd: repo });
    await executor.exec(['config', 'user.email', 'rebase@example.com'], { cwd: repo });

    const commitFile = async (file: string, content: string, msg: string) => {
      fs.writeFileSync(path.join(repo, file), content, 'utf8');
      await executor.exec(['add', file], { cwd: repo });
      await executor.exec(['commit', '-m', msg], { cwd: repo });
      const rev = await executor.exec(['rev-parse', 'HEAD'], { cwd: repo });
      return rev.stdout.trim();
    };

    await commitFile('base.txt', 'base\n', 'Base commit');
    const c1 = await commitFile('a.txt', 'a1\n', 'Commit A');
    await commitFile('b.txt', 'b1\n', 'Commit B');
    await commitFile('c.txt', 'c1\n', 'Commit C');
    await commitFile('trash.txt', 'temp\n', 'Commit DropMe');

    const range = await getInteractiveRebaseRange(executor, repo, c1);
    expect(range.commits.map((c) => c.subject)).toEqual([
      'Commit A',
      'Commit B',
      'Commit C',
      'Commit DropMe',
    ]);

    // Reorder & transform:
    // 1. Commit C -> reword to "Commit C (First Now)"
    // 2. Commit A -> pick
    // 3. Commit B -> squash into A with message "Commit A+B Unified"
    // 4. Commit DropMe -> drop
    const [itemA, itemB, itemC, itemDrop] = range.commits;
    const edited: RebaseTodoItem[] = [
      { ...itemC, action: 'reword', newMessage: 'Commit C (First Now)' },
      { ...itemA, action: 'pick' },
      { ...itemB, action: 'squash', newMessage: 'Commit A+B Unified' },
      { ...itemDrop, action: 'drop' },
    ];

    await runInteractiveRebase(executor, repo, range.baseArg, edited, helperPath);

    const logAfter = await executor.exec(['log', '--reverse', '--format=%s'], { cwd: repo });
    const subjects = logAfter.stdout.trim().split(/\r?\n/);
    expect(subjects).toEqual([
      'Base commit',
      'Commit C (First Now)',
      'Commit A+B Unified',
    ]);
    expect(fs.existsSync(path.join(repo, 'trash.txt'))).toBe(false);
    expect(fs.existsSync(path.join(repo, 'a.txt'))).toBe(true);
    expect(fs.existsSync(path.join(repo, 'b.txt'))).toBe(true);
    expect(fs.existsSync(path.join(repo, 'c.txt'))).toBe(true);
  });
});
