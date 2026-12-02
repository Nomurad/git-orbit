import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  orderCommitsForCompare,
  resolveCtrlClickCompareAction,
  type CommitComparePair,
} from '../shared/commitCompare';
import { normalizeFontSettings, type FontSettings } from '../shared/fontSettings';
import { t } from '../shared/i18n';
import { parsePersistedOrbitState, sanitizeLogFilter } from '../shared/orbitSessionState';
import type { ExtensionToWebviewMessage, LocaleCode } from '../shared/protocol';
import type { CommitComparison, CommitDetails, RepositoryState } from '../shared/types';
import { CommitDetailPane } from './components/CommitDetailPane';
import { CommitGraphList } from './components/CommitGraphList';
import { ConflictBanner } from './components/ConflictBanner';
import { ContextMenu, type ContextMenuItem } from './components/ContextMenu';
import { InteractiveRebaseView } from './components/InteractiveRebaseView';
import { LeftSidebar } from './components/LeftSidebar';
import { Toolbar } from './components/Toolbar';
import {
  applyFontSettingsToDocument,
  getBootConfig,
  getPersistedState,
  postToExtension,
  setPersistedState,
  useExtensionMessages,
} from './hooks/useVscodeApi';
import './styles/theme.css';

const PanelApp: React.FC<{
  mode: 'panel' | 'editor';
  initialLocale: LocaleCode;
  initialFontSettings: FontSettings;
}> = ({ mode, initialLocale, initialFontSettings }) => {
  const [locale] = useState<LocaleCode>(initialLocale);
  const [fontSettings, setFontSettings] = useState<FontSettings>(initialFontSettings);
  const [repoState, setRepoState] = useState<RepositoryState | undefined>();
  const [noRepo, setNoRepo] = useState(false);
  const [selectedSha, setSelectedSha] = useState<string | undefined>(() =>
    mode === 'editor' ? parsePersistedOrbitState(getPersistedState()).selectedSha : undefined,
  );
  const [commitDetails, setCommitDetails] = useState<CommitDetails | undefined>();
  const commitDetailsRef = useRef<CommitDetails | undefined>(undefined);
  const [compareAnchorSha, setCompareAnchorSha] = useState<string | undefined>();
  const [comparePair, setComparePair] = useState<CommitComparePair | undefined>();
  const [commitComparison, setCommitComparison] = useState<CommitComparison | undefined>();
  const [busy, setBusy] = useState(false);
  const [busyLabel, setBusyLabel] = useState<string | undefined>();
  const [toast, setToast] = useState<{ level: 'info' | 'error'; message: string } | undefined>();
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; items: ContextMenuItem[] } | null>(null);

  const [leftWidth, setLeftWidth] = useState(215);
  const [rightWidth, setRightWidth] = useState(310);

  const dict = t(locale);

  const handleMessage = useCallback((msg: ExtensionToWebviewMessage) => {
    switch (msg.type) {
      case 'noRepo':
        setNoRepo(true);
        setRepoState(undefined);
        break;
      case 'stateUpdate':
        setNoRepo(false);
        setRepoState(msg.state);
        setSelectedSha((prev) => {
          if (prev && msg.state.commits.some((c) => c.sha === prev)) {
            return prev;
          }
          const first = msg.state.commits[0]?.sha;
          if (first && commitDetailsRef.current?.sha !== first) {
            postToExtension({ type: 'selectCommit', sha: first });
          }
          return first;
        });
        break;
      case 'commitDetails':
        commitDetailsRef.current = msg.details;
        setCommitDetails(msg.details);
        break;
      case 'commitComparison':
        setCommitComparison(msg.comparison ?? undefined);
        break;
      case 'loading':
        setBusy(msg.busy);
        setBusyLabel(msg.label);
        break;
      case 'toast':
        setToast({ level: msg.level, message: msg.message });
        break;
      case 'fontSettings': {
        const normalized = normalizeFontSettings(msg.settings);
        applyFontSettingsToDocument(normalized);
        setFontSettings(normalized);
        break;
      }
      default:
        break;
    }
  }, []);

  useExtensionMessages(handleMessage);

  useEffect(() => {
    postToExtension({ type: 'ready' });
  }, []);

  useEffect(() => {
    if (mode !== 'editor' || !repoState) {
      return;
    }
    setPersistedState({
      activeRepoPath: repoState.activeRepoPath,
      filter: sanitizeLogFilter(repoState.filter),
      selectedSha,
    });
  }, [mode, repoState, selectedSha]);

  const activeRepoPath = repoState?.activeRepoPath;
  useEffect(() => {
    setCompareAnchorSha(undefined);
    setComparePair(undefined);
    setCommitComparison(undefined);
  }, [activeRepoPath]);

  const handleSelectCommit = useCallback(
    (sha: string) => {
      setComparePair(undefined);
      setCommitComparison(undefined);
      setSelectedSha(sha);
      postToExtension({ type: 'selectCommit', sha });
    },
    [],
  );

  const handleCompareCommits = useCallback(
    (shaA: string, shaB: string) => {
      const pair = orderCommitsForCompare(repoState?.commits ?? [], shaA, shaB);
      setCompareAnchorSha(undefined);
      setComparePair(pair);
      postToExtension({ type: 'compareCommits', baseSha: pair.baseSha, targetSha: pair.targetSha });
    },
    [repoState?.commits],
  );

  const handleCtrlSelectCommit = useCallback(
    (sha: string) => {
      const action = resolveCtrlClickCompareAction({
        clickedSha: sha,
        selectedSha,
        compareAnchorSha,
        comparePair,
        commits: repoState?.commits ?? [],
      });
      if (action.kind === 'compare') {
        setCompareAnchorSha(undefined);
        setComparePair(action.pair);
        postToExtension({
          type: 'compareCommits',
          baseSha: action.pair.baseSha,
          targetSha: action.pair.targetSha,
        });
      } else {
        handleSelectCommit(action.sha);
      }
    },
    [selectedSha, compareAnchorSha, comparePair, repoState?.commits, handleSelectCommit],
  );

  const handleSwapComparison = useCallback(() => {
    if (!comparePair) {
      return;
    }
    const swapped = { baseSha: comparePair.targetSha, targetSha: comparePair.baseSha };
    setComparePair(swapped);
    postToExtension({ type: 'compareCommits', baseSha: swapped.baseSha, targetSha: swapped.targetSha });
  }, [comparePair]);

  const handleClearComparison = useCallback(() => {
    setCompareAnchorSha(undefined);
    setComparePair(undefined);
    setCommitComparison(undefined);
    postToExtension({ type: 'clearComparison' });
    if (selectedSha && commitDetailsRef.current?.sha !== selectedSha) {
      postToExtension({ type: 'selectCommit', sha: selectedSha });
    }
  }, [selectedSha]);

  useEffect(() => {
    if (!compareAnchorSha && !comparePair) {
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (comparePair) {
          handleClearComparison();
        } else {
          setCompareAnchorSha(undefined);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [compareAnchorSha, comparePair, handleClearComparison]);

  useEffect(() => {
    if (!toast) {
      return;
    }
    const timer = setTimeout(() => setToast(undefined), 3000);
    return () => clearTimeout(timer);
  }, [toast]);

  const startResizeLeft = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const initial = leftWidth;
    const onMove = (ev: MouseEvent) => {
      const maxLeft = Math.max(180, window.innerWidth - rightWidth - 220);
      setLeftWidth(Math.max(140, Math.min(maxLeft, initial + (ev.clientX - startX))));
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const startResizeRight = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const initial = rightWidth;
    const onMove = (ev: MouseEvent) => {
      const maxRight = Math.max(220, window.innerWidth - leftWidth - 220);
      setRightWidth(Math.max(180, Math.min(maxRight, initial - (ev.clientX - startX))));
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  if (noRepo) {
    return (
      <div className="orbit-empty-state">
        <h3>{dict.noRepoTitle}</h3>
        <p className="orbit-muted">{dict.noRepoDesc}</p>
        <button
          type="button"
          className="orbit-btn"
          onClick={() => postToExtension({ type: 'refresh' })}
        >
          ↻ {dict.refresh}
        </button>
      </div>
    );
  }

  if (!repoState) {
    return (
      <div className="orbit-empty-state">
        <p className="orbit-muted">{dict.loading}</p>
      </div>
    );
  }

  return (
    <div className="orbit-app-shell">
      <Toolbar state={repoState} locale={locale} busy={busy} busyLabel={busyLabel} />
      <ConflictBanner inProgress={repoState.inProgress} locale={locale} />

      <div className="orbit-three-pane">
        <div className="orbit-pane-slot" style={{ width: leftWidth }}>
          <LeftSidebar
            state={repoState}
            locale={locale}
            onOpenContextMenu={(x, y, items) => setCtxMenu({ x, y, items })}
          />
        </div>

        <div className="orbit-resizer" onMouseDown={startResizeLeft} />

        <CommitGraphList
          state={repoState}
          locale={locale}
          fontSize={fontSettings.fontSize}
          selectedSha={selectedSha}
          compareAnchorSha={compareAnchorSha}
          comparePair={comparePair}
          onSelectCommit={handleSelectCommit}
          onCtrlSelectCommit={handleCtrlSelectCommit}
          onSelectCompareAnchor={(sha) => {
            setComparePair(undefined);
            setCommitComparison(undefined);
            setCompareAnchorSha(sha);
          }}
          onCompareCommits={handleCompareCommits}
          onClearCompareAnchor={() => setCompareAnchorSha(undefined)}
          onOpenContextMenu={(x, y, items) => setCtxMenu({ x, y, items })}
        />

        <div className="orbit-resizer" onMouseDown={startResizeRight} />

        <div className="orbit-pane-slot" style={{ width: rightWidth }}>
          <CommitDetailPane
            details={commitDetails}
            comparison={commitComparison}
            locale={locale}
            onSwapComparison={handleSwapComparison}
            onClearComparison={handleClearComparison}
          />
        </div>
      </div>

      {ctxMenu && (
        <ContextMenu
          x={ctxMenu.x}
          y={ctxMenu.y}
          items={ctxMenu.items}
          onClose={() => setCtxMenu(null)}
        />
      )}

      {toast && <div className={`orbit-toast ${toast.level}`}>{toast.message}</div>}
    </div>
  );
};

const boot = getBootConfig();
applyFontSettingsToDocument(boot.fontSettings);
const container = document.getElementById('root');
if (container) {
  const root = createRoot(container);
  root.render(
    boot.mode === 'interactive-rebase' ? (
      <InteractiveRebaseView initialLocale={boot.locale} />
    ) : (
      <PanelApp
        mode={boot.mode === 'editor' ? 'editor' : 'panel'}
        initialLocale={boot.locale}
        initialFontSettings={boot.fontSettings}
      />
    ),
  );
}
