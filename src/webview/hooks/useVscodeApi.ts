import { useEffect } from 'react';
import {
  buildCssFontFamily,
  normalizeFontSettings,
  type FontSettings,
} from '../../shared/fontSettings';
import type { OrbitPersistedState } from '../../shared/orbitSessionState';
import type {
  ExtensionToWebviewMessage,
  LocaleCode,
  WebviewMode,
  WebviewToExtensionMessage,
} from '../../shared/protocol';

interface VsCodeWebviewApi {
  postMessage(message: WebviewToExtensionMessage): void;
  getState(): unknown;
  setState(state: unknown): void;
}

declare global {
  interface Window {
    acquireVsCodeApi?: () => VsCodeWebviewApi;
    __GIT_ORBIT_BOOT__?: {
      mode: WebviewMode;
      locale: LocaleCode;
      fontSettings?: FontSettings;
    };
  }
}

let cachedApi: VsCodeWebviewApi | undefined;

function getApi(): VsCodeWebviewApi {
  if (!cachedApi) {
    if (typeof window.acquireVsCodeApi === 'function') {
      cachedApi = window.acquireVsCodeApi();
    } else {
      cachedApi = {
        postMessage: () => {},
        getState: () => undefined,
        setState: () => {},
      };
    }
  }
  return cachedApi;
}

export function postToExtension(message: WebviewToExtensionMessage): void {
  getApi().postMessage(message);
}

export function getPersistedState(): unknown {
  return getApi().getState();
}

export function setPersistedState(state: OrbitPersistedState): void {
  getApi().setState(state);
}

export function useExtensionMessages(handler: (msg: ExtensionToWebviewMessage) => void): void {
  useEffect(() => {
    const listener = (event: MessageEvent<ExtensionToWebviewMessage>) => {
      if (event.data && typeof event.data.type === 'string') {
        handler(event.data);
      }
    };
    window.addEventListener('message', listener);
    return () => window.removeEventListener('message', listener);
  }, [handler]);
}

export function applyFontSettingsToDocument(settings: FontSettings): void {
  const normalized = normalizeFontSettings(settings);
  const root = document.documentElement;
  root.style.setProperty('--orbit-font-family', buildCssFontFamily(normalized.fontFamily));
  root.style.setProperty('--orbit-font-size', `${normalized.fontSize}px`);
}

export function getBootConfig(): {
  mode: WebviewMode;
  locale: LocaleCode;
  fontSettings: FontSettings;
} {
  const boot = window.__GIT_ORBIT_BOOT__;
  return {
    mode: boot?.mode ?? 'panel',
    locale: boot?.locale ?? 'en',
    fontSettings: normalizeFontSettings(boot?.fontSettings),
  };
}
