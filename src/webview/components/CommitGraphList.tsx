import { useVirtualizer } from '@tanstack/react-virtual';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  isCommitCheckoutDisabled,
  resolveCommitCheckoutPlan,
} from '../../shared/commitCheckout';
import type { CommitComparePair } from '../../shared/commitCompare';
import { computeRowHeight, DEFAULT_FONT_SIZE } from '../../shared/fontSettings';
import { t } from '../../shared/i18n';
import type { LocaleCode } from '../../shared/protocol';
import { WORKING_TREE_SHA, type GitCommit, type RepositoryState } from '../../shared/types';
import {
  computeOrbitLayout,
  GRAPH_PADDING_X,
  LANE_WIDTH,
  laneToX,
  ORBIT_COLORS,
  segmentToSvgPath,
} from '../graph/orbitLayout';
import { postToExtension } from '../hooks/useVscodeApi';
import type { ContextMenuItem } from './ContextMenu';

interface CommitGraphListProps {
  state: RepositoryState;
  locale: LocaleCode;
  fontSize?: number;
  selectedSha?: string;
  compareAnchorSha?: string;
  comparePair?: CommitComparePair;
  onSelectCommit: (sha: string) => void;
  onCtrlSelectCommit: (sha: string) => void;
  onSelectCompareAnchor: (sha: string) => void;
  onCompareCommits: (shaA: string, shaB: string) => void;
  onClearCompareAnchor: () => void;
  onOpenContextMenu: (x: number, y: number, items: ContextMenuItem[]) => void;
}

function formatCompareShaLabel(sha: string): string {
  return sha === WORKING_TREE_SHA ? 'WORKTREE' : sha.slice(0, 7);
}

