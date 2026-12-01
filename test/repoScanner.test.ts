import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { GitExecutor } from '../src/extension/git/gitExecutor';
import { scanWorkspaceGitRepositories } from '../src/extension/git/repoScanner';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'git-orbit-scan-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    fs.rmSync(d, { recursive: true, force: true });
  }
});

async function initMiniRepo(repoDir: string, branchName: string): Promise<void> {
  fs.mkdirSync(repoDir, { recursive: true });
  const executor = new GitExecutor();
  await executor.exec(['init', '-b', branchName], { cwd: repoDir });
  await executor.exec(['config', 'user.name', 'Scanner Test'], { cwd: repoDir });
  await executor.exec(['config', 'user.email', 'scan@example.com'], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, 'file.txt'), 'hello\n', 'utf8');
  await executor.exec(['add', '.'], { cwd: repoDir });
  await executor.exec(['commit', '-m', 'init'], { cwd: repoDir });
}

describe('scanWorkspaceGitRepositories', () => {
  it('scans up to default depth 2 under a parent folder and skips depth > maxDepth and node_modules', async () => {
    const parentFolder = makeTempDir();

    // Depth 1 repo: <parent>/app-one
    await initMiniRepo(path.join(parentFolder, 'app-one'), 'main');
    // Depth 2 repos with identical basename in different groups: <parent>/work/api & <parent>/personal/api
    await initMiniRepo(path.join(parentFolder, 'work', 'api'), 'develop');
    await initMiniRepo(path.join(parentFolder, 'personal', 'api'), 'feat/auth');
    // Depth 3 repo (should be excluded when maxDepth = 2, included when maxDepth = 3)
    await initMiniRepo(path.join(parentFolder, 'a', 'b', 'too-deep'), 'main');
    // Ignored node_modules repo
    await initMiniRepo(path.join(parentFolder, 'node_modules', 'some-pkg'), 'main');

    const depth2 = scanWorkspaceGitRepositories([parentFolder], 2);
    expect(depth2.map((r) => ({ name: r.name, branch: r.currentBranch }))).toEqual([
      { name: 'app-one', branch: 'main' },
      { name: 'personal/api', branch: 'feat/auth' },
      { name: 'work/api', branch: 'develop' },
    ]);

    const depth3 = scanWorkspaceGitRepositories([parentFolder], 3);
    expect(depth3.map((r) => r.name)).toContain('a/b/too-deep');
  });
});
