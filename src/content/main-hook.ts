import {
  formatCookieHeader,
  getCookieIdentityKey,
  isCookieExpired,
  matchCookiesForUrl,
  parseSetCookieHeader,
} from '../shared/rfc6265';
import type { VirtualCookie } from '../shared/types';

interface BootstrapPayload {
  token: string;
  profileId?: string;
  cookies: VirtualCookie[];
  localStorage: Record<string, string>;
  isolated: boolean;
}

interface MainHookState {
  token: string;
  profileId: string;
  isolated: boolean;
  cookies: VirtualCookie[];
  lsMap: Map<string, string>;
  ssMap: Map<string, string>;
  origCookieDesc: PropertyDescriptor | undefined;
  origCookieStore: unknown;
  origLocalStorageDesc: PropertyDescriptor | undefined;
  origLocalStorageRef: Storage | null;
  origSessionStorageDesc: PropertyDescriptor | undefined;
  origSessionStorageRef: Storage | null;
  origSwRegister: ((...args: unknown[]) => Promise<unknown>) | null;
  installed: boolean;
  boundTokens: Set<string>;
}

const STATE_KEY = '__TGCI_MAIN_HOOK_STATE__';
const LS_CACHE_PREFIX = '__tgci_ls_cache_v1__:';

/**
 * Synchronously reads Server-Timing markers appended by our DNR Session Rules
 * (available at t=0ms during document_start before any <head> script runs).
 */
function readServerTimingBootstrap(): {
  profileId: string;
  token: string;
  cookies: VirtualCookie[];
} | null {
  try {
    const navEntries = performance.getEntriesByType(
      'navigation'
    ) as PerformanceNavigationTiming[];
    const nav = navEntries?.[0];
    const timings = nav?.serverTiming;
    if (!timings || timings.length === 0) return null;

    let profileId: string | null = null;
    let bestCookieDur = -1;
    let bestCookieDesc = '';

    for (const entry of timings) {
      if (entry.name === 'tgci' && entry.description) {
        profileId = entry.description;
      } else if (entry.name === 'tgci_c' && entry.description) {
        if (entry.duration >= bestCookieDur) {
          bestCookieDur = entry.duration;
          bestCookieDesc = entry.description;
        }
      }
    }

    if (!profileId) return null;

    const cookies: VirtualCookie[] = [];
    if (bestCookieDesc) {
      try {
        const decoded = decodeURIComponent(bestCookieDesc);
        const now = Date.now();
        const host = window.location.hostname.toLowerCase();
        for (const pair of decoded.split(';')) {
          const trimmed = pair.trim();
          if (!trimmed) continue;
          const eq = trimmed.indexOf('=');
          const name = eq === -1 ? '' : trimmed.slice(0, eq).trim();
          const value = eq === -1 ? trimmed : trimmed.slice(eq + 1).trim();
          cookies.push({
            name,
            value,
            domain: host,
            hostOnly: true,
            path: '/',
            secure: window.location.protocol === 'https:',
            httpOnly: false,
            sameSite: 'unspecified',
            session: true,
            creationTime: now,
            lastAccessedTime: now,
          });
        }
      } catch {
        // ignore malformed encoding
      }
    }

    return {
      profileId,
      token: `tgci_ch_${profileId}`,
      cookies,
    };
  } catch {
    return null;
  }
}

/**
 * Checks if a same-origin about:blank / srcdoc subframe inherits isolation from its parent.
 */
function readParentInheritedBootstrap(): {
  profileId: string;
  token: string;
  cookies: VirtualCookie[];
  localStorage: Record<string, string>;
} | null {
  try {
    if (
      window.parent &&
      window.parent !== window &&
      (window.location.href === 'about:blank' ||
        window.location.href === 'about:srcdoc')
    ) {
      const parentState = (
        window.parent as unknown as Record<string, unknown>
      )[STATE_KEY] as MainHookState | undefined;
      if (parentState?.isolated) {
        const lsObj: Record<string, string> = {};
        for (const [k, v] of parentState.lsMap.entries()) {
          lsObj[k] = v;
        }
        return {
          profileId: parentState.profileId,
          token: parentState.token,
          cookies: [...parentState.cookies],
          localStorage: lsObj,
        };
      }
    }
  } catch {
    // cross-origin parent
  }
  return null;
}

