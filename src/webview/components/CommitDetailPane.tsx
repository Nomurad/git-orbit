import React, { useEffect, useMemo, useState } from 'react';
import { t } from '../../shared/i18n';
import type { LocaleCode } from '../../shared/protocol';
import type { ChangedFile, CommitDetails } from '../../shared/types';
import { postToExtension } from '../hooks/useVscodeApi';

interface CommitDetailPaneProps {
  details?: CommitDetails;
  locale: LocaleCode;
}

interface FileTreeNode {
  name: string;
  fullPath: string;
  file?: ChangedFile;
  children: Map<string, FileTreeNode>;
}

function buildFileTree(files: ChangedFile[]): FileTreeNode {
  const root: FileTreeNode = { name: '', fullPath: '', children: new Map() };
  for (const file of files) {
    const parts = file.path.split('/').filter(Boolean);
    let curr = root;
    let acc = '';
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      acc = acc ? `${acc}/${part}` : part;
      let child = curr.children.get(part);
      if (!child) {
        child = { name: part, fullPath: acc, children: new Map() };
        curr.children.set(part, child);
      }
      if (i === parts.length - 1) {
        child.file = file;
      }
      curr = child;
    }
  }
  return root;
}

function collectDirPaths(node: FileTreeNode, out: string[] = []): string[] {
  for (const child of node.children.values()) {
    if (!child.file && child.children.size > 0) {
      out.push(child.fullPath);
      collectDirPaths(child, out);
    }
  }
  return out;
}

export const CommitDetailPane: React.FC<CommitDetailPaneProps> = ({ details, locale }) => {
  const dict = t(locale);
  const [viewMode, setViewMode] = useState<'flat' | 'tree'>('flat');
  const [collapsedDirs, setCollapsedDirs] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    setCollapsedDirs(new Set());
  }, [details?.sha]);

  const treeRoot = useMemo(
    () => (details ? buildFileTree(details.files) : undefined),
    [details],
  );

  const allDirPaths = useMemo(
    () => (treeRoot ? collectDirPaths(treeRoot) : []),
    [treeRoot],
  );

  const toggleDir = (dirPath: string) => {
    setCollapsedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(dirPath)) {
        next.delete(dirPath);
      } else {
        next.add(dirPath);
      }
      return next;
    });
  };

  if (!details) {
    return (
      <aside className="orbit-right-pane empty">
        <p className="orbit-muted">{dict.selectCommitPrompt}</p>
      </aside>
    );
  }

  const renderTreeNodes = (node: FileTreeNode, depth = 0): React.ReactNode[] => {
    const items: React.ReactNode[] = [];
    const entries = Array.from(node.children.values()).sort((a, b) => {
      const aIsDir = a.children.size > 0 && !a.file;
      const bIsDir = b.children.size > 0 && !b.file;
      if (aIsDir !== bIsDir) {
        return aIsDir ? -1 : 1;
      }
      return a.name.localeCompare(b.name);
    });

    for (const entry of entries) {
      if (entry.file) {
        const f = entry.file;
        items.push(
          <button
            key={entry.fullPath}
            type="button"
            className="orbit-file-row"
            style={{ paddingLeft: `${8 + depth * 14}px` }}
            onClick={() => postToExtension({ type: 'openDiff', sha: details.sha, file: f })}
            title={f.oldPath ? `${f.oldPath} → ${f.path}` : f.path}
          >
            <span className={`orbit-status-badge status-${f.status === '?' ? 'U' : f.status}`}>
              {f.status}
            </span>
            <span className="orbit-file-name">{entry.name}</span>
          </button>,
        );
      } else {
        const isCollapsed = collapsedDirs.has(entry.fullPath);
        items.push(
          <button
            key={entry.fullPath}
            type="button"
            className="orbit-dir-row"
            aria-expanded={!isCollapsed}
            style={{ paddingLeft: `${8 + depth * 14}px` }}
            onClick={() => toggleDir(entry.fullPath)}
            title={entry.fullPath}
          >
            <span className="orbit-dir-chevron">{isCollapsed ? '▸' : '▾'}</span>
            <span>📁</span>
            <span className="orbit-file-name">{entry.name}</span>
          </button>,
        );
        if (!isCollapsed) {
          items.push(...renderTreeNodes(entry, depth + 1));
        }
      }
    }
    return items;
  };

  return (
    <aside className="orbit-right-pane">
      {/* Metadata Header */}
      <div className="orbit-detail-meta">
        {!details.isWorkingTree && (
          <div className="orbit-detail-sha-row">
            <code className="orbit-full-sha">{details.sha.slice(0, 12)}</code>
            <button
              type="button"
              className="orbit-inline-btn"
              onClick={() => postToExtension({ type: 'copyToClipboard', text: details.sha })}
            >
              {dict.copySha}
            </button>
          </div>
        )}
        <div className="orbit-detail-subject">{details.subject}</div>
        {details.body && <pre className="orbit-detail-body">{details.body}</pre>}
        {!details.isWorkingTree && (
          <div className="orbit-detail-author">
            <span>{details.authorName}</span>
            {details.authorEmail && <span className="orbit-muted">&lt;{details.authorEmail}&gt;</span>}
          </div>
        )}
      </div>

      {/* Changed Files Toolbar */}
      <div className="orbit-files-header">
        <span>
          {dict.changedFiles} ({details.files.length})
        </span>
        <div className="orbit-view-toggle">
          {viewMode === 'tree' && allDirPaths.length > 0 && (
            <button
              type="button"
              className="orbit-toggle-btn"
              onClick={() =>
                setCollapsedDirs(
                  collapsedDirs.size === allDirPaths.length ? new Set() : new Set(allDirPaths),
                )
              }
              title={
                collapsedDirs.size === allDirPaths.length ? 'Unfold all folders' : 'Fold all folders'
              }
            >
              {collapsedDirs.size === allDirPaths.length ? '⊞' : '⊟'}
            </button>
          )}
          <button
            type="button"
            className={`orbit-toggle-btn ${viewMode === 'flat' ? 'active' : ''}`}
            onClick={() => setViewMode('flat')}
          >
            {dict.viewFlat}
          </button>
          <button
            type="button"
            className={`orbit-toggle-btn ${viewMode === 'tree' ? 'active' : ''}`}
            onClick={() => setViewMode('tree')}
          >
            {dict.viewTree}
          </button>
        </div>
      </div>

      {/* Changed Files List */}
      <div className="orbit-files-list">
        {details.files.length === 0 ? (
          <div className="orbit-muted pad">{dict.noChangesInCommit}</div>
        ) : viewMode === 'flat' ? (
          details.files.map((f) => {
            const slashIdx = f.path.lastIndexOf('/');
            const fileName = slashIdx >= 0 ? f.path.slice(slashIdx + 1) : f.path;
            const dirName = slashIdx >= 0 ? f.path.slice(0, slashIdx) : '';
            return (
              <button
                key={`${f.status}:${f.path}`}
                type="button"
                className="orbit-file-row"
                onClick={() => postToExtension({ type: 'openDiff', sha: details.sha, file: f })}
                title={f.oldPath ? `${f.oldPath} → ${f.path}` : f.path}
              >
                <span className={`orbit-status-badge status-${f.status === '?' ? 'U' : f.status}`}>
                  {f.status}
                </span>
                <span className="orbit-file-name">{fileName}</span>
                {dirName && <span className="orbit-file-dir">{dirName}</span>}
              </button>
            );
          })
        ) : (
          treeRoot && renderTreeNodes(treeRoot)
        )}
      </div>
    </aside>
  );
};
