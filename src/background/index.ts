import { ALARM_NAMES, PORT_NAMES } from '../shared/constants';
import type { RpcResponse, UiToBackgroundMessage } from '../shared/messages';
import { ContextMenuManager } from './context-menus';
import { IsolationEngine } from './engine';

const engine = new IsolationEngine();
const contextMenus = new ContextMenuManager(engine);

engine.onStateChanged(() => {
  contextMenus.scheduleRebuild();
});

// ==================== Installation & Startup ====================

chrome.runtime.onInstalled.addListener(() => {
  void (async () => {
    await engine.ensureHydrated();
    await engine.rebuildAllActiveDnrRules();
    await contextMenus.rebuildMenus();
    chrome.alarms.create(ALARM_NAMES.COOKIE_GC, { periodInMinutes: 30 });
  })();
});

chrome.runtime.onStartup.addListener(() => {
  void (async () => {
    await engine.handleBrowserStartup();
    await contextMenus.rebuildMenus();
    chrome.alarms.create(ALARM_NAMES.COOKIE_GC, { periodInMinutes: 30 });
  })();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_NAMES.COOKIE_GC) {
    void engine.runGarbageCollection();
  }
});

// ==================== Context Menus ====================

chrome.contextMenus.onClicked.addListener((info, tab) => {
  void contextMenus.handleClick(info, tab).catch((err) => {
    console.error('[TGCI] Context menu action failed:', err);
  });
});

chrome.commands?.onCommand.addListener((command, tab) => {
  const nextIndex =
    tab && typeof tab.index === 'number' ? tab.index + 1 : undefined;
  const windowId = tab?.windowId;
  if (command === 'new-isolated-tab') {
    void engine.createIsolatedTab({ windowId, index: nextIndex }).catch((err) => {
      console.error('[TGCI] Command new-isolated-tab failed:', err);
    });
  } else if (command === 'new-isolated-group') {
    void engine.createIsolatedGroup({ windowId, index: nextIndex }).catch((err) => {
      console.error('[TGCI] Command new-isolated-group failed:', err);
    });
  }
});

// ==================== Tab & TabGroup Lifecycle ====================

chrome.tabs.onCreated.addListener((tab) => {
  void engine.handleTabCreated(tab);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  void engine.handleTabUpdated(tabId, changeInfo, tab);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void engine.handleTabRemoved(tabId);
});

chrome.tabs.onAttached.addListener((tabId) => {
  void engine.handleTabAttached(tabId);
});

chrome.tabGroups.onCreated.addListener(() => {
  contextMenus.scheduleRebuild();
});

chrome.tabGroups.onUpdated.addListener((group) => {
  void engine.handleTabGroupUpdated(group);
});

chrome.tabGroups.onRemoved.addListener((group) => {
  void engine.handleTabGroupRemoved(group);
});

// ==================== WebNavigation & Content Bridge ====================

chrome.webNavigation.onCommitted.addListener((details) => {
  void engine.handleNavigationCommitted(details);
});

chrome.webNavigation.onCreatedNavigationTarget.addListener((details) => {
  void engine.handleCreatedNavigationTarget(details);
});

chrome.webNavigation.onTabReplaced.addListener((details) => {
  void engine.handleTabReplaced(details.tabId, details.replacedTabId);
});

chrome.runtime.onConnect.addListener((port) => {
  if (port.name === PORT_NAMES.CONTENT_BRIDGE) {
    engine.handlePortConnect(port);
  }
});

// ==================== Network Observation & Default Cookie Guardian ====================

chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    void engine.handleBeforeRequest(details);
  },
  { urls: ['<all_urls>'] }
);

chrome.webRequest.onBeforeRedirect.addListener(
  (details) => {
    void engine.handleBeforeRedirect(details);
  },
  { urls: ['<all_urls>'] }
);

chrome.webRequest.onHeadersReceived.addListener(
  (details) => {
    void engine.handleHeadersReceived(details);
  },
  { urls: ['<all_urls>'] },
  ['responseHeaders', 'extraHeaders']
);

chrome.cookies.onChanged.addListener((changeInfo) => {
  void engine.guardian.handleNativeCookieChanged(changeInfo);
});

// ==================== UI Message RPC Router ====================

