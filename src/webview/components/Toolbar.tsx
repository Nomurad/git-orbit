import React, { useState } from 'react';
import { t } from '../../shared/i18n';
import type { LocaleCode } from '../../shared/protocol';
import type { RepositoryState } from '../../shared/types';
import { postToExtension } from '../hooks/useVscodeApi';

interface ToolbarProps {
  state: RepositoryState;
  locale: LocaleCode;
  busy: boolean;
  busyLabel?: string;
}

export const Toolbar: React.FC<ToolbarProps> = ({ state, locale, busy, busyLabel }) => {
  const dict = t(locale);
  const [openMenu, setOpenMenu] = useState<'fetch' | 'pull' | 'push' | null>(null);

  const activeRepo = state.repos.find((r) => r.path === state.activeRepoPath);

  const closeMenus = () => setOpenMenu(null);

  return (
    <header className="orbit-toolbar" onMouseLeave={closeMenus}>
      <div className="orbit-toolbar-left">
        {state.repos.length > 1 && (
          <select
            className="orbit-select"
            value={state.activeRepoPath}
            onChange={(e) => postToExtension({ type: 'selectRepo', repoPath: e.target.value })}
            title="Active Repository / Submodule"
          >
            {state.repos.map((r) => (
              <option key={r.path} value={r.path}>
                {r.isSubmodule ? `↳ ${r.name}` : r.name}
              </option>
            ))}
          </select>
        )}

        {activeRepo?.isSubmodule && activeRepo.parentPath && (
          <button
            type="button"
            className="orbit-btn ghost"
            onClick={() => postToExtension({ type: 'selectRepo', repoPath: activeRepo.parentPath! })}
          >
            ↑ {dict.parentRepo}
          </button>
        )}

        <span className="orbit-branch-indicator" title="Current Branch">
          <span className="orbit-dot" />
          {state.currentBranch ?? (state.headSha ? `Detached (${state.headSha.slice(0, 7)})` : 'unborn')}
          {(state.ahead > 0 || state.behind > 0) && (
            <span className="orbit-sync-counts">
              {state.ahead > 0 ? `↑${state.ahead}` : ''}
              {state.ahead > 0 && state.behind > 0 ? ' ' : ''}
              {state.behind > 0 ? `↓${state.behind}` : ''}
            </span>
          )}
        </span>
      </div>

      <div className="orbit-toolbar-actions">
        {/* Fetch Split Button */}
        <div className="orbit-split-group">
          <button
            type="button"
            className="orbit-btn"
            disabled={busy}
            onClick={() => postToExtension({ type: 'fetch', prune: false })}
          >
            Fetch
          </button>
          <button
            type="button"
            className="orbit-btn split-caret"
            disabled={busy}
            onClick={() => setOpenMenu(openMenu === 'fetch' ? null : 'fetch')}
          >
            ▾
          </button>
          {openMenu === 'fetch' && (
            <div className="orbit-dropdown">
              <button
                type="button"
                onClick={() => {
                  closeMenus();
                  postToExtension({ type: 'fetch', prune: false });
                }}
              >
                Fetch (--all)
              </button>
              <button
                type="button"
                onClick={() => {
                  closeMenus();
                  postToExtension({ type: 'fetch', prune: true });
                }}
              >
                Fetch (--prune)
              </button>
            </div>
          )}
        </div>

        {/* Pull Split Button */}
        <div className="orbit-split-group">
          <button
            type="button"
            className="orbit-btn"
            disabled={busy}
            onClick={() => postToExtension({ type: 'pull', rebase: false })}
          >
            Pull {state.behind > 0 ? `↓${state.behind}` : ''}
          </button>
          <button
            type="button"
            className="orbit-btn split-caret"
            disabled={busy}
            onClick={() => setOpenMenu(openMenu === 'pull' ? null : 'pull')}
          >
            ▾
          </button>
          {openMenu === 'pull' && (
            <div className="orbit-dropdown">
              <button
                type="button"
                onClick={() => {
                  closeMenus();
                  postToExtension({ type: 'pull', rebase: false });
                }}
              >
                Pull (Merge)
              </button>
              <button
                type="button"
                onClick={() => {
                  closeMenus();
                  postToExtension({ type: 'pull', rebase: true });
                }}
              >
                Pull (--rebase)
              </button>
            </div>
          )}
        </div>

        {/* Push Split Button */}
        <div className="orbit-split-group">
          <button
            type="button"
            className="orbit-btn primary"
            disabled={busy}
            onClick={() => postToExtension({ type: 'push', forceWithLease: false })}
          >
            Push {state.ahead > 0 ? `↑${state.ahead}` : ''}
          </button>
          <button
            type="button"
            className="orbit-btn primary split-caret"
            disabled={busy}
            onClick={() => setOpenMenu(openMenu === 'push' ? null : 'push')}
          >
            ▾
          </button>
          {openMenu === 'push' && (
            <div className="orbit-dropdown right">
              <button
                type="button"
                onClick={() => {
                  closeMenus();
                  postToExtension({ type: 'push', forceWithLease: false });
                }}
              >
                Push {!state.hasUpstream ? '(--set-upstream)' : ''}
              </button>
              <button
                type="button"
                className="danger"
                onClick={() => {
                  closeMenus();
                  postToExtension({ type: 'push', forceWithLease: true });
                }}
              >
                Push (--force-with-lease)
              </button>
            </div>
          )}
        </div>

        <button
          type="button"
          className="orbit-btn ghost"
          disabled={busy}
          onClick={() => postToExtension({ type: 'refresh' })}
          title={dict.refresh}
        >
          ↻
        </button>

        <button
          type="button"
          className="orbit-btn ghost"
          onClick={() => postToExtension({ type: 'openOutput' })}
          title={dict.outputLog}
        >
          {dict.outputLog}
        </button>

        {busy && <span className="orbit-busy-pill">{busyLabel || dict.loading}</span>}
      </div>
    </header>
  );
};