function formatShortDate(iso: string): string {
  if (!iso) {
    return '';
  }
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return iso;
  }
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${min}`;
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) {
    return '?';
  }
  if (parts.length === 1) {
    return parts[0].slice(0, 2).toUpperCase();
  }
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export const CommitGraphList: React.FC<CommitGraphListProps> = ({
  state,
  locale,
  fontSize = DEFAULT_FONT_SIZE,
  selectedSha,
  compareAnchorSha,
  comparePair,
  onSelectCommit,
  onCtrlSelectCommit,
  onSelectCompareAnchor,
  onCompareCommits,
  onClearCompareAnchor,
  onOpenContextMenu,
}) => {
  const dict = t(locale);
  const rowHeight = computeRowHeight(fontSize);
  const scrollRef = useRef<HTMLDivElement>(null);

  const [searchInput, setSearchInput] = useState(state.filter.search ?? '');
  const [authorInput, setAuthorInput] = useState(state.filter.author ?? '');
  const [pathInput, setPathInput] = useState(state.filter.filePath ?? '');

  // Capped & user-resizable max width for the graph column so commit messages never disappear
  const [graphMaxWidth, setGraphMaxWidth] = useState(150);
  const [graphPanX, setGraphPanX] = useState(0);

  useEffect(() => {
    setSearchInput(state.filter.search ?? '');
    setAuthorInput(state.filter.author ?? '');
    setPathInput(state.filter.filePath ?? '');
    setGraphPanX(0);
  }, [state.activeRepoPath]);

  // Debounce text filter updates
  useEffect(() => {
    const curSearch = state.filter.search ?? '';
    const curAuthor = state.filter.author ?? '';
    const curPath = state.filter.filePath ?? '';
    if (searchInput === curSearch && authorInput === curAuthor && pathInput === curPath) {
      return;
    }
    const timer = setTimeout(() => {
      postToExtension({
        type: 'setFilter',
        filter: {
          ...state.filter,
          search: searchInput || undefined,
          author: authorInput || undefined,
          filePath: pathInput || undefined,
        },
      });
    }, 300);
    return () => clearTimeout(timer);
  }, [searchInput, authorInput, pathInput]);

  const layout = useMemo(
    () => computeOrbitLayout(state.commits, state.headSha),
    [state.commits, state.headSha],
  );

  const rawSvgWidth = Math.max(36, GRAPH_PADDING_X * 2 + layout.maxLanes * LANE_WIDTH);
  const effectiveGraphWidth = Math.min(rawSvgWidth, graphMaxWidth);
  const maxPanX = Math.max(0, rawSvgWidth - effectiveGraphWidth);
  const clampedPanX = Math.min(graphPanX, maxPanX);

  const startResizeGraphCol = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const initial = effectiveGraphWidth;
    const onMove = (ev: MouseEvent) => {
      const next = Math.max(44, Math.min(600, initial + (ev.clientX - startX)));
      setGraphMaxWidth(next);
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const handleGraphWheel = (e: React.WheelEvent) => {
    if (maxPanX <= 0) {
      return;
    }
    if (Math.abs(e.deltaX) > 0 || e.shiftKey) {
      e.preventDefault();
      const delta = e.deltaX !== 0 ? e.deltaX : e.deltaY;
      setGraphPanX((prev) => Math.max(0, Math.min(maxPanX, prev + delta)));
    }
  };

  const rowVirtualizer = useVirtualizer({
    count: state.commits.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowHeight,
    overscan: 20,
  });

  useEffect(() => {
    rowVirtualizer.measure();
  }, [rowHeight, rowVirtualizer]);

  const openCommitContextMenu = (e: React.MouseEvent, commit: GitCommit) => {
    e.preventDefault();
    const prevSelectedSha = selectedSha;
    if (!comparePair) {
      onSelectCommit(commit.sha);
    }

    const compareTargetSha =
      compareAnchorSha ??
      (comparePair && comparePair.baseSha !== commit.sha ? comparePair.baseSha : prevSelectedSha);

    const compareItems: ContextMenuItem[] = [];
    if (compareTargetSha && compareTargetSha !== commit.sha) {
      compareItems.push({
        label: dict.ctxCompareWith(formatCompareShaLabel(compareTargetSha)),
        onClick: () => onCompareCommits(compareTargetSha, commit.sha),
      });
    }
    compareItems.push({
      label: dict.ctxSelectForCompare,
      onClick: () => onSelectCompareAnchor(commit.sha),
    });

    if (commit.isWorkingTree) {
      onOpenContextMenu(e.clientX, e.clientY, [
        {
          label: dict.ctxStashSave,
          onClick: () => postToExtension({ type: 'stashSave', includeUntracked: false }),
        },
        {
          label: dict.ctxStashSaveUntracked,
          onClick: () => postToExtension({ type: 'stashSave', includeUntracked: true }),
        },
        { separator: true },
        ...compareItems,
      ]);
      return;
    }

    const curLabel = state.currentBranch ?? 'HEAD';
    const isHead = commit.sha === state.headSha;
    const checkoutPlan = resolveCommitCheckoutPlan(commit.sha, state.branches, state.headSha);
    let checkoutLabel: string;
    switch (checkoutPlan.kind) {
      case 'switch-local':
      case 'track-remote':
        checkoutLabel = dict.ctxCheckoutBranch(checkoutPlan.branch.shortName);
        break;
      case 'select-branch':
        checkoutLabel = dict.ctxCheckoutSelectBranch;
        break;
      case 'detached':
        checkoutLabel = dict.ctxCheckoutDetached(commit.shortSha);
        break;
    }

    const items: ContextMenuItem[] = [
      {
        label: checkoutLabel,
        disabled: isCommitCheckoutDisabled(checkoutPlan),
        onClick: () => postToExtension({ type: 'checkoutCommit', sha: commit.sha }),
      },
      {
        label: dict.ctxNewBranchHere,
        onClick: () => postToExtension({ type: 'createBranch', startPoint: commit.sha }),
      },
      {
        label: dict.ctxNewTagHere,
        onClick: () => postToExtension({ type: 'createTag', target: commit.sha }),
      },
      { separator: true },
      {
        label: dict.ctxMergeIntoCurrent(curLabel),
        disabled: isHead,
        onClick: () => postToExtension({ type: 'merge', target: commit.sha, mode: 'default' }),
      },
      {
        label: dict.ctxRebaseCurrentOnto(curLabel),
        disabled: isHead,
        onClick: () => postToExtension({ type: 'rebase', onto: commit.sha }),
      },
      {
        label: dict.ctxInteractiveRebaseHere,
        onClick: () => postToExtension({ type: 'openInteractiveRebase', baseSha: commit.sha }),
      },
      { separator: true },
      ...compareItems,
      { separator: true },
      {
        label: `${dict.copySha} (${commit.shortSha})`,
        onClick: () => postToExtension({ type: 'copyToClipboard', text: commit.sha }),
      },
    ];

    onOpenContextMenu(e.clientX, e.clientY, items);
  };

  const hideRemotes = Boolean(state.filter.hideRemotes);
  const hasAnyFilter = Boolean(
    searchInput ||
      authorInput ||
      pathInput ||
      hideRemotes ||
      (state.filter.branches && state.filter.branches.length > 0),
  );

  return (
    <section className="orbit-center-pane">
      {/* Filter Bar */}
      <div className="orbit-filter-bar">
        <input
          type="text"
          className="orbit-input"
          placeholder={dict.searchPlaceholder}
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
        />
        <input
          type="text"
          className="orbit-input compact"
          placeholder={dict.authorPlaceholder}
          value={authorInput}
          onChange={(e) => setAuthorInput(e.target.value)}
        />
        <input
          type="text"
          className="orbit-input compact"
          placeholder={dict.pathPlaceholder}
          value={pathInput}
          onChange={(e) => setPathInput(e.target.value)}
        />
        <button
          type="button"
          className={`orbit-filter-chip ${!hideRemotes ? 'active' : ''}`}
          title={dict.remotesToggleHint}
          onClick={() =>
            postToExtension({
              type: 'setFilter',
              filter: { ...state.filter, hideRemotes: !hideRemotes },
            })
          }
        >
          ☁ {dict.remotesToggle}
        </button>
        {hasAnyFilter && (
          <button
            type="button"
            className="orbit-btn ghost"
            onClick={() => {
              setSearchInput('');
              setAuthorInput('');
              setPathInput('');
              postToExtension({ type: 'setFilter', filter: {} });
            }}
          >
            ✕ {dict.clearFilters}
          </button>
        )}
      </div>

      {compareAnchorSha && !comparePair && (
        <div className="orbit-compare-pending-banner">
          <span>{dict.comparePendingBanner(formatCompareShaLabel(compareAnchorSha))}</span>
          <button
            type="button"
            className="orbit-compare-banner-close"
            onClick={onClearCompareAnchor}
            title={dict.compareClose}
          >
            ✕
          </button>
        </div>
      )}

      {/* Column Header with Resizable Graph Column & Lane Pan Controls */}
      <div className="orbit-table-header">
        <div
          className="orbit-col-graph-head"
          style={{ width: effectiveGraphWidth }}
          title={dict.graphResizeHint}
        >
          <span className="orbit-col-label">{dict.colGraph}</span>
          {maxPanX > 0 && (
            <span className="orbit-pan-btns">
              <button
                type="button"
                className="orbit-pan-btn"
                disabled={clampedPanX <= 0}
                onClick={() => setGraphPanX((p) => Math.max(0, p - LANE_WIDTH * 4))}
                title="Pan graph left"
              >
                ‹
              </button>
              <button
                type="button"
                className="orbit-pan-btn"
                disabled={clampedPanX >= maxPanX}
                onClick={() => setGraphPanX((p) => Math.min(maxPanX, p + LANE_WIDTH * 4))}
                title="Pan graph right"
              >
                ›
              </button>
            </span>
          )}
        </div>
        <div
          className="orbit-col-resizer"
          onMouseDown={startResizeGraphCol}
          onDoubleClick={() => setGraphMaxWidth(rawSvgWidth <= 320 ? rawSvgWidth : 150)}
          title={dict.graphResizeHint}
        />
        <div className="orbit-col-commit-head">{dict.colCommit}</div>
        <div className="orbit-col-meta-head">
          <span className="orbit-col-author">{dict.colAuthor}</span>
          <span className="orbit-col-date">{dict.colDate}</span>
          <span className="orbit-col-sha">{dict.colSha}</span>
        </div>
      </div>

      {/* Virtualized Graph List */}
      <div ref={scrollRef} className="orbit-graph-scroll">
        <div
          style={{
            height: `${rowVirtualizer.getTotalSize()}px`,
            width: '100%',
            position: 'relative',
          }}
        >
          {rowVirtualizer.getVirtualItems().map((virtualRow) => {
            const idx = virtualRow.index;
            const commit = state.commits[idx];
            const rowLayout = layout.rows[idx];
            if (!commit || !rowLayout) {
              return null;
            }

            const cx = laneToX(rowLayout.nodeLane);
            const cy = rowHeight / 2;
            const nodeColor = ORBIT_COLORS[rowLayout.nodeColorIndex % ORBIT_COLORS.length];
            const isCompareBase = comparePair?.baseSha === commit.sha;
            const isCompareTarget = comparePair?.targetSha === commit.sha;
            const isCompareAnchor = !comparePair && compareAnchorSha === commit.sha;
            const isSelected = !comparePair && selectedSha === commit.sha;
            const nodeOffRight = cx > clampedPanX + effectiveGraphWidth - 4;
            const nodeOffLeft = cx < clampedPanX + 4;

            const visibleRefs = commit.refs.slice(0, 2);
            const hiddenRefsCount = Math.max(0, commit.refs.length - visibleRefs.length);
            const allRefsTooltip = commit.refs.map((r) => r.shortName).join(', ');

            return (
              <div
                key={commit.sha}
                className={`orbit-commit-row ${isSelected ? 'selected' : ''} ${isCompareBase ? 'compare-base' : ''} ${isCompareTarget ? 'compare-target' : ''} ${isCompareAnchor ? 'compare-anchor' : ''} ${commit.isWorkingTree ? 'working-tree' : ''}`}
                style={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  width: '100%',
                  height: `${rowHeight}px`,
                  transform: `translateY(${virtualRow.start}px)`,
                }}
                onClick={(e) => {
                  if (e.ctrlKey || e.metaKey) {
                    onCtrlSelectCommit(commit.sha);
                  } else {
                    onSelectCommit(commit.sha);
                  }
                }}
                onContextMenu={(e) => openCommitContextMenu(e, commit)}
              >
                {/* Capped & Pannable SVG Orbit Rails & Node */}
                <div
                  className="orbit-row-svg-cell"
                  style={{ width: effectiveGraphWidth }}
                  onWheel={handleGraphWheel}
                >
                  <svg
                    width={effectiveGraphWidth}
                    height={rowHeight}
                    viewBox={`${clampedPanX} 0 ${effectiveGraphWidth} ${rowHeight}`}
                    className="orbit-row-svg"
                  >
                    {rowLayout.segments.map((seg, sIdx) => (
                      <path
                        key={sIdx}
                        d={segmentToSvgPath(seg, rowHeight)}
                        stroke={ORBIT_COLORS[seg.colorIndex % ORBIT_COLORS.length]}
                        strokeWidth={1.75}
                        strokeDasharray={seg.dashed ? '3 2.5' : undefined}
                        fill="none"
                        strokeLinecap="round"
                      />
                    ))}

                    {rowLayout.isWorkingTree ? (
                      <circle
                        cx={cx}
                        cy={cy}
                        r={4}
                        fill="var(--vscode-panel-background)"
                        stroke={nodeColor}
                        strokeWidth={1.7}
                        strokeDasharray="2.2 1.8"
                      />
                    ) : rowLayout.isHead ? (
                      <>
                        <circle
                          cx={cx}
                          cy={cy}
                          r={5.5}
                          fill="none"
                          stroke={nodeColor}
                          strokeWidth={1.4}
                          opacity={0.9}
                        />
                        <circle cx={cx} cy={cy} r={3} fill={nodeColor} />
                      </>
                    ) : rowLayout.isMerge ? (
                      <>
                        <circle
                          cx={cx}
                          cy={cy}
                          r={4.1}
                          fill="var(--vscode-panel-background)"
                          stroke={nodeColor}
                          strokeWidth={1.8}
                        />
                        <circle cx={cx} cy={cy} r={1.6} fill={nodeColor} />
                      </>
                    ) : (
                      <circle cx={cx} cy={cy} r={3.4} fill={nodeColor} />
                    )}
                  </svg>
                  {nodeOffRight && (
                    <span className="orbit-edge-dot right" style={{ color: nodeColor }}>
                      ▸
                    </span>
                  )}
                  {nodeOffLeft && (
                    <span className="orbit-edge-dot left" style={{ color: nodeColor }}>
                      ◂
                    </span>
                  )}
                </div>

                {/* Ref Pills + Commit Subject */}
                <div className="orbit-commit-main">
                  {isCompareBase && (
                    <span className="orbit-compare-badge base">{dict.compareBaseLabel}</span>
                  )}
                  {isCompareTarget && (
                    <span className="orbit-compare-badge target">{dict.compareTargetLabel}</span>
                  )}
                  {isCompareAnchor && (
                    <span className="orbit-compare-badge anchor">{dict.compareBaseLabel}</span>
                  )}
                  {visibleRefs.map((ref) => (
                    <span
                      key={ref.name}
                      className={`orbit-ref-pill ${ref.type} ${ref.isCurrent ? 'current' : ''}`}
                      title={allRefsTooltip}
                    >
                      {ref.isCurrent ? '◉ ' : ''}
                      {ref.shortName}
                    </span>
                  ))}
                  {hiddenRefsCount > 0 && (
                    <span className="orbit-ref-pill more" title={allRefsTooltip}>
                      +{hiddenRefsCount}
                    </span>
                  )}
                  <span className="orbit-commit-subject" title={commit.subject}>
                    {commit.subject}
                  </span>
                  {commit.isWorkingTree && commit.body && (
                    <span className="orbit-wt-meta">{commit.body}</span>
                  )}
                </div>

                {/* Author + Date + SHA */}
                {!commit.isWorkingTree && (
                  <div className="orbit-commit-meta">
                    <span className="orbit-author" title={`${commit.authorName} <${commit.authorEmail}>`}>
                      <span className="orbit-avatar">{getInitials(commit.authorName)}</span>
                      <span className="orbit-author-name">{commit.authorName}</span>
                    </span>
                    <span className="orbit-date">{formatShortDate(commit.authorDate)}</span>
                    <span className="orbit-sha">{commit.shortSha}</span>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {state.hasMoreCommits && (
          <div className="orbit-load-more-wrap">
            <button
              type="button"
              className="orbit-btn ghost"
              onClick={() => postToExtension({ type: 'loadMoreCommits' })}
            >
              {dict.loadMore}
            </button>
          </div>
        )}
      </div>
    </section>
  );
};