async function dispatchUiMessage(msg: UiToBackgroundMessage): Promise<unknown> {
  switch (msg.type) {
    case 'GET_SNAPSHOT':
      return engine.getSnapshot(msg.windowId);
    case 'ENABLE_ISOLATION':
      return engine.enableIsolation({
        groupId: msg.groupId,
        startEmpty: msg.startEmpty,
        reloadTabs: msg.reloadTabs,
        restoreProfileId: msg.restoreProfileId,
      });
    case 'DISABLE_ISOLATION':
      return engine.disableIsolation({
        groupId: msg.groupId,
        deleteJar: msg.deleteJar,
        reloadTabs: msg.reloadTabs,
      });
    case 'CLEAR_GROUP_COOKIES':
      return engine.clearGroupCookies({
        groupId: msg.groupId,
        domains: msg.domains,
        reloadTabs: msg.reloadTabs,
      });
    case 'ENABLE_TAB_ISOLATION':
      return engine.enableTabIsolation({
        tabId: msg.tabId,
        color: msg.color,
        reloadTab: msg.reloadTab,
        restoreProfileId: msg.restoreProfileId,
      });
    case 'DISABLE_TAB_ISOLATION':
      return engine.disableTabIsolation({
        tabId: msg.tabId,
        deleteJar: msg.deleteJar,
        reloadTab: msg.reloadTab,
      });
    case 'CLEAR_TAB_COOKIES':
      return engine.clearTabCookies({
        tabId: msg.tabId,
        domains: msg.domains,
        reloadTab: msg.reloadTab,
      });
    case 'CREATE_ISOLATED_TAB':
      return engine.createIsolatedTab({
        url: msg.url,
        color: msg.color,
        windowId: msg.windowId,
      });
    case 'TRANSFER_COOKIES':
      return engine.transferCookies(msg.payload);
    case 'GET_ENDPOINT_DOMAINS':
      return engine.getEndpointDomains(msg.endpoint);
    case 'GET_GROUP_COOKIES':
      return engine.getGroupCookies(msg.groupId, msg.domain, msg.profileId);
    case 'GET_GROUP_LOCAL_STORAGE':
      return engine.getGroupLocalStorage(msg.groupId, msg.origin, msg.profileId);
    case 'DELETE_GROUP_COOKIE':
      return engine.deleteGroupCookie(
        msg.groupId,
        msg.domain,
        msg.path,
        msg.name,
        msg.profileId
      );
    case 'DELETE_GROUP_LOCAL_STORAGE_KEY':
      return engine.deleteGroupLocalStorageKey(
        msg.groupId,
        msg.origin,
        msg.key,
        msg.profileId
      );
    case 'IMPORT_GROUP_COOKIES':
      return engine.importGroupCookies(
        msg.groupId,
        msg.cookies,
        msg.replaceExisting,
        msg.profileId
      );
    case 'CREATE_ISOLATED_GROUP':
      return engine.createIsolatedGroup({
        title: msg.title,
        color: msg.color,
        url: msg.url,
        windowId: msg.windowId,
      });
    case 'DELETE_ARCHIVED_PROFILE':
      return engine.deleteArchivedProfile(msg.profileId);
    case 'UPDATE_SETTINGS':
      return engine.updateSettings(msg.patch);
    case 'RESET_ALL_DATA':
      return engine.resetAllData();
    case 'OPEN_SIDEPANEL': {
      let winId = msg.windowId;
      if (winId === undefined) {
        const win = await chrome.windows.getLastFocused();
        winId = win.id;
      }
      if (winId !== undefined && chrome.sidePanel?.open) {
        try {
          await chrome.sidePanel.open({ windowId: winId });
          return { opened: true };
        } catch {
          // Fall back to opening in a new tab if user gesture was lost across RPC
        }
      }
      await chrome.tabs.create({
        url: chrome.runtime.getURL('sidepanel.html'),
        windowId: winId,
      });
      return { opened: true };
    }
    default:
      throw new Error(`Unsupported message type`);
  }
}

chrome.runtime.onMessage.addListener(
  (
    message: UiToBackgroundMessage,
    _sender: chrome.runtime.MessageSender,
    sendResponse: (response: RpcResponse) => void
  ) => {
    void dispatchUiMessage(message)
      .then((data) => sendResponse({ ok: true, data }))
      .catch((err: unknown) => {
        const errorMsg = err instanceof Error ? err.message : String(err);
        sendResponse({ ok: false, error: errorMsg });
      });
    return true; // keep async message channel open
  }
);
