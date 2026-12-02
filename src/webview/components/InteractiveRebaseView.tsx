import React, { useCallback, useEffect, useState } from 'react';
import { t } from '../../shared/i18n';
import type { ExtensionToWebviewMessage, LocaleCode } from '../../shared/protocol';
import type { RebaseTodoAction, RebaseTodoItem } from '../../shared/types';
import { applyFontSettingsToDocument, postToExtension, useExtensionMessages } from '../hooks/useVscodeApi';

interface InteractiveRebaseViewProps {
  initialLocale: LocaleCode;
}

const ACTIONS: RebaseTodoAction[] = ['pick', 'reword', 'squash', 'fixup', 'drop'];

export const InteractiveRebaseView: React.FC<InteractiveRebaseViewProps> = ({ initialLocale }) => {
  const [locale, setLocale] = useState<LocaleCode>(initialLocale);
  const [branchName, setBranchName] = useState('');
  const [baseSha, setBaseSha] = useState('');
  const [baseShortSha, setBaseShortSha] = useState('');
  const [items, setItems] = useState<RebaseTodoItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [dragIdx, setDragIdx] = useState<number | null>(null);

  const dict = t(locale);

  const handleMsg = useCallback((msg: ExtensionToWebviewMessage) => {
    if (msg.type === 'interactiveRebaseInit') {
      setLocale(msg.locale);
      setBranchName(msg.branchName);
      setBaseSha(msg.baseSha);
      setBaseShortSha(msg.baseShortSha);
      setItems(msg.commits);
      setError(undefined);
      setBusy(false);
    } else if (msg.type === 'interactiveRebaseProgress') {
      setBusy(msg.busy);
      setError(msg.error);
    } else if (msg.type === 'fontSettings') {
      applyFontSettingsToDocument(msg.settings);
    }
  }, []);

  useExtensionMessages(handleMsg);

  useEffect(() => {
    postToExtension({ type: 'rebasePanelReady' });
  }, []);

  const moveItem = (from: number, to: number) => {
    if (to < 0 || to >= items.length || from === to) {
      return;
    }
    setItems((prev) => {
      const copy = [...prev];
      const [moved] = copy.splice(from, 1);
      copy.splice(to, 0, moved);
      return copy;
    });
  };

  const updateAction = (idx: number, action: RebaseTodoAction) => {
    setItems((prev) =>
      prev.map((it, i) => {
        if (i !== idx) {
          return it;
        }
        return { ...it, action };
      }),
    );
  };

  const updateMessage = (idx: number, newMessage: string) => {
    setItems((prev) =>
      prev.map((it, i) => (i === idx ? { ...it, newMessage } : it)),
    );
  };

  const nonDropped = items.filter((it) => it.action !== 'drop');
  const invalidLeadingSquash =
    nonDropped.length > 0 && (nonDropped[0].action === 'squash' || nonDropped[0].action === 'fixup');
  const allDropped = items.length > 0 && nonDropped.length === 0;

  return (
    <div className="orbit-irebase-page">
      <header className="orbit-irebase-header">
        <div>
          <h1>{dict.irebaseTitle}</h1>
          <p className="orbit-muted">{dict.irebaseSubtitle(branchName, baseShortSha)}</p>
          <p className="orbit-irebase-hint">{dict.irebaseDragHint}</p>
        </div>
        <div className="orbit-irebase-actions">
          <button
            type="button"
            className="orbit-btn ghost"
            disabled={busy}
            onClick={() => postToExtension({ type: 'cancelInteractiveRebase' })}
          >
            {dict.irebaseCancel}
          </button>
          <button
            type="button"
            className="orbit-btn primary"
            disabled={busy || items.length === 0 || invalidLeadingSquash}
            onClick={() => postToExtension({ type: 'executeInteractiveRebase', baseSha, items })}
          >
            {busy ? dict.loading : dict.irebaseStart}
          </button>
        </div>
      </header>

      {invalidLeadingSquash && <div className="orbit-alert error">{dict.irebaseSquashWarn}</div>}
      {allDropped && <div className="orbit-alert warn">{dict.irebaseAllDropWarn}</div>}
      {error && <div className="orbit-alert error">{error}</div>}

      <div className="orbit-irebase-list">
        {items.map((item, idx) => {
          const showEditor = item.action === 'reword' || item.action === 'squash';
          return (
            <div
              key={item.sha}
              className={`orbit-irebase-card action-${item.action} ${dragIdx === idx ? 'dragging' : ''}`}
              draggable={!busy}
              onDragStart={() => setDragIdx(idx)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={() => {
                if (dragIdx !== null) {
                  moveItem(dragIdx, idx);
                }
                setDragIdx(null);
              }}
              onDragEnd={() => setDragIdx(null)}
            >
              <div className="orbit-irebase-row">
                <span className="orbit-drag-handle" title="Drag to reorder">⋮⋮</span>

                <div className="orbit-order-btns">
                  <button
                    type="button"
                    className="orbit-inline-btn"
                    disabled={busy || idx === 0}
                    onClick={() => moveItem(idx, idx - 1)}
                    title={dict.irebaseMoveUp}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className="orbit-inline-btn"
                    disabled={busy || idx === items.length - 1}
                    onClick={() => moveItem(idx, idx + 1)}
                    title={dict.irebaseMoveDown}
                  >
                    ↓
                  </button>
                </div>

                <select
                  className={`orbit-action-select badge-${item.action}`}
                  value={item.action}
                  disabled={busy}
                  onChange={(e) => updateAction(idx, e.target.value as RebaseTodoAction)}
                >
                  {ACTIONS.map((act) => (
                    <option key={act} value={act}>
                      {act}
                    </option>
                  ))}
                </select>

                <code className="orbit-sha">{item.shortSha}</code>
                <span className={`orbit-irebase-subject ${item.action === 'drop' ? 'dropped' : ''}`}>
                  {item.subject}
                </span>
                <span className="orbit-muted">{item.authorName}</span>
              </div>

              {showEditor && (
                <div className="orbit-irebase-editor">
                  <label className="orbit-muted">{dict.irebaseEditMsg}</label>
                  <textarea
                    rows={3}
                    value={item.newMessage ?? item.subject}
                    disabled={busy}
                    onChange={(e) => updateMessage(idx, e.target.value)}
                  />
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
