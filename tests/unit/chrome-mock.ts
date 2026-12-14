import { normalizeDomainKey } from '../../src/shared/rfc6265';

export interface MockChromeEnv {
  localStore: Map<string, unknown>;
  sessionStore: Map<string, unknown>;
  nativeCookies: chrome.cookies.Cookie[];
  sessionRules: chrome.declarativeNetRequest.Rule[];
  groups: Map<number, chrome.tabGroups.TabGroup>;
  tabs: Map<number, chrome.tabs.Tab>;
  reloadedTabIds: number[];
  executedScripts: unknown[];
  registeredContentScripts: Map<string, chrome.scripting.RegisteredContentScript>;
  actionBadges: Map<number, { text: string; color?: string }>;
  cookieChangedListeners: Array<(info: chrome.cookies.CookieChangeInfo) => void>;
}

function createStorageArea(map: Map<string, unknown>) {
  return {
    async get(keys?: string | string[] | Record<string, unknown> | null) {
      if (!keys) {
        return Object.fromEntries(map.entries());
      }
      if (typeof keys === 'string') {
        return map.has(keys) ? { [keys]: structuredClone(map.get(keys)) } : {};
      }
      if (Array.isArray(keys)) {
        const out: Record<string, unknown> = {};
        for (const k of keys) {
          if (map.has(k)) out[k] = structuredClone(map.get(k));
        }
        return out;
      }
      const out: Record<string, unknown> = {};
      for (const [k, defVal] of Object.entries(keys)) {
        out[k] = map.has(k) ? structuredClone(map.get(k)) : defVal;
      }
      return out;
    },
    async set(items: Record<string, unknown>) {
      for (const [k, v] of Object.entries(items)) {
        map.set(k, structuredClone(v));
      }
    },
    async remove(keys: string | string[]) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) {
        map.delete(k);
      }
    },
    async clear() {
      map.clear();
    },
  };
}

