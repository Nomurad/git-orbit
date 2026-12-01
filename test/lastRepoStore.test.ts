import { describe, expect, it } from 'vitest';
import {
  LAST_ACTIVE_REPO_KEY,
  LastRepoStore,
  type MementoLike,
} from '../src/extension/git/lastRepoStore';

function createMemoryMemento(initial: Record<string, unknown> = {}): MementoLike {
  const map = new Map<string, unknown>(Object.entries(initial));
  return {
    get<T>(key: string): T | undefined {
      return map.get(key) as T | undefined;
    },
    async update(key: string, value: unknown): Promise<void> {
      map.set(key, value);
    },
  };
}

describe('LastRepoStore (workspace-isolated)', () => {
  it('restores the saved repository from workspaceState', () => {
    const wsState = createMemoryMemento({
      [LAST_ACTIVE_REPO_KEY]: 'e:\\repos\\project-b',
    });
    const store = new LastRepoStore(wsState);
    const repos = [{ path: 'e:\\repos\\project-a' }, { path: 'e:\\repos\\project-b' }];

    expect(store.resolveInitialRepo(repos)).toBe('e:\\repos\\project-b');
  });

  it('keeps separate workspaces strictly isolated from each other', async () => {
    const parentWsState = createMemoryMemento();
    const singleRepoWsState = createMemoryMemento();

    const parentStore = new LastRepoStore(parentWsState);
    const singleStore = new LastRepoStore(singleRepoWsState);

    await parentStore.saveLastRepo('e:\\repos\\alpha');
    await singleStore.saveLastRepo('e:\\repos\\beta');

    const parentRepos = [{ path: 'e:\\repos\\alpha' }, { path: 'e:\\repos\\beta' }];
    // Opening beta in another window must NOT overwrite parentWsState's memory of alpha
    expect(parentStore.resolveInitialRepo(parentRepos)).toBe('e:\\repos\\alpha');
  });

  it('matches Windows drive-letter casing and slash differences', () => {
    const wsState = createMemoryMemento({
      [LAST_ACTIVE_REPO_KEY]: 'E:/repos/work/my-app/',
    });
    const store = new LastRepoStore(wsState);
    const repos = [{ path: 'e:\\repos\\other' }, { path: 'e:\\repos\\work\\my-app' }];

    expect(store.resolveInitialRepo(repos)).toBe('e:\\repos\\work\\my-app');
  });

  it('falls back to repos[0] when saved repo no longer exists or returns undefined when empty', () => {
    const wsState = createMemoryMemento({
      [LAST_ACTIVE_REPO_KEY]: 'e:\\repos\\deleted-repo',
    });
    const store = new LastRepoStore(wsState);

    expect(store.resolveInitialRepo([{ path: 'e:\\repos\\first' }])).toBe('e:\\repos\\first');
    expect(store.resolveInitialRepo([])).toBeUndefined();
  });
});