(function installMainStorageAndCookieHook() {
  const win = window as unknown as Record<string, unknown>;
  const explicitBootstrap = win.__TGCI_BOOTSTRAP__ as
    | BootstrapPayload
    | undefined;
  if (explicitBootstrap) {
    delete win.__TGCI_BOOTSTRAP__;
  }

  let token = '';
  let profileId = '';
  let isolated = false;
  let initialCookies: VirtualCookie[] = [];
  let initialLs: Record<string, string> | undefined;

  if (explicitBootstrap && explicitBootstrap.token) {
    token = explicitBootstrap.token;
    profileId =
      explicitBootstrap.profileId ||
      token.replace(/^tgci_ch_/, '') ||
      'isolated';
    isolated = explicitBootstrap.isolated;
    initialCookies = explicitBootstrap.cookies || [];
    initialLs = explicitBootstrap.localStorage;
  } else {
    const stBoot = readServerTimingBootstrap();
    if (stBoot) {
      token = stBoot.token;
      profileId = stBoot.profileId;
      isolated = true;
      initialCookies = stBoot.cookies;
    } else {
      const parentBoot = readParentInheritedBootstrap();
      if (parentBoot) {
        token = parentBoot.token;
        profileId = parentBoot.profileId;
        isolated = true;
        initialCookies = parentBoot.cookies;
        initialLs = parentBoot.localStorage;
      } else {
        // Non-isolated tab: exit immediately in <0.02ms with ZERO modification! (REQ-0)
        return;
      }
    }
  }

  const loadMap = (
    entries: Record<string, string> | undefined
  ): Map<string, string> => {
    const map = new Map<string, string>();
    if (entries && typeof entries === 'object') {
      for (const [k, v] of Object.entries(entries)) {
        map.set(k, String(v));
      }
    }
    return map;
  };

  // Capture native storage refs BEFORE we define proxies on window
  const origCookieDesc =
    Object.getOwnPropertyDescriptor(Document.prototype, 'cookie') ??
    Object.getOwnPropertyDescriptor(HTMLDocument.prototype, 'cookie');

  const origLocalStorageDesc =
    Object.getOwnPropertyDescriptor(Window.prototype, 'localStorage') ??
    Object.getOwnPropertyDescriptor(window, 'localStorage');

  const origSessionStorageDesc =
    Object.getOwnPropertyDescriptor(Window.prototype, 'sessionStorage') ??
    Object.getOwnPropertyDescriptor(window, 'sessionStorage');

  let origLocalStorageRef: Storage | null = null;
  let origSessionStorageRef: Storage | null = null;
  try {
    origLocalStorageRef = window.localStorage;
  } catch {
    origLocalStorageRef = null;
  }
  try {
    origSessionStorageRef = window.sessionStorage;
  } catch {
    origSessionStorageRef = null;
  }

  const nativeSsGetItem =
    typeof Storage !== 'undefined' ? Storage.prototype.getItem : null;
  const nativeSsSetItem =
    typeof Storage !== 'undefined' ? Storage.prototype.setItem : null;
  const nativeSsRemoveItem =
    typeof Storage !== 'undefined' ? Storage.prototype.removeItem : null;

  const readHiddenLsCache = (
    ssRef: Storage | null,
    profId: string
  ): Record<string, string> | undefined => {
    if (!ssRef || !nativeSsGetItem || !profId) return undefined;
    try {
      const raw = nativeSsGetItem.call(ssRef, `${LS_CACHE_PREFIX}${profId}`);
      if (!raw) return undefined;
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object') {
        return parsed as Record<string, string>;
      }
    } catch {
      // ignore
    }
    return undefined;
  };

  const writeHiddenLsCache = (
    ssRef: Storage | null,
    profId: string,
    map: Map<string, string>
  ): void => {
    if (!ssRef || !nativeSsSetItem || !profId) return;
    try {
      const obj: Record<string, string> = {};
      for (const [k, v] of map.entries()) {
        obj[k] = v;
      }
      nativeSsSetItem.call(
        ssRef,
        `${LS_CACHE_PREFIX}${profId}`,
        JSON.stringify(obj)
      );
    } catch {
      // ignore quota/security errors
    }
  };

  const clearHiddenLsCache = (ssRef: Storage | null, profId: string): void => {
    if (!ssRef || !nativeSsRemoveItem || !profId) return;
    try {
      nativeSsRemoveItem.call(ssRef, `${LS_CACHE_PREFIX}${profId}`);
    } catch {
      // ignore
    }
  };

  const existing = win[STATE_KEY] as MainHookState | undefined;
  if (existing && existing.installed) {
    // Guard against late webNavigation.onCommitted fallback overwriting live state
    // when document_start Server-Timing hook is already active for the same profile.
    if (existing.isolated && isolated && existing.profileId === profileId) {
      return;
    }
    existing.token = token;
    existing.profileId = profileId;
    existing.isolated = isolated;
    existing.cookies = initialCookies;
    if (initialLs !== undefined) {
      existing.lsMap = loadMap(initialLs);
      writeHiddenLsCache(existing.origSessionStorageRef, profileId, existing.lsMap);
    }
    return;
  }

  // On cold document_start via Server-Timing, immediately hydrate localStorage from this tab's hidden cache
  // so reloads of already-logged-in isolated tabs have 0ms localStorage availability!
  const effectiveInitialLs =
    initialLs !== undefined
      ? initialLs
      : readHiddenLsCache(origSessionStorageRef, profileId) ?? {};

  const state: MainHookState = {
    token,
    profileId,
    isolated,
    cookies: initialCookies,
    lsMap: loadMap(effectiveInitialLs),
    ssMap: new Map<string, string>(),
    origCookieDesc,
    origCookieStore: (window as unknown as Record<string, unknown>).cookieStore,
    origLocalStorageDesc,
    origLocalStorageRef,
    origSessionStorageDesc,
    origSessionStorageRef,
    origSwRegister: null,
    installed: true,
    boundTokens: new Set<string>(),
  };

  if (initialLs !== undefined) {
    writeHiddenLsCache(origSessionStorageRef, profileId, state.lsMap);
  }

  Object.defineProperty(win, STATE_KEY, {
    value: state,
    writable: false,
    enumerable: false,
    configurable: false,
  });

  function dispatchToBridge(detail: Record<string, unknown>): void {
    window.dispatchEvent(new CustomEvent(`${state.token}:to_bg`, { detail }));
  }

  // ==================== Cookie Helpers ====================

  function getActiveCookiesForCurrentPage(): VirtualCookie[] {
    return matchCookiesForUrl(state.cookies, window.location.href, {
      includeHttpOnly: false,
      isThirdParty: false,
    });
  }

  function applyLocalDocumentCookieSet(cookieString: string): void {
    const parsed = parseSetCookieHeader(cookieString, window.location.href, {
      fromDocumentJs: true,
    });
    if (!parsed) return;

    const targetKey = getCookieIdentityKey(parsed);
    const idx = state.cookies.findIndex(
      (c) => getCookieIdentityKey(c) === targetKey
    );

    if (isCookieExpired(parsed)) {
      if (idx !== -1) {
        state.cookies.splice(idx, 1);
      }
    } else if (idx !== -1) {
      parsed.creationTime = state.cookies[idx].creationTime;
      state.cookies[idx] = parsed;
    } else {
      state.cookies.push(parsed);
    }
  }

  // ==================== Virtual Storage Proxy Factory (localStorage & sessionStorage) ====================

  const RESERVED_STORAGE_PROPS = new Set<PropertyKey>([
    'length',
    'key',
    'getItem',
    'setItem',
    'removeItem',
    'clear',
  ]);

  function createVirtualStorageProxy(options: {
    getMap: () => Map<string, string>;
    onSet?: (key: string, value: string) => void;
    onRemove?: (key: string) => void;
    onClear?: () => void;
  }): {
    proxy: Storage;
    getItem: (key: string) => string | null;
    setItem: (key: string, value: string) => void;
    removeItem: (key: string) => void;
    clear: () => void;
    key: (index: number) => string | null;
  } {
    const getItem = (key: string): string | null => {
      const k = String(key);
      const m = options.getMap();
      return m.has(k) ? m.get(k)! : null;
    };

    const key = (index: number): string | null => {
      const idx = Number(index);
      if (!Number.isFinite(idx) || idx < 0) return null;
      const keys = Array.from(options.getMap().keys());
      return idx < keys.length ? keys[Math.trunc(idx)] : null;
    };

    const setItem = (kRaw: string, vRaw: string): void => {
      const k = String(kRaw);
      const v = String(vRaw);
      options.getMap().set(k, v);
      options.onSet?.(k, v);
    };

    const removeItem = (kRaw: string): void => {
      const k = String(kRaw);
      const m = options.getMap();
      if (!m.has(k)) return;
      m.delete(k);
      options.onRemove?.(k);
    };

    const clear = (): void => {
      const m = options.getMap();
      if (m.size === 0) return;
      m.clear();
      options.onClear?.();
    };

    const backing = Object.create(
      typeof Storage !== 'undefined' ? Storage.prototype : Object.prototype
    ) as Record<string, unknown>;

    const proxy = new Proxy(backing, {
      get(_target, prop) {
        if (prop === 'length') return options.getMap().size;
        if (prop === 'getItem') return getItem;
        if (prop === 'setItem') return setItem;
        if (prop === 'removeItem') return removeItem;
        if (prop === 'clear') return clear;
        if (prop === 'key') return key;
        if (prop === Symbol.toStringTag) return 'Storage';
        if (typeof prop === 'symbol') {
          return Reflect.get(backing, prop);
        }
        const m = options.getMap();
        if (m.has(prop)) {
          return m.get(prop);
        }
        if (prop in Object.prototype) {
          return Reflect.get(Object.prototype, prop);
        }
        return undefined;
      },
      set(_target, prop, value) {
        if (typeof prop === 'symbol') return false;
        if (RESERVED_STORAGE_PROPS.has(prop)) return false;
        setItem(prop, String(value));
        return true;
      },
      deleteProperty(_target, prop) {
        if (typeof prop === 'symbol') return true;
        removeItem(prop);
        return true;
      },
      has(_target, prop) {
        if (typeof prop === 'string' && options.getMap().has(prop)) return true;
        return prop in backing;
      },
      ownKeys() {
        return Array.from(options.getMap().keys());
      },
      getOwnPropertyDescriptor(_target, prop) {
        const m = options.getMap();
        if (typeof prop === 'string' && m.has(prop)) {
          return {
            value: m.get(prop),
            writable: true,
            enumerable: true,
            configurable: true,
          };
        }
        return undefined;
      },
    }) as unknown as Storage;

    return { proxy, getItem, setItem, removeItem, clear, key };
  }

  const virtualLs = createVirtualStorageProxy({
    getMap: () => state.lsMap,
    onSet: (k, v) => {
      writeHiddenLsCache(state.origSessionStorageRef, state.profileId, state.lsMap);
      dispatchToBridge({
        type: 'CONTENT_LS_SET',
        url: window.location.href,
        origin: window.location.origin,
        key: k,
        value: v,
      });
    },
    onRemove: (k) => {
      writeHiddenLsCache(state.origSessionStorageRef, state.profileId, state.lsMap);
      dispatchToBridge({
        type: 'CONTENT_LS_REMOVE',
        url: window.location.href,
        origin: window.location.origin,
        key: k,
      });
    },
    onClear: () => {
      writeHiddenLsCache(state.origSessionStorageRef, state.profileId, state.lsMap);
      dispatchToBridge({
        type: 'CONTENT_LS_CLEAR',
        url: window.location.href,
        origin: window.location.origin,
      });
    },
  });

  const virtualSs = createVirtualStorageProxy({
    getMap: () => state.ssMap,
  });

  // Wrap Storage.prototype methods for both localStorage and sessionStorage
  if (typeof Storage !== 'undefined' && Storage.prototype) {
    const origGetItem = Storage.prototype.getItem;
    const origSetItem = Storage.prototype.setItem;
    const origRemoveItem = Storage.prototype.removeItem;
    const origClear = Storage.prototype.clear;
    const origKey = Storage.prototype.key;
    const origLengthDesc = Object.getOwnPropertyDescriptor(
      Storage.prototype,
      'length'
    );

    const resolveTarget = (ctx: unknown) => {
      if (!state.isolated) return null;
      if (
        ctx === virtualLs.proxy ||
        (state.origLocalStorageRef !== null && ctx === state.origLocalStorageRef)
      ) {
        return virtualLs;
      }
      if (
        ctx === virtualSs.proxy ||
        (state.origSessionStorageRef !== null &&
          ctx === state.origSessionStorageRef)
      ) {
        return virtualSs;
      }
      return null;
    };

    try {
      Storage.prototype.getItem = function (key: string): string | null {
        const target = resolveTarget(this);
        if (target) return target.getItem(key);
        return origGetItem.call(this, key);
      };
      Storage.prototype.setItem = function (key: string, value: string): void {
        const target = resolveTarget(this);
        if (target) {
          target.setItem(key, value);
          return;
        }
        origSetItem.call(this, key, value);
      };
      Storage.prototype.removeItem = function (key: string): void {
        const target = resolveTarget(this);
        if (target) {
          target.removeItem(key);
          return;
        }
        origRemoveItem.call(this, key);
      };
      Storage.prototype.clear = function (): void {
        const target = resolveTarget(this);
        if (target) {
          target.clear();
          return;
        }
        origClear.call(this);
      };
      Storage.prototype.key = function (index: number): string | null {
        const target = resolveTarget(this);
        if (target) return target.key(index);
        return origKey.call(this, index);
      };
      if (origLengthDesc && origLengthDesc.configurable && origLengthDesc.get) {
        Object.defineProperty(Storage.prototype, 'length', {
          configurable: true,
          enumerable: origLengthDesc.enumerable ?? true,
          get() {
            const target = resolveTarget(this);
            if (target === virtualLs) return state.lsMap.size;
            if (target === virtualSs) return state.ssMap.size;
            return origLengthDesc.get!.call(this);
          },
        });
      }
    } catch {
      // Ignore if Storage.prototype is frozen
    }
  }

  // Override window.localStorage and window.sessionStorage getters
  try {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      enumerable: true,
      get() {
        if (!state.isolated) {
          if (state.origLocalStorageDesc?.get) {
            return state.origLocalStorageDesc.get.call(window);
          }
          return state.origLocalStorageRef;
        }
        return virtualLs.proxy;
      },
    });
  } catch {
    // ignore
  }

  try {
    Object.defineProperty(window, 'sessionStorage', {
      configurable: true,
      enumerable: true,
      get() {
        if (!state.isolated) {
          if (state.origSessionStorageDesc?.get) {
            return state.origSessionStorageDesc.get.call(window);
          }
          return state.origSessionStorageRef;
        }
        return virtualSs.proxy;
      },
    });
  } catch {
    // ignore
  }

  // Prevent isolated tabs from registering new site Service Workers (which bypass DNR tabIds)
  try {
    if (navigator.serviceWorker && typeof navigator.serviceWorker.register === 'function') {
      const origReg = navigator.serviceWorker.register.bind(
        navigator.serviceWorker
      );
      state.origSwRegister = origReg as (...args: unknown[]) => Promise<unknown>;
      Object.defineProperty(navigator.serviceWorker, 'register', {
        configurable: true,
        value: (...args: unknown[]) => {
          if (!state.isolated) {
            return origReg(...(args as [string | URL, RegistrationOptions?]));
          }
          return Promise.reject(
            new DOMException(
              'ServiceWorker registration disabled in isolated Tab Group',
              'SecurityError'
            )
          );
        },
      });
    }
  } catch {
    // ignore
  }

  // ==================== BroadcastChannel Isolation ====================
  // Prevents logout / auth-sync BroadcastChannel messages in an isolated tab
  // from reaching non-isolated tabs (or other isolated profiles) on the same origin.
  try {
    const NativeBroadcastChannel = window.BroadcastChannel;
    if (typeof NativeBroadcastChannel === 'function') {
      const IsolatedBroadcastChannel = function (
        this: BroadcastChannel,
        name: string
      ) {
        const rawName = String(name);
        if (!state.isolated || !state.profileId) {
          return new NativeBroadcastChannel(rawName);
        }
        const namespaced = `__tgci_bc__:${state.profileId}:${rawName}`;
        const ch = new NativeBroadcastChannel(namespaced);
        try {
          Object.defineProperty(ch, 'name', {
            configurable: true,
            get: () => rawName,
          });
        } catch {
          // ignore if non-configurable
        }
        return ch;
      } as unknown as typeof BroadcastChannel;
      IsolatedBroadcastChannel.prototype = NativeBroadcastChannel.prototype;
      Object.defineProperty(window, 'BroadcastChannel', {
        configurable: true,
        writable: true,
        value: IsolatedBroadcastChannel,
      });
    }
  } catch {
    // ignore
  }

  // ==================== navigator.sendBeacon Proxy ====================
  // Unload-time sendBeacon requests in Chromium can detach to tabId=-1, bypassing
  // DNR tabIds rules and carrying Account A's native cookies to logout endpoints.
  // Routing through keepalive fetch keeps the request bound to this tabId.
  try {
    if (typeof navigator.sendBeacon === 'function') {
      const origSendBeacon = navigator.sendBeacon.bind(navigator);
      Object.defineProperty(navigator, 'sendBeacon', {
        configurable: true,
        writable: true,
        value: (url: string | URL, data?: BodyInit | null): boolean => {
          if (!state.isolated) {
            return origSendBeacon(url, data);
          }
          try {
            const urlStr = typeof url === 'string' ? url : url.toString();
            void window
              .fetch(urlStr, {
                method: 'POST',
                body: data ?? undefined,
                credentials: 'include',
                keepalive: true,
              })
              .catch(() => {
                // ignore network abort on unload
              });
            return true;
          } catch {
            return false;
          }
        },
      });
    }
  } catch {
    // ignore
  }

  // ==================== Bridge Event Listener ====================

  function bindBridgeChannel(channelToken: string): void {
    if (state.boundTokens.has(channelToken)) return;
    state.boundTokens.add(channelToken);

    window.addEventListener(`${channelToken}:from_bg`, ((ev: CustomEvent) => {
      const msg = ev.detail as
        | {
            type: 'ISOLATION_STATE';
            isolated: boolean;
            cookies: VirtualCookie[];
            localStorage?: Record<string, string>;
          }
        | { type: 'COOKIES_UPDATED'; cookies: VirtualCookie[] }
        | {
            type: 'LOCAL_STORAGE_UPDATED';
            origin: string;
            entries: Record<string, string>;
            changedKey?: string | null;
            oldValue?: string | null;
            newValue?: string | null;
          }
        | undefined;
      if (!msg) return;

      if (msg.type === 'ISOLATION_STATE') {
        state.isolated = msg.isolated;
        state.cookies = msg.cookies || [];
        if (msg.localStorage) {
          state.lsMap = loadMap(msg.localStorage);
          if (msg.isolated) {
            writeHiddenLsCache(
              state.origSessionStorageRef,
              state.profileId,
              state.lsMap
            );
          }
        }
        if (!msg.isolated) {
          clearHiddenLsCache(state.origSessionStorageRef, state.profileId);
          if (state.origCookieDesc) {
            try {
              Object.defineProperty(
                Document.prototype,
                'cookie',
                state.origCookieDesc
              );
            } catch {
              // fallback handled in getter/setter
            }
          }
          if (state.origLocalStorageDesc) {
            try {
              Object.defineProperty(
                window,
                'localStorage',
                state.origLocalStorageDesc
              );
            } catch {
              // fallback handled in getter
            }
          }
          if (state.origSessionStorageDesc) {
            try {
              Object.defineProperty(
                window,
                'sessionStorage',
                state.origSessionStorageDesc
              );
            } catch {
              // fallback handled in getter
            }
          }
        }
      } else if (msg.type === 'COOKIES_UPDATED') {
        state.cookies = msg.cookies || [];
      } else if (msg.type === 'LOCAL_STORAGE_UPDATED') {
        if (msg.origin === window.location.origin) {
          state.lsMap = loadMap(msg.entries);
          writeHiddenLsCache(
            state.origSessionStorageRef,
            state.profileId,
            state.lsMap
          );
          try {
            window.dispatchEvent(
              new StorageEvent('storage', {
                key: msg.changedKey ?? null,
                oldValue: msg.oldValue ?? null,
                newValue: msg.newValue ?? null,
                url: window.location.href,
              })
            );
          } catch {
            // ignore
          }
        }
      }
    }) as EventListener);
  }

  bindBridgeChannel(state.token);

  // ==================== Document.prototype.cookie Override ====================

  if (origCookieDesc && origCookieDesc.configurable) {
    Object.defineProperty(Document.prototype, 'cookie', {
      configurable: true,
      enumerable: origCookieDesc.enumerable ?? true,
      get() {
        if (!state.isolated) {
          return origCookieDesc.get ? origCookieDesc.get.call(this) : '';
        }
        return formatCookieHeader(getActiveCookiesForCurrentPage());
      },
      set(val: string) {
        if (!state.isolated) {
          if (origCookieDesc.set) {
            origCookieDesc.set.call(this, val);
          }
          return;
        }
        const strVal = String(val);
        applyLocalDocumentCookieSet(strVal);
        dispatchToBridge({
          type: 'CONTENT_SET_COOKIE',
          url: window.location.href,
          cookieString: strVal,
        });
      },
    });
  }

  // ==================== window.cookieStore Proxy ====================

  const nativeStore = state.origCookieStore as
    | {
        get: (init?: unknown) => Promise<unknown>;
        getAll: (init?: unknown) => Promise<unknown[]>;
        set: (nameOrOpts: unknown, value?: string) => Promise<void>;
        delete: (nameOrOpts: unknown) => Promise<void>;
      }
    | undefined;

  if (nativeStore) {
    const toCookieListItem = (c: VirtualCookie) => ({
      name: c.name,
      value: c.value,
      domain: c.hostOnly ? null : c.domain.replace(/^\./, ''),
      path: c.path,
      expires: c.expirationDate ? c.expirationDate * 1000 : null,
      secure: c.secure,
      sameSite:
        c.sameSite === 'no_restriction'
          ? 'none'
          : c.sameSite === 'unspecified'
            ? 'lax'
            : c.sameSite,
    });

    const proxyStore = new Proxy(nativeStore, {
      get(target, prop, receiver) {
        if (!state.isolated) {
          const v = Reflect.get(target, prop, receiver);
          return typeof v === 'function' ? v.bind(target) : v;
        }

        if (prop === 'getAll') {
          return async (init?: string | { name?: string; url?: string }) => {
            const url =
              typeof init === 'object' && init?.url
                ? init.url
                : window.location.href;
            const nameFilter =
              typeof init === 'string'
                ? init
                : typeof init === 'object'
                  ? init?.name
                  : undefined;
            const list = matchCookiesForUrl(state.cookies, url, {
              includeHttpOnly: false,
            }).filter((c) => (nameFilter ? c.name === nameFilter : true));
            return list.map(toCookieListItem);
          };
        }

        if (prop === 'get') {
          return async (init?: string | { name?: string; url?: string }) => {
            const url =
              typeof init === 'object' && init?.url
                ? init.url
                : window.location.href;
            const nameFilter =
              typeof init === 'string'
                ? init
                : typeof init === 'object'
                  ? init?.name
                  : undefined;
            const list = matchCookiesForUrl(state.cookies, url, {
              includeHttpOnly: false,
            }).filter((c) => (nameFilter ? c.name === nameFilter : true));
            return list.length > 0 ? toCookieListItem(list[0]) : null;
          };
        }

        if (prop === 'set') {
          return async (
            nameOrOpts:
              | string
              | {
                  name: string;
                  value: string;
                  domain?: string;
                  path?: string;
                  expires?: number;
                  sameSite?: string;
                },
            value?: string
          ) => {
            let cookieStr = '';
            if (typeof nameOrOpts === 'string') {
              cookieStr = `${nameOrOpts}=${value ?? ''}; Path=/`;
            } else if (nameOrOpts && typeof nameOrOpts === 'object') {
              const segs = [`${nameOrOpts.name}=${nameOrOpts.value ?? ''}`];
              if (nameOrOpts.domain) segs.push(`Domain=${nameOrOpts.domain}`);
              segs.push(`Path=${nameOrOpts.path || '/'}`);
              if (nameOrOpts.expires) {
                segs.push(
                  `Expires=${new Date(nameOrOpts.expires).toUTCString()}`
                );
              }
              if (nameOrOpts.sameSite) {
                segs.push(`SameSite=${nameOrOpts.sameSite}`);
              }
              if (window.location.protocol === 'https:') {
                segs.push('Secure');
              }
              cookieStr = segs.join('; ');
            }
            if (cookieStr) {
              applyLocalDocumentCookieSet(cookieStr);
              dispatchToBridge({
                type: 'CONTENT_SET_COOKIE',
                url: window.location.href,
                cookieString: cookieStr,
              });
            }
          };
        }

        if (prop === 'delete') {
          return async (
            nameOrOpts: string | { name: string; domain?: string; path?: string }
          ) => {
            const name =
              typeof nameOrOpts === 'string' ? nameOrOpts : nameOrOpts.name;
            const path =
              typeof nameOrOpts === 'object' && nameOrOpts.path
                ? nameOrOpts.path
                : '/';
            const domain =
              typeof nameOrOpts === 'object' ? nameOrOpts.domain : undefined;

            const expireStr = `${name}=; Path=${path}; Max-Age=0${
              domain ? `; Domain=${domain}` : ''
            }`;
            applyLocalDocumentCookieSet(expireStr);
            dispatchToBridge({
              type: 'CONTENT_DELETE_COOKIE',
              url: window.location.href,
              name,
              domain,
              path,
            });
          };
        }

        const v = Reflect.get(target, prop, receiver);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });

    try {
      Object.defineProperty(window, 'cookieStore', {
        configurable: true,
        get: () => (state.isolated ? proxyStore : nativeStore),
      });
    } catch {
      // Ignore if non-configurable
    }
  }
})();