export function installMockChrome(): MockChromeEnv {
  const env: MockChromeEnv = {
    localStore: new Map(),
    sessionStore: new Map(),
    nativeCookies: [],
    sessionRules: [],
    groups: new Map(),
    tabs: new Map(),
    reloadedTabIds: [],
    executedScripts: [],
    registeredContentScripts: new Map(),
    actionBadges: new Map(),
    cookieChangedListeners: [],
  };

  let nextTabId = 100;
  let nextGroupId = 10;

  const fireCookieChanged = (removed: boolean, cookie: chrome.cookies.Cookie) => {
    for (const fn of env.cookieChangedListeners) {
      fn({ removed, cookie: structuredClone(cookie), cause: 'explicit' });
    }
  };

  const chromeMock = {
    storage: {
      local: createStorageArea(env.localStore),
      session: createStorageArea(env.sessionStore),
    },
    cookies: {
      onChanged: {
        addListener(fn: (info: chrome.cookies.CookieChangeInfo) => void) {
          env.cookieChangedListeners.push(fn);
        },
      },
      async getAllCookieStores() {
        return [{ id: '0', tabIds: Array.from(env.tabs.keys()) }];
      },
      async getAll(details: chrome.cookies.GetAllDetails = {}) {
        return env.nativeCookies
          .filter((c) => {
            if (details.storeId && c.storeId !== details.storeId) return false;
            if (details.domain) {
              const target = normalizeDomainKey(details.domain);
              const cDom = normalizeDomainKey(c.domain);
              if (cDom !== target && !cDom.endsWith(`.${target}`)) return false;
            }
            if (details.name && c.name !== details.name) return false;
            return true;
          })
          .map((c) => structuredClone(c));
      },
      async set(details: chrome.cookies.SetDetails) {
        const url = new URL(details.url);
        const hostOnly = !details.domain;
        const domain = hostOnly
          ? url.hostname.toLowerCase()
          : details.domain!.startsWith('.')
            ? details.domain!.toLowerCase()
            : `.${details.domain!.toLowerCase()}`;
        const path = details.path || '/';
        const storeId = details.storeId || '0';
        const cookie: chrome.cookies.Cookie = {
          name: details.name || '',
          value: details.value || '',
          domain,
          hostOnly,
          path,
          secure: Boolean(details.secure),
          httpOnly: Boolean(details.httpOnly),
          sameSite: details.sameSite || 'unspecified',
          session: details.expirationDate === undefined,
          expirationDate: details.expirationDate,
          storeId,
        };

        const idx = env.nativeCookies.findIndex(
          (c) =>
            c.storeId === storeId &&
            c.domain === cookie.domain &&
            c.path === cookie.path &&
            c.name === cookie.name
        );
        if (idx !== -1) {
          env.nativeCookies[idx] = cookie;
        } else {
          env.nativeCookies.push(cookie);
        }
        fireCookieChanged(false, cookie);
        return structuredClone(cookie);
      },
      async remove(details: chrome.cookies.CookieDetails) {
        const url = new URL(details.url);
        const host = url.hostname.toLowerCase();
        const storeId = details.storeId || '0';
        const idx = env.nativeCookies.findIndex(
          (c) =>
            c.storeId === storeId &&
            c.name === details.name &&
            normalizeDomainKey(c.domain) === host
        );
        if (idx !== -1) {
          const [removed] = env.nativeCookies.splice(idx, 1);
          fireCookieChanged(true, removed);
          return {
            url: details.url,
            name: details.name,
            storeId,
          };
        }
        return null;
      },
    },
    declarativeNetRequest: {
      async getSessionRules() {
        return env.sessionRules.map((r) => structuredClone(r));
      },
      async updateSessionRules(opts: chrome.declarativeNetRequest.UpdateRuleOptions) {
        if (opts.removeRuleIds && opts.removeRuleIds.length > 0) {
          const rmSet = new Set(opts.removeRuleIds);
          env.sessionRules = env.sessionRules.filter((r) => !rmSet.has(r.id));
        }
        if (opts.addRules && opts.addRules.length > 0) {
          for (const rule of opts.addRules) {
            if (env.sessionRules.some((r) => r.id === rule.id)) {
              throw new Error(`Duplicate DNR rule ID: ${rule.id}`);
            }
            env.sessionRules.push(structuredClone(rule));
          }
        }
      },
    },
    tabGroups: {
      TAB_GROUP_ID_NONE: -1,
      async query(info: chrome.tabGroups.QueryInfo = {}) {
        return Array.from(env.groups.values())
          .filter((g) => {
            if (info.windowId !== undefined && g.windowId !== info.windowId) {
              return false;
            }
            return true;
          })
          .map((g) => structuredClone(g));
      },
      async get(groupId: number) {
        const g = env.groups.get(groupId);
        if (!g) throw new Error(`No group with id: ${groupId}`);
        return structuredClone(g);
      },
      async update(
        groupId: number,
        props: chrome.tabGroups.UpdateProperties
      ) {
        const g = env.groups.get(groupId);
        if (!g) throw new Error(`No group with id: ${groupId}`);
        if (props.title !== undefined) g.title = props.title;
        if (props.color !== undefined) g.color = props.color;
        if (props.collapsed !== undefined) g.collapsed = props.collapsed;
        return structuredClone(g);
      },
    },
    tabs: {
      async query(info: chrome.tabs.QueryInfo = {}) {
        return Array.from(env.tabs.values())
          .filter((t) => {
            if (info.groupId !== undefined && t.groupId !== info.groupId) {
              return false;
            }
            if (info.windowId !== undefined && t.windowId !== info.windowId) {
              return false;
            }
            if (info.active !== undefined && t.active !== info.active) {
              return false;
            }
            return true;
          })
          .map((t) => structuredClone(t));
      },
      async get(tabId: number) {
        const t = env.tabs.get(tabId);
        if (!t) throw new Error(`No tab with id: ${tabId}`);
        return structuredClone(t);
      },
      async update(tabId: number, props: chrome.tabs.UpdateProperties) {
        const t = env.tabs.get(tabId);
        if (!t) throw new Error(`No tab with id: ${tabId}`);
        if (props.url !== undefined) t.url = props.url;
        if (props.active !== undefined) t.active = props.active;
        return structuredClone(t);
      },
      async create(props: chrome.tabs.CreateProperties) {
        const id = nextTabId++;
        const tab = {
          id,
          index: env.tabs.size,
          windowId: props.windowId ?? 1,
          highlighted: false,
          active: Boolean(props.active),
          pinned: false,
          incognito: false,
          discarded: false,
          autoDiscardable: true,
          groupId: -1,
          url: props.url || 'about:blank',
          title: props.url || 'New Tab',
        } as chrome.tabs.Tab;
        env.tabs.set(id, tab);
        return structuredClone(tab);
      },
      async group(options: chrome.tabs.GroupOptions) {
        const groupId = options.groupId ?? nextGroupId++;
        if (!env.groups.has(groupId)) {
          env.groups.set(groupId, {
            id: groupId,
            windowId: options.createProperties?.windowId ?? 1,
            collapsed: false,
            color: 'grey',
            title: '',
          });
        }
        const ids = Array.isArray(options.tabIds)
          ? options.tabIds
          : options.tabIds !== undefined
            ? [options.tabIds]
            : [];
        for (const tid of ids) {
          const t = env.tabs.get(tid);
          if (t) t.groupId = groupId;
        }
        return groupId;
      },
      async reload(tabId: number) {
        env.reloadedTabIds.push(tabId);
      },
    },
    windows: {
      async getLastFocused() {
        return { id: 1 };
      },
    },
    action: {
      async setBadgeText(details: chrome.action.BadgeTextDetails) {
        if (details.tabId !== undefined) {
          const cur = env.actionBadges.get(details.tabId) ?? { text: '' };
          cur.text = details.text ?? '';
          env.actionBadges.set(details.tabId, cur);
        }
      },
      async setBadgeBackgroundColor(details: chrome.action.BadgeColorDetails) {
        if (details.tabId !== undefined) {
          const cur = env.actionBadges.get(details.tabId) ?? { text: '' };
          cur.color = typeof details.color === 'string' ? details.color : String(details.color);
          env.actionBadges.set(details.tabId, cur);
        }
      },
    },
    scripting: {
      async executeScript(injection: unknown) {
        env.executedScripts.push(injection);
        return [];
      },
      async getRegisteredContentScripts() {
        return Array.from(env.registeredContentScripts.values()).map((s) =>
          structuredClone(s)
        );
      },
      async registerContentScripts(
        scripts: chrome.scripting.RegisteredContentScript[]
      ) {
        for (const s of scripts) {
          env.registeredContentScripts.set(s.id, structuredClone(s));
        }
      },
      async unregisterContentScripts(filter?: { ids?: string[] }) {
        if (!filter?.ids) {
          env.registeredContentScripts.clear();
          return;
        }
        for (const id of filter.ids) {
          env.registeredContentScripts.delete(id);
        }
      },
    },
  };

  (globalThis as unknown as { chrome: unknown }).chrome = chromeMock;
  return env;
}
