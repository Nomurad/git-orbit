import React, { useEffect, useMemo, useRef, useState } from 'react';
import { compileBranchMatcher, type BranchFilterMode } from '../../shared/branchMatcher';
import { selectBranchRange, toggleBranchSelection } from '../../shared/branchSelection';
import { t } from '../../shared/i18n';
import type { LocaleCode } from '../../shared/protocol';
import type { BranchInfo, RepositoryState, SubmoduleInfo } from '../../shared/types';
import { postToExtension } from '../hooks/useVscodeApi';
import type { ContextMenuItem } from './ContextMenu';

interface LeftSidebarProps {
  state: RepositoryState;
  locale: LocaleCode;
  onOpenContextMenu: (x: number, y: number, items: ContextMenuItem[]) => void;
}

export const LeftSidebar: React.FC<LeftSidebarProps> = ({ state, locale, onOpenContextMenu }) => {
  const dict = t(locale);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [branchQuery, setBranchQuery] = useState('');
  const [filterMode, setFilterMode] = useState<BranchFilterMode>('glob');

  const toggle = (key: string) => setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }));

  const matcher = useMemo(
    () => compileBranchMatcher(branchQuery, filterMode),
    [branchQuery, filterMode],
  );

  const allLocalBranches = useMemo(
    () => state.branches.filter((b) => !b.isRemote),
    [state.branches],
  );
  const allRemoteBranches = useMemo(
    () => state.branches.filter((b) => b.isRemote),
    [state.branches],
  );

  const localBranches = useMemo(
    () =>
      matcher.isActive
        ? allLocalBranches.filter((b) => matcher.matchBranch(b.shortName))
        : allLocalBranches,
    [allLocalBranches, matcher],
  );

  const remoteBranches = useMemo(
    () =>
      matcher.isActive
        ? allRemoteBranches.filter((b) => matcher.matchBranch(b.shortName, b.remoteName))
        : allRemoteBranches,
    [allRemoteBranches, matcher],
  );

  const filteredTags = useMemo(
    () =>
      matcher.isActive
        ? state.tags.filter((tag) => matcher.matchText(tag.name))
        : state.tags,
    [state.tags, matcher],
  );

  const propSelectedBranches = state.filter.branches ?? [];
  const [optimisticBranches, setOptimisticBranches] = useState<string[] | undefined>(undefined);
  const selectedBranches = optimisticBranches ?? propSelectedBranches;
  const lastAnchorRef = useRef<string | undefined>(undefined);

  useEffect(() => {
    setOptimisticBranches(undefined);
    lastAnchorRef.current = undefined;
  }, [state.activeRepoPath]);

  useEffect(() => {
    if (!optimisticBranches) {
      return;
    }
    if (propSelectedBranches.join('\x00') === optimisticBranches.join('\x00')) {
      setOptimisticBranches(undefined);
      return;
    }
    const timer = setTimeout(() => {
      setOptimisticBranches(undefined);
    }, 1500);
    return () => clearTimeout(timer);
  }, [propSelectedBranches, optimisticBranches]);

  const applyBranchSelection = (next: string[]) => {
    const deduped = Array.from(new Set(next));
    setOptimisticBranches(deduped);
    postToExtension({
      type: 'setFilter',
      filter: {
        ...state.filter,
        branches: deduped.length > 0 ? deduped : undefined,
      },
    });
  };

  const handleRowClick = (e: React.MouseEvent, ref: string) => {
    if (e.shiftKey) {
      applyBranchSelection(
        selectBranchRange(
          selectedBranches,
          visibleSelectableRefs,
          lastAnchorRef.current,
          ref,
          e.ctrlKey || e.metaKey,
        ),
      );
      return;
    }
    if (e.ctrlKey || e.metaKey) {
      lastAnchorRef.current = ref;
      applyBranchSelection(toggleBranchSelection(selectedBranches, ref));
      return;
    }
    lastAnchorRef.current = ref;
    applyBranchSelection([ref]);
  };

  const handleCheckboxClick = (e: React.MouseEvent, ref: string) => {
    e.stopPropagation();
    if (e.shiftKey) {
      applyBranchSelection(
        selectBranchRange(selectedBranches, visibleSelectableRefs, lastAnchorRef.current, ref, true),
      );
      return;
    }
    lastAnchorRef.current = ref;
    applyBranchSelection(toggleBranchSelection(selectedBranches, ref));
  };

  const handleRowKeyDown = (e: React.KeyboardEvent<HTMLDivElement>, ref: string) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        lastAnchorRef.current = ref;
        applyBranchSelection(toggleBranchSelection(selectedBranches, ref));
      } else if (e.shiftKey) {
        applyBranchSelection(
          selectBranchRange(
            selectedBranches,
            visibleSelectableRefs,
            lastAnchorRef.current,
            ref,
            false,
          ),
        );
      } else {
        lastAnchorRef.current = ref;
        applyBranchSelection([ref]);
      }
    }
  };

  const handleClearSelection = () => {
    lastAnchorRef.current = undefined;
    applyBranchSelection([]);
  };

  const openBranchMenu = (e: React.MouseEvent, b: BranchInfo) => {
    e.preventDefault();
    const curLabel = state.currentBranch ?? 'HEAD';
    const items: ContextMenuItem[] = [
      {
        label: dict.ctxCheckout,
        disabled: b.current,
        onClick: () => postToExtension({ type: 'checkout', target: b.name }),
      },
      {
        label: dict.ctxNewBranchHere,
        onClick: () => postToExtension({ type: 'createBranch', startPoint: b.shortName }),
      },
      { separator: true },
      {
        label: dict.ctxMergeIntoCurrent(curLabel),
        disabled: b.current,
        onClick: () => postToExtension({ type: 'merge', target: b.shortName, mode: 'default' }),
      },
      {
        label: dict.ctxMergeNoFf,
        disabled: b.current,
        onClick: () => postToExtension({ type: 'merge', target: b.shortName, mode: 'no-ff' }),
      },
      {
        label: dict.ctxMergeSquash,
        disabled: b.current,
        onClick: () => postToExtension({ type: 'merge', target: b.shortName, mode: 'squash' }),
      },
      { separator: true },
      {
        label: dict.ctxRebaseCurrentOnto(curLabel),
        disabled: b.current,
        onClick: () => postToExtension({ type: 'rebase', onto: b.shortName }),
      },
    ];

    if (!b.isRemote) {
      items.push(
        { separator: true },
        {
          label: dict.ctxRenameBranch,
          onClick: () => postToExtension({ type: 'renameBranch', oldName: b.shortName }),
        },
        {
          label: dict.ctxDeleteBranch,
          danger: true,
          disabled: b.current,
          onClick: () => postToExtension({ type: 'deleteBranch', name: b.name, isRemote: false }),
        },
      );
    } else {
      items.push(
        { separator: true },
        {
          label: dict.ctxDeleteBranch,
          danger: true,
          onClick: () =>
            postToExtension({
              type: 'deleteBranch',
              name: b.name,
              isRemote: true,
              remoteName: b.remoteName,
            }),
        },
      );
    }

    onOpenContextMenu(e.clientX, e.clientY, items);
  };

  const openSubmoduleMenu = (e: React.MouseEvent, sub: SubmoduleInfo) => {
    e.preventDefault();
    const canSwitch = sub.status !== 'uninitialized';
    const items: ContextMenuItem[] = [
      {
        label: dict.ctxSubmoduleOpenLog,
        disabled: !canSwitch,
        onClick: () => postToExtension({ type: 'selectRepo', repoPath: sub.fullPath }),
      },
      { separator: true },
      {
        label: dict.ctxSubmoduleInit,
        onClick: () => postToExtension({ type: 'submoduleAction', submodulePath: sub.path, action: 'init' }),
      },
      {
        label: dict.ctxSubmoduleUpdate,
        onClick: () => postToExtension({ type: 'submoduleAction', submodulePath: sub.path, action: 'update' }),
      },
      {
        label: dict.ctxSubmoduleSync,
        onClick: () => postToExtension({ type: 'submoduleAction', submodulePath: sub.path, action: 'sync' }),
      },
      {
        label: dict.ctxSubmoduleRemote,
        onClick: () =>
          postToExtension({ type: 'submoduleAction', submodulePath: sub.path, action: 'remoteUpdate' }),
      },
    ];
    onOpenContextMenu(e.clientX, e.clientY, items);
  };

  const submoduleBadgeLabel = (status: SubmoduleInfo['status']) => {
    switch (status) {
      case 'clean':
        return dict.subStatusClean;
      case 'uninitialized':
        return dict.subStatusUninitialized;
      case 'mismatch':
        return dict.subStatusMismatch;
      case 'dirty':
        return dict.subStatusDirty;
      case 'conflict':
        return dict.subStatusConflict;
    }
  };

  const formatSectionCount = (filteredLen: number, totalLen: number) =>
    matcher.isActive ? `${filteredLen}/${totalLen}` : `${totalLen}`;

  const isLocalOpen = matcher.isActive ? localBranches.length > 0 && !collapsed.local : !collapsed.local;
  const isRemoteOpen = matcher.isActive ? remoteBranches.length > 0 && !collapsed.remote : !collapsed.remote;
  const isTagsOpen = matcher.isActive ? filteredTags.length > 0 && !collapsed.tags : !collapsed.tags;

  const visibleSelectableRefs = useMemo(() => {
    const refs: string[] = [];
    if (isLocalOpen) {
      for (const b of localBranches) {
        refs.push(b.shortName);
      }
    }
    if (isRemoteOpen) {
      for (const b of remoteBranches) {
        refs.push(b.shortName);
      }
    }
    if (isTagsOpen) {
      for (const tag of filteredTags) {
        refs.push(tag.name);
      }
    }
    return refs;
  }, [isLocalOpen, isRemoteOpen, isTagsOpen, localBranches, remoteBranches, filteredTags]);

  const matchingRefs = useMemo(() => {
    const set = new Set<string>();
    for (const b of localBranches) {
      set.add(b.shortName);
    }
    for (const b of remoteBranches) {
      set.add(b.shortName);
    }
    for (const tag of filteredTags) {
      set.add(tag.name);
    }
    return Array.from(set);
  }, [localBranches, remoteBranches, filteredTags]);

  const totalMatches = localBranches.length + remoteBranches.length + filteredTags.length;

  return (
    <aside className="orbit-left-pane">
      {/* Top Branch Filter Bar (Glob / RegExp) */}
      <div className="orbit-branch-filter-bar">
        <div className={`orbit-branch-filter-box ${matcher.error ? 'has-error' : ''}`}>
          <input
            type="text"
            className="orbit-branch-filter-input"
            placeholder={
              filterMode === 'regex'
                ? dict.branchFilterRegexPlaceholder
                : dict.branchFilterGlobPlaceholder
            }
            value={branchQuery}
            onChange={(e) => setBranchQuery(e.target.value)}
            title={
              matcher.error ||
              (filterMode === 'regex' ? dict.branchFilterRegexHint : dict.branchFilterGlobHint)
            }
          />
          {branchQuery && (
            <button
              type="button"
              className="orbit-branch-clear-btn"
              onClick={() => setBranchQuery('')}
              title={dict.clearFilters}
            >
              ✕
            </button>
          )}
          <button
            type="button"
            className={`orbit-mode-chip ${filterMode === 'glob' ? 'active' : ''}`}
            onClick={() => setFilterMode('glob')}
            title={dict.branchFilterGlobHint}
          >
            *
          </button>
          <button
            type="button"
            className={`orbit-mode-chip ${filterMode === 'regex' ? 'active' : ''}`}
            onClick={() => setFilterMode('regex')}
            title={dict.branchFilterRegexHint}
          >
            .*
          </button>
        </div>
        {matcher.error && <div className="orbit-branch-filter-error">{matcher.error}</div>}
        {matcher.isActive && !matcher.error && matchingRefs.length > 0 && (
          <div className="orbit-branch-filter-actions">
            <button
              type="button"
              className="orbit-branch-match-btn"
              onClick={() => applyBranchSelection(matchingRefs)}
            >
              {dict.selectMatchingBranches(matchingRefs.length)}
            </button>
          </div>
        )}
      </div>

      {/* Selected Branches Summary Bar */}
      {selectedBranches.length > 0 && (
        <div className="orbit-branch-selection-bar">
          <div className="orbit-branch-selection-header">
            <span>{dict.selectedBranchesCount(selectedBranches.length)}</span>
            <button
              type="button"
              className="orbit-branch-selection-clear"
              onClick={handleClearSelection}
            >
              {dict.clearFilters}
            </button>
          </div>
          <div className="orbit-selected-branch-chips">
            {selectedBranches.map((ref) => (
              <span key={ref} className="orbit-selected-chip" title={ref}>
                <span className="orbit-selected-chip-label">{ref}</span>
                <button
                  type="button"
                  className="orbit-selected-chip-remove"
                  onClick={() => applyBranchSelection(toggleBranchSelection(selectedBranches, ref))}
                  aria-label={`Remove ${ref}`}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Scrollable Tree Content */}
      <div className="orbit-left-scroll">
        <button
          type="button"
          className={`orbit-tree-item all-branches ${selectedBranches.length === 0 ? 'selected' : ''}`}
          onClick={handleClearSelection}
        >
          <span>◎ {dict.allBranches}</span>
        </button>

        {matcher.isActive && !matcher.error && totalMatches === 0 && (
          <div className="orbit-muted pad">{dict.noMatchingBranches}</div>
        )}

        {/* Local Branches */}
        <div className="orbit-tree-section">
          <div className="orbit-tree-header" onClick={() => toggle('local')}>
            <span>{!isLocalOpen ? '▸' : '▾'} {dict.localBranches}</span>
            <span className="orbit-count">
              {formatSectionCount(localBranches.length, allLocalBranches.length)}
            </span>
          </div>
          {isLocalOpen &&
            localBranches.map((b) => {
              const isSelected = selectedBranches.includes(b.shortName);
              return (
                <div
                  key={b.name}
                  role="button"
                  tabIndex={0}
                  className={`orbit-tree-item ${isSelected ? 'selected' : ''}`}
                  onClick={(e) => handleRowClick(e, b.shortName)}
                  onKeyDown={(e) => handleRowKeyDown(e, b.shortName)}
                  onDoubleClick={() => !b.current && postToExtension({ type: 'checkout', target: b.name })}
                  onContextMenu={(e) => openBranchMenu(e, b)}
                  title={`${b.shortName} — ${dict.branchRowHint}`}
                >
                  <span className="orbit-tree-main">
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={isSelected}
                      aria-label={b.shortName}
                      className={`orbit-branch-check ${isSelected ? 'checked' : ''}`}
                      onClick={(e) => handleCheckboxClick(e, b.shortName)}
                      onDoubleClick={(e) => e.stopPropagation()}
                      title={dict.branchMultiSelectHint}
                    >
                      {isSelected ? '✓' : ''}
                    </button>
                    <span className="orbit-tree-label">
                      {b.current ? (
                        <span className="orbit-current-star">●</span>
                      ) : (
                        <span className="orbit-branch-icon">⎇</span>
                      )}
                      {b.shortName}
                    </span>
                  </span>
                  {(b.ahead > 0 || b.behind > 0) && (
                    <span className="orbit-mini-badge">
                      {b.ahead > 0 ? `↑${b.ahead}` : ''}
                      {b.behind > 0 ? `↓${b.behind}` : ''}
                    </span>
                  )}
                </div>
              );
            })}
        </div>

        {/* Remote Branches */}
        <div className="orbit-tree-section">
          <div className="orbit-tree-header" onClick={() => toggle('remote')}>
            <span>{!isRemoteOpen ? '▸' : '▾'} {dict.remoteBranches}</span>
            <span className="orbit-count">
              {formatSectionCount(remoteBranches.length, allRemoteBranches.length)}
            </span>
          </div>
          {isRemoteOpen &&
            remoteBranches.map((b) => {
              const isSelected = selectedBranches.includes(b.shortName);
              return (
                <div
                  key={b.name}
                  role="button"
                  tabIndex={0}
                  className={`orbit-tree-item ${isSelected ? 'selected' : ''}`}
                  onClick={(e) => handleRowClick(e, b.shortName)}
                  onKeyDown={(e) => handleRowKeyDown(e, b.shortName)}
                  onDoubleClick={() => postToExtension({ type: 'checkout', target: b.name })}
                  onContextMenu={(e) => openBranchMenu(e, b)}
                  title={`${b.shortName} — ${dict.branchRowHint}`}
                >
                  <span className="orbit-tree-main">
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={isSelected}
                      aria-label={b.shortName}
                      className={`orbit-branch-check ${isSelected ? 'checked' : ''}`}
                      onClick={(e) => handleCheckboxClick(e, b.shortName)}
                      onDoubleClick={(e) => e.stopPropagation()}
                      title={dict.branchMultiSelectHint}
                    >
                      {isSelected ? '✓' : ''}
                    </button>
                    <span className="orbit-tree-label">☁ {b.shortName}</span>
                  </span>
                </div>
              );
            })}
        </div>

        {/* Tags */}
        <div className="orbit-tree-section">
          <div className="orbit-tree-header" onClick={() => toggle('tags')}>
            <span>{!isTagsOpen ? '▸' : '▾'} {dict.tags}</span>
            <span className="orbit-count">
              {formatSectionCount(filteredTags.length, state.tags.length)}
            </span>
          </div>
          {isTagsOpen &&
            filteredTags.map((tag) => {
              const isSelected = selectedBranches.includes(tag.name);
              return (
                <div
                  key={tag.name}
                  role="button"
                  tabIndex={0}
                  className={`orbit-tree-item ${isSelected ? 'selected' : ''}`}
                  onClick={(e) => handleRowClick(e, tag.name)}
                  onKeyDown={(e) => handleRowKeyDown(e, tag.name)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    onOpenContextMenu(e.clientX, e.clientY, [
                      {
                        label: dict.ctxCheckout,
                        onClick: () => postToExtension({ type: 'checkout', target: tag.name }),
                      },
                      {
                        label: dict.ctxDeleteTag,
                        danger: true,
                        onClick: () => postToExtension({ type: 'deleteTag', name: tag.name }),
                      },
                    ]);
                  }}
                  title={`${tag.name} — ${dict.tagRowHint}`}
                >
                  <span className="orbit-tree-main">
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={isSelected}
                      aria-label={tag.name}
                      className={`orbit-branch-check ${isSelected ? 'checked' : ''}`}
                      onClick={(e) => handleCheckboxClick(e, tag.name)}
                      onDoubleClick={(e) => e.stopPropagation()}
                      title={dict.branchMultiSelectHint}
                    >
                      {isSelected ? '✓' : ''}
                    </button>
                    <span className="orbit-tree-label">🏷 {tag.name}</span>
                  </span>
                </div>
              );
            })}
        </div>

        {/* Stashes */}
        <div className="orbit-tree-section">
          <div className="orbit-tree-header" onClick={() => toggle('stashes')}>
            <span>{collapsed.stashes ? '▸' : '▾'} {dict.stashes}</span>
            <span className="orbit-count">{state.stashes.length}</span>
          </div>
          {!collapsed.stashes &&
            state.stashes.map((st) => (
              <button
                key={st.ref}
                type="button"
                className="orbit-tree-item"
                onClick={() => postToExtension({ type: 'selectCommit', sha: st.sha })}
                onContextMenu={(e) => {
                  e.preventDefault();
                  onOpenContextMenu(e.clientX, e.clientY, [
                    {
                      label: dict.ctxStashPop,
                      onClick: () => postToExtension({ type: 'stashAction', index: st.index, action: 'pop' }),
                    },
                    {
                      label: dict.ctxStashApply,
                      onClick: () => postToExtension({ type: 'stashAction', index: st.index, action: 'apply' }),
                    },
                    { separator: true },
                    {
                      label: dict.ctxStashDrop,
                      danger: true,
                      onClick: () => postToExtension({ type: 'stashAction', index: st.index, action: 'drop' }),
                    },
                  ]);
                }}
                title={`${st.ref}: ${st.message}`}
              >
                <span className="orbit-tree-label">📦 {st.message}</span>
                <span className="orbit-mini-badge">{`#${st.index}`}</span>
              </button>
            ))}
        </div>

        {/* Submodules */}
        {state.submodules.length > 0 && (
          <div className="orbit-tree-section">
            <div className="orbit-tree-header" onClick={() => toggle('submodules')}>
              <span>{collapsed.submodules ? '▸' : '▾'} {dict.submodules}</span>
              <button
                type="button"
                className="orbit-inline-action"
                title={dict.ctxSubmoduleUpdate}
                onClick={(e) => {
                  e.stopPropagation();
                  postToExtension({ type: 'submoduleAction', action: 'update' });
                }}
              >
                ↻
              </button>
            </div>
            {!collapsed.submodules &&
              state.submodules.map((sub) => (
                <button
                  key={sub.path}
                  type="button"
                  className="orbit-tree-item submodule-row"
                  onClick={() => {
                    if (sub.status !== 'uninitialized') {
                      postToExtension({ type: 'selectRepo', repoPath: sub.fullPath });
                    } else {
                      postToExtension({ type: 'submoduleAction', submodulePath: sub.path, action: 'update' });
                    }
                  }}
                  onContextMenu={(e) => openSubmoduleMenu(e, sub)}
                  title={`${sub.path} (${sub.sha.slice(0, 7)})`}
                >
                  <span className="orbit-tree-label">🧩 {sub.path}</span>
                  <span className={`orbit-sub-badge ${sub.status}`}>{submoduleBadgeLabel(sub.status)}</span>
                </button>
              ))}
          </div>
        )}
      </div>
    </aside>
  );
};
