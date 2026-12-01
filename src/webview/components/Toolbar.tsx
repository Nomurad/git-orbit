import React, { useEffect, useMemo, useRef, useState } from 'react';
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
  const [repoDropdownOpen, setRepoDropdownOpen] = useState(false);
  const [repoSearch, setRepoSearch] = useState('');
  const [highlightIdx, setHighlightIdx] = useState(0);

  const repoPickerRef = useRef<HTMLDivElement>(null);
  const repoInputRef = useRef<HTMLInputElement>(null);

  const activeRepo = state.repos.find((r) => r.path === state.activeRepoPath);

  const filteredRepos = useMemo(() => {
    const q = repoSearch.trim().toLowerCase();
    if (!q) {
      return state.repos;
    }
    return state.repos.filter(
      (r) =>
        r.name.toLowerCase().includes(q) ||
        r.path.toLowerCase().includes(q) ||
        (r.currentBranch && r.currentBranch.toLowerCase().includes(q)),
    );
  }, [state.repos, repoSearch]);

  useEffect(() => {
    setHighlightIdx(0);
  }, [repoSearch, repoDropdownOpen]);

  useEffect(() => {
    if (!repoDropdownOpen) {
      return;
    }
    requestAnimationFrame(() => {
      repoInputRef.current?.focus();
    });
    const onMouseDown = (e: MouseEvent) => {
      if (repoPickerRef.current && !repoPickerRef.current.contains(e.target as Node)) {
        setRepoDropdownOpen(false);
      }
    };
    window.addEventListener('mousedown', onMouseDown);
    return () => window.removeEventListener('mousedown', onMouseDown);
  }, [repoDropdownOpen]);

  const selectRepository = (repoPath: string) => {
    setRepoDropdownOpen(false);
    setRepoSearch('');
    if (repoPath !== state.activeRepoPath) {
      postToExtension({ type: 'selectRepo', repoPath });
    }
  };

  const handleRepoSearchKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      setRepoDropdownOpen(false);
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightIdx((prev) => Math.min(Math.max(0, filteredRepos.length - 1), prev + 1));
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightIdx((prev) => Math.max(0, prev - 1));
      return;
    }
    if (e.key === 'Enter' && filteredRepos[highlightIdx]) {
      e.preventDefault();
      selectRepository(filteredRepos[highlightIdx].path);
    }
  };

  const closeMenus = () => setOpenMenu(null);

  return (
    <header className="orbit-toolbar" onMouseLeave={closeMenus}>
      <div className="orbit-toolbar-left">
        {state.repos.length > 1 ? (
          <div className="orbit-repo-picker" ref={repoPickerRef}>
            <button
              type="button"
              className={`orbit-repo-trigger ${repoDropdownOpen ? 'open' : ''}`}
              onClick={() => setRepoDropdownOpen((prev) => !prev)}
              title={activeRepo?.path ?? state.activeRepoPath}
            >
              <span className="orbit-repo-trigger-label">
                {activeRepo?.isSubmodule ? '↳ ' : '📁 '}
                {activeRepo?.name ?? state.activeRepoPath}
              </span>
              <span className="orbit-repo-count-badge">{state.repos.length}</span>
              <span className="orbit-caret">▾</span>
            </button>

            {repoDropdownOpen && (
              <div className="orbit-repo-popover">
                <div className="orbit-repo-search-wrap">
                  <input
                    ref={repoInputRef}
                    type="text"
                    className="orbit-input orbit-repo-search-input"
                    placeholder={dict.repoSearchPlaceholder}
                    value={repoSearch}
                    onChange={(e) => setRepoSearch(e.target.value)}
                    onKeyDown={handleRepoSearchKeyDown}
                  />
                </div>
                <div className="orbit-repo-options-list">
                  {filteredRepos.length === 0 ? (
                    <div className="orbit-muted pad">{dict.noMatchingRepos}</div>
                  ) : (
                    filteredRepos.map((r, idx) => {
                      const isCurrent = r.path === state.activeRepoPath;
                      const isHighlighted = idx === highlightIdx;
                      return (
                        <button
                          key={r.path}
                          type="button"
                          className={`orbit-repo-option ${isCurrent ? 'current' : ''} ${isHighlighted ? 'highlighted' : ''}`}
                          onMouseEnter={() => setHighlightIdx(idx)}
                          onClick={() => selectRepository(r.path)}
                          title={r.path}
                        >
                          <span className="orbit-repo-option-name">
                            {isCurrent ? (
                              <span className="orbit-current-star">●</span>
                            ) : (
                              <span className="orbit-branch-icon">{r.isSubmodule ? '↳' : '📁'}</span>
                            )}
                            <span>{r.name}</span>
                          </span>
                          {r.currentBranch && (
                            <span className="orbit-mini-badge">{r.currentBranch}</span>
                          )}
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            )}
          </div>
        ) : (
          activeRepo && (
            <span className="orbit-single-repo-label" title={activeRepo.path}>
              📁 {activeRepo.name}
            </span>
          )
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
                onClick={() => {
                  closeMenus();
                  postToExtension({ type: 'push', forceWithLease: true });
                }}
                className="danger"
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
