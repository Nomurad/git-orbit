import React, { useState } from 'react';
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

  const toggle = (key: string) => setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }));

  const localBranches = state.branches.filter((b) => !b.isRemote);
  const remoteBranches = state.branches.filter((b) => b.isRemote);
  const selectedBranches = state.filter.branches ?? [];

  const selectBranchFilter = (branchRef?: string) => {
    if (!branchRef) {
      postToExtension({ type: 'setFilter', filter: { ...state.filter, branches: undefined } });
      return;
    }
    postToExtension({ type: 'setFilter', filter: { ...state.filter, branches: [branchRef] } });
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

  return (
    <aside className="orbit-left-pane">
      <button
        type="button"
        className={`orbit-tree-item all-branches ${selectedBranches.length === 0 ? 'selected' : ''}`}
        onClick={() => selectBranchFilter(undefined)}
      >
        <span>◎ {dict.allBranches}</span>
      </button>

      {/* Local Branches */}
      <div className="orbit-tree-section">
        <div className="orbit-tree-header" onClick={() => toggle('local')}>
          <span>{collapsed.local ? '▸' : '▾'} {dict.localBranches}</span>
          <span className="orbit-count">{localBranches.length}</span>
        </div>
        {!collapsed.local &&
          localBranches.map((b) => (
            <button
              key={b.name}
              type="button"
              className={`orbit-tree-item ${selectedBranches.includes(b.shortName) ? 'selected' : ''}`}
              onClick={() => selectBranchFilter(b.shortName)}
              onDoubleClick={() => !b.current && postToExtension({ type: 'checkout', target: b.name })}
              onContextMenu={(e) => openBranchMenu(e, b)}
              title={`${b.shortName} (double-click to checkout)`}
            >
              <span className="orbit-tree-label">
                {b.current ? <span className="orbit-current-star">●</span> : <span className="orbit-branch-icon">⎇</span>}
                {b.shortName}
              </span>
              {(b.ahead > 0 || b.behind > 0) && (
                <span className="orbit-mini-badge">
                  {b.ahead > 0 ? `↑${b.ahead}` : ''}
                  {b.behind > 0 ? `↓${b.behind}` : ''}
                </span>
              )}
            </button>
          ))}
      </div>

      {/* Remote Branches */}
      <div className="orbit-tree-section">
        <div className="orbit-tree-header" onClick={() => toggle('remote')}>
          <span>{collapsed.remote ? '▸' : '▾'} {dict.remoteBranches}</span>
          <span className="orbit-count">{remoteBranches.length}</span>
        </div>
        {!collapsed.remote &&
          remoteBranches.map((b) => (
            <button
              key={b.name}
              type="button"
              className={`orbit-tree-item ${selectedBranches.includes(b.shortName) ? 'selected' : ''}`}
              onClick={() => selectBranchFilter(b.shortName)}
              onDoubleClick={() => postToExtension({ type: 'checkout', target: b.name })}
              onContextMenu={(e) => openBranchMenu(e, b)}
            >
              <span className="orbit-tree-label">☁ {b.shortName}</span>
            </button>
          ))}
      </div>

      {/* Tags */}
      <div className="orbit-tree-section">
        <div className="orbit-tree-header" onClick={() => toggle('tags')}>
          <span>{collapsed.tags ? '▸' : '▾'} {dict.tags}</span>
          <span className="orbit-count">{state.tags.length}</span>
        </div>
        {!collapsed.tags &&
          state.tags.map((tag) => (
            <button
              key={tag.name}
              type="button"
              className={`orbit-tree-item ${selectedBranches.includes(tag.name) ? 'selected' : ''}`}
              onClick={() => selectBranchFilter(tag.name)}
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
            >
              <span className="orbit-tree-label">🏷 {tag.name}</span>
            </button>
          ))}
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
    </aside>
  );
};
