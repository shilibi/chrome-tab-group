import { createTranslator } from '../shared/i18n';
import type { TransferEndpoint } from '../shared/types';
import type { IsolationEngine } from './engine';

const MENU_ROOT_ID = 'tgci:root';

// Link-only quick open items (shown at top when right-clicking a link)
const MENU_LINK_OPEN_TAB_ID = 'tgci:link_open_tab';
const MENU_LINK_OPEN_GROUP_ID = 'tgci:link_open_group';

// Quick create items (page / tab)
const MENU_NEW_TAB_ID = 'tgci:new_tab';
const MENU_NEW_TAB_CURRENT_URL_ID = 'tgci:new_tab_current_url';
const MENU_NEW_GROUP_ID = 'tgci:new_group';

// Submenu parents for clean grouping
const MENU_CURRENT_TAB_PARENT = 'tgci:sub_current_tab';
const MENU_CURRENT_GROUP_PARENT = 'tgci:sub_current_group';
const MENU_TRANSFER_PARENT = 'tgci:sub_transfer';

// Current tab actions
const MENU_ENABLE_TAB_ID = 'tgci:enable_tab';
const MENU_DISABLE_TAB_ID = 'tgci:disable_tab';
const MENU_CLEAR_TAB_ID = 'tgci:clear_tab';

// Current group actions
const MENU_ENABLE_GROUP_ID = 'tgci:enable_group';
const MENU_DISABLE_GROUP_ID = 'tgci:disable_group';
const MENU_CLEAR_GROUP_ID = 'tgci:clear_group';

// Transfer submenus
const MENU_OVERWRITE_TO_PARENT = 'tgci:overwrite_to';
const MENU_IMPORT_FROM_PARENT = 'tgci:import_from';
const MENU_OPEN_SIDEPANEL_ID = 'tgci:open_sidepanel';

// Toolbar extension icon (action) quick items
const MENU_ACTION_NEW_TAB_ID = 'tgci:action_new_tab';
const MENU_ACTION_NEW_GROUP_ID = 'tgci:action_new_group';
const MENU_ACTION_OPEN_SIDEPANEL_ID = 'tgci:action_open_sidepanel';

const OVERWRITE_TO_GROUP_PREFIX = 'tgci:to_group:';
const OVERWRITE_TO_TAB_PREFIX = 'tgci:to_tab:';
const IMPORT_FROM_GROUP_PREFIX = 'tgci:from_group:';
const IMPORT_FROM_TAB_PREFIX = 'tgci:from_tab:';
const IMPORT_FROM_DEFAULT_ID = 'tgci:from_default';

const TAB_GROUP_ID_NONE = -1;

let rebuildScheduled: ReturnType<typeof setTimeout> | null = null;
let supportsTabContext: boolean | null = null;

async function detectPageTabContexts(): Promise<chrome.contextMenus.ContextType[]> {
  if (supportsTabContext !== null) {
    return supportsTabContext
      ? (['page', 'tab'] as unknown as chrome.contextMenus.ContextType[])
      : ['page'];
  }

  try {
    await new Promise<void>((resolve, reject) => {
      chrome.contextMenus.create(
        {
          id: 'tgci:probe_tab_context',
          title: 'probe',
          contexts: ['tab'] as unknown as chrome.contextMenus.ContextType[],
        },
        () => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
          } else {
            resolve();
          }
        }
      );
    });
    await new Promise<void>((resolve) => {
      chrome.contextMenus.remove('tgci:probe_tab_context', () => resolve());
    });
    supportsTabContext = true;
  } catch {
    supportsTabContext = false;
  }

  return supportsTabContext
    ? (['page', 'tab'] as unknown as chrome.contextMenus.ContextType[])
    : ['page'];
}

function createMenu(props: chrome.contextMenus.CreateProperties): Promise<void> {
  return new Promise((resolve) => {
    chrome.contextMenus.create(props, () => {
      void chrome.runtime.lastError;
      resolve();
    });
  });
}

function removeAllMenus(): Promise<void> {
  return new Promise((resolve) => {
    chrome.contextMenus.removeAll(() => {
      void chrome.runtime.lastError;
      resolve();
    });
  });
}

