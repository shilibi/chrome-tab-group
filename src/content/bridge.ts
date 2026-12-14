import { PORT_NAMES } from '../shared/constants';
import type {
  BackgroundToContentPortMessage,
  ContentToBackgroundMessage,
} from '../shared/messages';
import type { TabBadgeMeta } from '../shared/types';
import {
  detectServerTimingBadge,
  TabVisualDecorator,
} from './tab-visual';

const BRIDGE_INSTALLED_KEY = '__TGCI_BRIDGE_INSTALLED__';
const VISUAL_DECORATOR_KEY = '__TGCI_VISUAL_DECORATOR__';

function detectServerTimingChannel(): string | null {
  try {
    const navEntries = performance.getEntriesByType(
      'navigation'
    ) as PerformanceNavigationTiming[];
    const timings = navEntries?.[0]?.serverTiming;
    if (!timings) return null;
    for (const entry of timings) {
      if (entry.name === 'tgci' && entry.description) {
        return `tgci_ch_${entry.description}`;
      }
    }
  } catch {
    // ignore
  }
  return null;
}

(function installIsolatedBridge() {
  const win = window as unknown as Record<string, unknown>;
  let token = win.__TGCI_CHANNEL__ as string | undefined;
  const injectedBadge = win.__TGCI_TAB_BADGE__ as TabBadgeMeta | null | undefined;

  if (token) {
    delete win.__TGCI_CHANNEL__;
  } else {
    token = detectServerTimingChannel() ?? undefined;
  }
  if (injectedBadge !== undefined) {
    delete win.__TGCI_TAB_BADGE__;
  }

  // Non-isolated tab: exit immediately without opening a Port or touching DOM (REQ-0)
  if (!token) return;

  // Reuse or create single visual decorator instance per top window
  let decorator = win[VISUAL_DECORATOR_KEY] as TabVisualDecorator | undefined;
  if (!decorator) {
    decorator = new TabVisualDecorator();
    win[VISUAL_DECORATOR_KEY] = decorator;
  }

  // Apply single-tab Favicon badge + title prefix immediately at document_start if present
  const initialBadge = injectedBadge ?? detectServerTimingBadge();
  if (initialBadge) {
    decorator.apply(initialBadge);
  }

  if (win[BRIDGE_INSTALLED_KEY] === token) {
    return;
  }
  win[BRIDGE_INSTALLED_KEY] = token;

  let port: chrome.runtime.Port | null = null;
  let disposed = false;

  function connectPort(): chrome.runtime.Port | null {
    if (disposed) return null;
    try {
      const p = chrome.runtime.connect({ name: PORT_NAMES.CONTENT_BRIDGE });
      p.onMessage.addListener((raw: unknown) => {
        const msg = raw as BackgroundToContentPortMessage;

        if (msg.type === 'ISOLATION_STATE') {
          if (msg.isolated && msg.tabBadge) {
            decorator?.apply(msg.tabBadge);
          } else {
            decorator?.clear();
          }
        } else if (msg.type === 'TAB_BADGE_UPDATED') {
          decorator?.apply(msg.tabBadge);
        }

        window.dispatchEvent(
          new CustomEvent(`${token}:from_bg`, { detail: msg })
        );
        if (msg.type === 'ISOLATION_STATE' && !msg.isolated) {
          disposed = true;
          try {
            p.disconnect();
          } catch {
            // ignore
          }
        }
      });

      p.onDisconnect.addListener(() => {
        // Consume bfcache / SW idle disconnect lastError to avoid
        // "Unchecked runtime.lastError" warnings.
        void chrome.runtime?.lastError;
        if (port === p) {
          port = null;
        }
      });

      const initMsg: ContentToBackgroundMessage = {
        type: 'CONTENT_INIT',
        url: window.location.href,
        origin: window.location.origin,
      };
      p.postMessage(initMsg);
      port = p;
      return p;
    } catch {
      return null;
    }
  }

  function sendToBackground(msg: ContentToBackgroundMessage): void {
    const activePort = port ?? connectPort();
    if (!activePort) return;
    try {
      activePort.postMessage(msg);
    } catch {
      port = null;
      const retry = connectPort();
      try {
        retry?.postMessage(msg);
      } catch {
        // ignore if extension context invalidated
      }
    }
  }

  connectPort();

  // Disconnect cleanly when entering bfcache and reconnect on bfcache restore
  // so restored pages immediately receive fresh Cookie / localStorage / badge state.
  window.addEventListener('pagehide', (ev: PageTransitionEvent) => {
    if (!ev.persisted || !port) return;
    const p = port;
    port = null;
    try {
      p.disconnect();
    } catch {
      // ignore
    }
  });

  window.addEventListener('pageshow', (ev: PageTransitionEvent) => {
    if (!ev.persisted || disposed) return;
    if (!port) {
      connectPort();
    }
  });

  window.addEventListener(`${token}:to_bg`, ((ev: CustomEvent) => {
    const detail = ev.detail as ContentToBackgroundMessage | undefined;
    if (!detail || disposed) return;
    sendToBackground(detail);
  }) as EventListener);
})();
