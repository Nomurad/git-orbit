import { useEffect } from 'react';
import type {
  ExtensionToWebviewMessage,
  LocaleCode,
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
      mode: 'panel' | 'interactive-rebase';
      locale: LocaleCode;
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

export function getBootConfig(): { mode: 'panel' | 'interactive-rebase'; locale: LocaleCode } {
  return (
    window.__GIT_ORBIT_BOOT__ ?? {
      mode: 'panel',
      locale: 'en',
    }
  );
}
