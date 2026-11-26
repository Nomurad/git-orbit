import React from 'react';
import { t } from '../../shared/i18n';
import type { LocaleCode } from '../../shared/protocol';
import type { InProgressOperation } from '../../shared/types';
import { postToExtension } from '../hooks/useVscodeApi';

interface ConflictBannerProps {
  inProgress: InProgressOperation;
  locale: LocaleCode;
}

export const ConflictBanner: React.FC<ConflictBannerProps> = ({ inProgress, locale }) => {
  if (!inProgress.type) {
    return null;
  }

  const dict = t(locale);
  const opType = inProgress.type;

  const title =
    opType === 'rebase'
      ? dict.inProgressRebase
      : opType === 'merge'
        ? dict.inProgressMerge
        : dict.inProgressCherryPick;

  const stepInfo =
    inProgress.currentStep && inProgress.totalSteps
      ? ` (${inProgress.currentStep}/${inProgress.totalSteps})`
      : '';

  return (
    <div className="orbit-conflict-banner">
      <div className="orbit-conflict-main">
        <span className="orbit-conflict-badge">⚠ {title}{stepInfo}</span>
        {inProgress.conflictedFiles.length > 0 && (
          <span className="orbit-conflict-hint">
            {dict.conflictedFilesCount(inProgress.conflictedFiles.length)}:
          </span>
        )}
        <div className="orbit-conflict-files">
          {inProgress.conflictedFiles.map((filePath) => (
            <button
              key={filePath}
              type="button"
              className="orbit-conflict-file-chip"
              onClick={() => postToExtension({ type: 'openConflictFile', filePath })}
              title="Open in VS Code Merge Editor"
            >
              {filePath}
            </button>
          ))}
        </div>
      </div>

      <div className="orbit-conflict-actions">
        <button
          type="button"
          className="orbit-btn primary"
          onClick={() => postToExtension({ type: 'conflictOperation', target: opType, action: 'continue' })}
        >
          Continue
        </button>
        {opType === 'rebase' && (
          <button
            type="button"
            className="orbit-btn"
            onClick={() => postToExtension({ type: 'conflictOperation', target: 'rebase', action: 'skip' })}
          >
            Skip
          </button>
        )}
        <button
          type="button"
          className="orbit-btn danger"
          onClick={() => postToExtension({ type: 'conflictOperation', target: opType, action: 'abort' })}
        >
          Abort
        </button>
      </div>
    </div>
  );
};