function isHttpUrl(url?: string): url is string {
  return Boolean(url && /^https?:\/\//i.test(url));
}

export class ContextMenuManager {
  constructor(private readonly engine: IsolationEngine) {}

  scheduleRebuild(): void {
    if (rebuildScheduled !== null) {
      clearTimeout(rebuildScheduled);
    }
    rebuildScheduled = setTimeout(() => {
      rebuildScheduled = null;
      void this.rebuildMenus();
    }, 120);
  }

  async rebuildMenus(): Promise<void> {
    if (!chrome.contextMenus) return;
    await this.engine.ensureHydrated();

    const pageTabContexts = await detectPageTabContexts();
    const rootContexts = [
      ...pageTabContexts,
      'link',
    ] as chrome.contextMenus.ContextType[];
    const linkContexts: chrome.contextMenus.ContextType[] = ['link'];
    const actionContexts: chrome.contextMenus.ContextType[] = ['action'];

    const snapshot = await this.engine.getSnapshot();
    const t = createTranslator(snapshot.settings.language);

    await removeAllMenus();

    // ==================== 1. Toolbar Icon (action) Quick Menu ====================
    await createMenu({
      id: MENU_ACTION_NEW_TAB_ID,
      title: t('menu.actionNewTab'),
      contexts: actionContexts,
    });
    await createMenu({
      id: MENU_ACTION_NEW_GROUP_ID,
      title: t('menu.actionNewGroup'),
      contexts: actionContexts,
    });
    await createMenu({
      id: 'tgci:action_sep',
      type: 'separator',
      contexts: actionContexts,
    });
    await createMenu({
      id: MENU_ACTION_OPEN_SIDEPANEL_ID,
      title: t('menu.openSidePanel'),
      contexts: actionContexts,
    });

    // ==================== 2. Page / Tab / Link Root Menu ====================
    await createMenu({
      id: MENU_ROOT_ID,
      title: t('menu.root'),
      contexts: rootContexts,
    });

    // Link-only quick open actions (only visible when right-clicking a link)
    await createMenu({
      id: MENU_LINK_OPEN_TAB_ID,
      parentId: MENU_ROOT_ID,
      title: t('menu.linkOpenTab'),
      contexts: linkContexts,
    });
    await createMenu({
      id: MENU_LINK_OPEN_GROUP_ID,
      parentId: MENU_ROOT_ID,
      title: t('menu.linkOpenGroup'),
      contexts: linkContexts,
    });
    await createMenu({
      id: 'tgci:sep_link',
      parentId: MENU_ROOT_ID,
      type: 'separator',
      contexts: linkContexts,
    });

    // Primary section: Create new isolated tab / group (1-click access at top)
    await createMenu({
      id: MENU_NEW_TAB_ID,
      parentId: MENU_ROOT_ID,
      title: t('menu.newTab'),
      contexts: pageTabContexts,
    });
    await createMenu({
      id: MENU_NEW_TAB_CURRENT_URL_ID,
      parentId: MENU_ROOT_ID,
      title: t('menu.newTabCurrentUrl'),
      contexts: pageTabContexts,
    });
    await createMenu({
      id: MENU_NEW_GROUP_ID,
      parentId: MENU_ROOT_ID,
      title: t('menu.newGroup'),
      contexts: pageTabContexts,
    });

    await createMenu({
      id: 'tgci:sep_manage',
      parentId: MENU_ROOT_ID,
      type: 'separator',
      contexts: pageTabContexts,
    });

    // Secondary section: Cleanly grouped submenus (zero flat clutter)
    await createMenu({
      id: MENU_CURRENT_TAB_PARENT,
      parentId: MENU_ROOT_ID,
      title: t('menu.subCurrentTab'),
      contexts: pageTabContexts,
    });
    await createMenu({
      id: MENU_ENABLE_TAB_ID,
      parentId: MENU_CURRENT_TAB_PARENT,
      title: t('menu.enableTab'),
      contexts: pageTabContexts,
    });
    await createMenu({
      id: MENU_DISABLE_TAB_ID,
      parentId: MENU_CURRENT_TAB_PARENT,
      title: t('menu.disableTab'),
      contexts: pageTabContexts,
    });
    await createMenu({
      id: 'tgci:sep_tab_clear',
      parentId: MENU_CURRENT_TAB_PARENT,
      type: 'separator',
      contexts: pageTabContexts,
    });
    await createMenu({
      id: MENU_CLEAR_TAB_ID,
      parentId: MENU_CURRENT_TAB_PARENT,
      title: t('menu.clearTab'),
      contexts: pageTabContexts,
    });

    await createMenu({
      id: MENU_CURRENT_GROUP_PARENT,
      parentId: MENU_ROOT_ID,
      title: t('menu.subCurrentGroup'),
      contexts: pageTabContexts,
    });
    await createMenu({
      id: MENU_ENABLE_GROUP_ID,
      parentId: MENU_CURRENT_GROUP_PARENT,
      title: t('menu.enableGroup'),
      contexts: pageTabContexts,
    });
    await createMenu({
      id: MENU_DISABLE_GROUP_ID,
      parentId: MENU_CURRENT_GROUP_PARENT,
      title: t('menu.disableGroup'),
      contexts: pageTabContexts,
    });
    await createMenu({
      id: 'tgci:sep_group_clear',
      parentId: MENU_CURRENT_GROUP_PARENT,
      type: 'separator',
      contexts: pageTabContexts,
    });
    await createMenu({
      id: MENU_CLEAR_GROUP_ID,
      parentId: MENU_CURRENT_GROUP_PARENT,
      title: t('menu.clearGroup'),
      contexts: pageTabContexts,
    });

    // Transfer submenu
    await createMenu({
      id: MENU_TRANSFER_PARENT,
      parentId: MENU_ROOT_ID,
      title: t('menu.subTransfer'),
      contexts: pageTabContexts,
    });
    await createMenu({
      id: MENU_OVERWRITE_TO_PARENT,
      parentId: MENU_TRANSFER_PARENT,
      title: t('menu.overwriteTo'),
      contexts: pageTabContexts,
    });
    await createMenu({
      id: MENU_IMPORT_FROM_PARENT,
      parentId: MENU_TRANSFER_PARENT,
      title: t('menu.importFrom'),
      contexts: pageTabContexts,
    });

    await createMenu({
      id: IMPORT_FROM_DEFAULT_ID,
      parentId: MENU_IMPORT_FROM_PARENT,
      title: t('menu.importFromDefault'),
      contexts: pageTabContexts,
    });

    let overwriteTargetCount = 0;

    // Isolated single tabs
    for (const item of snapshot.isolatedTabs) {
      const shortTitle =
        item.title.length > 20 ? `${item.title.slice(0, 20)}…` : item.title;
      const label = t('menu.itemTabLabel', {
        index: item.badgeIndex ?? 1,
        title: shortTitle,
      });
      await createMenu({
        id: `${OVERWRITE_TO_TAB_PREFIX}${item.tabId}`,
        parentId: MENU_OVERWRITE_TO_PARENT,
        title: `→ ${label}`,
        contexts: pageTabContexts,
      });
      overwriteTargetCount++;
      await createMenu({
        id: `${IMPORT_FROM_TAB_PREFIX}${item.tabId}`,
        parentId: MENU_IMPORT_FROM_PARENT,
        title: `← ${label}`,
        contexts: pageTabContexts,
      });
    }

    // Tab groups
    for (const g of snapshot.groups) {
      const isIsolated = g.mode === 'isolated';
      const label = t('menu.itemGroupLabel', {
        title: g.title || t('common.unnamedGroupShort', { id: g.groupId }),
        suffix: isIsolated ? '' : t('menu.itemGroupDefaultSuffix'),
      });
      if (isIsolated) {
        await createMenu({
          id: `${OVERWRITE_TO_GROUP_PREFIX}${g.groupId}`,
          parentId: MENU_OVERWRITE_TO_PARENT,
          title: `→ ${label}`,
          contexts: pageTabContexts,
        });
        overwriteTargetCount++;
      }
      await createMenu({
        id: `${IMPORT_FROM_GROUP_PREFIX}${g.groupId}`,
        parentId: MENU_IMPORT_FROM_PARENT,
        title: `← ${label}`,
        contexts: pageTabContexts,
      });
    }

    if (overwriteTargetCount === 0) {
      await createMenu({
        id: 'tgci:no_overwrite_targets',
        parentId: MENU_OVERWRITE_TO_PARENT,
        title: t('menu.noOverwriteTargets'),
        enabled: false,
        contexts: pageTabContexts,
      });
    }

    await createMenu({
      id: 'tgci:sep_footer',
      parentId: MENU_ROOT_ID,
      type: 'separator',
      contexts: pageTabContexts,
    });

    await createMenu({
      id: MENU_OPEN_SIDEPANEL_ID,
      parentId: MENU_ROOT_ID,
      title: t('menu.openSidePanel'),
      contexts: pageTabContexts,
    });
  }

  private resolveCurrentEndpoint(tab: chrome.tabs.Tab): TransferEndpoint {
    if (tab.id !== undefined && this.engine.getSingleTabProfileId(tab.id)) {
      return { type: 'tab', tabId: tab.id };
    }
    if (
      tab.groupId !== undefined &&
      tab.groupId !== TAB_GROUP_ID_NONE &&
      this.engine.getProfileIdForGroup(tab.groupId)
    ) {
      return { type: 'group', groupId: tab.groupId };
    }
    if (tab.id !== undefined) {
      return { type: 'tab', tabId: tab.id };
    }
    return { type: 'default' };
  }

  async handleClick(
    info: chrome.contextMenus.OnClickData,
    tab?: chrome.tabs.Tab
  ): Promise<void> {
    const id = String(info.menuItemId);

    // IMPORTANT: chrome.sidePanel.open() strictly requires an active user gesture
    // and MUST be invoked synchronously before any `await`!
    const openSidePanelWithGesture = async (): Promise<void> => {
      const openOpts =
        tab?.windowId !== undefined
          ? { windowId: tab.windowId }
          : tab?.id !== undefined
            ? { tabId: tab.id }
            : null;

      if (openOpts && chrome.sidePanel?.open) {
        try {
          await chrome.sidePanel.open(openOpts);
          return;
        } catch (err) {
          console.warn('[TGCI] sidePanel.open failed, falling back to tab:', err);
        }
      }
      await chrome.tabs.create({
        url: chrome.runtime.getURL('sidepanel.html'),
        windowId: tab?.windowId,
      });
    };

    if (id === MENU_OPEN_SIDEPANEL_ID || id === MENU_ACTION_OPEN_SIDEPANEL_ID) {
      await openSidePanelWithGesture();
      return;
    }

    const nextIndex =
      tab && typeof tab.index === 'number' ? tab.index + 1 : undefined;
    const windowId = tab?.windowId;

    // Quick create actions (work even without a target tab/group)
    if (id === MENU_NEW_TAB_ID || id === MENU_ACTION_NEW_TAB_ID) {
      await this.engine.createIsolatedTab({ windowId, index: nextIndex });
      return;
    }

    if (id === MENU_NEW_TAB_CURRENT_URL_ID) {
      const currentUrl = tab?.url || tab?.pendingUrl;
      await this.engine.createIsolatedTab({
        url: isHttpUrl(currentUrl) ? currentUrl : undefined,
        windowId,
        index: nextIndex,
      });
      return;
    }

    if (id === MENU_NEW_GROUP_ID || id === MENU_ACTION_NEW_GROUP_ID) {
      await this.engine.createIsolatedGroup({ windowId, index: nextIndex });
      return;
    }

    if (id === MENU_LINK_OPEN_TAB_ID) {
      await this.engine.createIsolatedTab({
        url: isHttpUrl(info.linkUrl) ? info.linkUrl : undefined,
        windowId,
        index: nextIndex,
      });
      return;
    }

    if (id === MENU_LINK_OPEN_GROUP_ID) {
      await this.engine.createIsolatedGroup({
        url: isHttpUrl(info.linkUrl) ? info.linkUrl : undefined,
        windowId,
        index: nextIndex,
      });
      return;
    }

    // Group-only actions require tab to be inside a group
    if (
      (id === MENU_ENABLE_GROUP_ID ||
        id === MENU_DISABLE_GROUP_ID ||
        id === MENU_CLEAR_GROUP_ID) &&
      (!tab || tab.groupId === undefined || tab.groupId === TAB_GROUP_ID_NONE)
    ) {
      await openSidePanelWithGesture();
      return;
    }

    if (!tab || tab.id === undefined) {
      await openSidePanelWithGesture();
      return;
    }

    await this.engine.ensureHydrated();
    const currentTabId = tab.id;
    const currentGroupId = tab.groupId ?? TAB_GROUP_ID_NONE;

    if (id === MENU_ENABLE_TAB_ID) {
      await this.engine.enableTabIsolation({ tabId: currentTabId });
      return;
    }

    if (id === MENU_DISABLE_TAB_ID) {
      await this.engine.disableTabIsolation({ tabId: currentTabId });
      return;
    }

    if (id === MENU_CLEAR_TAB_ID) {
      if (this.engine.isTabIsolated(currentTabId)) {
        await this.engine.clearTabCookies({
          tabId: currentTabId,
          reloadTab: true,
        });
      }
      return;
    }

    if (id === MENU_ENABLE_GROUP_ID && currentGroupId !== TAB_GROUP_ID_NONE) {
      await this.engine.enableIsolation({
        groupId: currentGroupId,
        startEmpty: true,
      });
      return;
    }

    if (id === MENU_DISABLE_GROUP_ID && currentGroupId !== TAB_GROUP_ID_NONE) {
      await this.engine.disableIsolation({ groupId: currentGroupId });
      return;
    }

    if (id === MENU_CLEAR_GROUP_ID && currentGroupId !== TAB_GROUP_ID_NONE) {
      if (this.engine.getProfileIdForGroup(currentGroupId)) {
        await this.engine.clearGroupCookies({
          groupId: currentGroupId,
          reloadTabs: true,
        });
      }
      return;
    }

    if (id.startsWith(OVERWRITE_TO_TAB_PREFIX)) {
      const targetTabId = Number(id.slice(OVERWRITE_TO_TAB_PREFIX.length));
      if (!Number.isNaN(targetTabId)) {
        await this.engine.transferCookies({
          source: this.resolveCurrentEndpoint(tab),
          target: { type: 'tab', tabId: targetTabId },
          scope: { mode: 'all' },
          includeLocalStorage: true,
          autoReloadTargetTabs: true,
        });
      }
      return;
    }

    if (id.startsWith(OVERWRITE_TO_GROUP_PREFIX)) {
      const targetGroupId = Number(id.slice(OVERWRITE_TO_GROUP_PREFIX.length));
      if (!Number.isNaN(targetGroupId)) {
        await this.engine.transferCookies({
          source: this.resolveCurrentEndpoint(tab),
          target: { type: 'group', groupId: targetGroupId },
          scope: { mode: 'all' },
          includeLocalStorage: true,
          autoReloadTargetTabs: true,
        });
      }
      return;
    }

    if (id === IMPORT_FROM_DEFAULT_ID) {
      if (!this.engine.isTabIsolated(currentTabId)) {
        await this.engine.enableTabIsolation({
          tabId: currentTabId,
          reloadTab: false,
        });
      }
      await this.engine.transferCookies({
        source: { type: 'default' },
        target: this.resolveCurrentEndpoint(tab),
        scope: { mode: 'source_open_tabs' },
        includeLocalStorage: true,
        autoReloadTargetTabs: true,
      });
      return;
    }

    if (id.startsWith(IMPORT_FROM_TAB_PREFIX)) {
      const sourceTabId = Number(id.slice(IMPORT_FROM_TAB_PREFIX.length));
      if (!Number.isNaN(sourceTabId) && sourceTabId !== currentTabId) {
        if (!this.engine.isTabIsolated(currentTabId)) {
          await this.engine.enableTabIsolation({
            tabId: currentTabId,
            reloadTab: false,
          });
        }
        await this.engine.transferCookies({
          source: { type: 'tab', tabId: sourceTabId },
          target: this.resolveCurrentEndpoint(tab),
          scope: { mode: 'all' },
          includeLocalStorage: true,
          autoReloadTargetTabs: true,
        });
      }
      return;
    }

    if (id.startsWith(IMPORT_FROM_GROUP_PREFIX)) {
      const sourceGroupId = Number(id.slice(IMPORT_FROM_GROUP_PREFIX.length));
      if (!Number.isNaN(sourceGroupId)) {
        if (!this.engine.isTabIsolated(currentTabId)) {
          await this.engine.enableTabIsolation({
            tabId: currentTabId,
            reloadTab: false,
          });
        }
        await this.engine.transferCookies({
          source: { type: 'group', groupId: sourceGroupId },
          target: this.resolveCurrentEndpoint(tab),
          scope: { mode: 'all' },
          includeLocalStorage: true,
          autoReloadTargetTabs: true,
        });
      }
    }
  }
}
