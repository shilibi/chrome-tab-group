import {
  DEFAULT_SETTINGS,
  DNR_LIMITS,
  STORAGE_KEYS,
} from '../shared/constants';
import type {
  ExtensionSettings,
  IsolationProfile,
  SessionRuntimeState,
  VirtualCookie,
  VirtualCookieJar,
  VirtualLocalStorageJar,
} from '../shared/types';

export function createEmptySessionState(): SessionRuntimeState {
  return {
    activeGroupToProfile: {},
    activeTabToProfile: {},
    isolatedTabToProfile: {},
    isolatedTabToGroup: {},
    profileDnrRules: {},
    nextBaseRuleId: DNR_LIMITS.BASE_STRIP_RULE_MIN,
    nextInjectRuleId: DNR_LIMITS.INJECT_RULE_MIN,
    nextTabBadgeIndex: 1,
  };
}

function getSessionArea(): chrome.storage.StorageArea {
  return chrome.storage.session ?? chrome.storage.local;
}

export async function loadProfiles(): Promise<Record<string, IsolationProfile>> {
  const res = await chrome.storage.local.get(STORAGE_KEYS.PROFILES);
  const raw = res[STORAGE_KEYS.PROFILES];
  if (raw && typeof raw === 'object') {
    return raw as Record<string, IsolationProfile>;
  }
  return {};
}

export async function saveProfiles(
  profiles: Record<string, IsolationProfile>
): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS.PROFILES]: profiles });
}

export async function loadSettings(): Promise<ExtensionSettings> {
  const res = await chrome.storage.local.get(STORAGE_KEYS.SETTINGS);
  const raw = res[STORAGE_KEYS.SETTINGS];
  if (raw && typeof raw === 'object') {
    return { ...DEFAULT_SETTINGS, ...(raw as Partial<ExtensionSettings>) };
  }
  return { ...DEFAULT_SETTINGS };
}

export async function saveSettings(settings: ExtensionSettings): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS.SETTINGS]: settings });
}

export async function loadJarFromStorage(
  profileId: string
): Promise<VirtualCookieJar | null> {
  const key = `${STORAGE_KEYS.JAR_PREFIX}${profileId}`;
  const res = await chrome.storage.local.get(key);
  const raw = res[key];
  if (raw && typeof raw === 'object') {
    return raw as VirtualCookieJar;
  }
  return null;
}

export async function saveJarToStorage(jar: VirtualCookieJar): Promise<void> {
  const key = `${STORAGE_KEYS.JAR_PREFIX}${jar.profileId}`;
  await chrome.storage.local.set({ [key]: jar });
}

export async function removeJarFromStorage(profileId: string): Promise<void> {
  const key = `${STORAGE_KEYS.JAR_PREFIX}${profileId}`;
  await chrome.storage.local.remove(key);
}

export async function loadLocalStorageJarFromStorage(
  profileId: string
): Promise<VirtualLocalStorageJar | null> {
  const key = `${STORAGE_KEYS.LS_PREFIX}${profileId}`;
  const res = await chrome.storage.local.get(key);
  const raw = res[key];
  if (raw && typeof raw === 'object') {
    return raw as VirtualLocalStorageJar;
  }
  return null;
}

export async function saveLocalStorageJarToStorage(
  jar: VirtualLocalStorageJar
): Promise<void> {
  const key = `${STORAGE_KEYS.LS_PREFIX}${jar.profileId}`;
  await chrome.storage.local.set({ [key]: jar });
}

export async function removeLocalStorageJarFromStorage(
  profileId: string
): Promise<void> {
  const key = `${STORAGE_KEYS.LS_PREFIX}${profileId}`;
  await chrome.storage.local.remove(key);
}

export async function loadSessionState(): Promise<SessionRuntimeState> {
  const area = getSessionArea();
  const res = await area.get(STORAGE_KEYS.SESSION_STATE);
  const raw = res[STORAGE_KEYS.SESSION_STATE];
  if (raw && typeof raw === 'object') {
    return {
      ...createEmptySessionState(),
      ...(raw as Partial<SessionRuntimeState>),
    };
  }
  return createEmptySessionState();
}

export async function saveSessionState(state: SessionRuntimeState): Promise<void> {
  const area = getSessionArea();
  await area.set({ [STORAGE_KEYS.SESSION_STATE]: state });
}

export async function loadShadowMirror(): Promise<Record<string, VirtualCookie[]>> {
  const area = getSessionArea();
  const res = await area.get(STORAGE_KEYS.SHADOW_MIRROR);
  const raw = res[STORAGE_KEYS.SHADOW_MIRROR];
  if (raw && typeof raw === 'object') {
    return raw as Record<string, VirtualCookie[]>;
  }
  return {};
}

export async function saveShadowMirror(
  mirror: Record<string, VirtualCookie[]>
): Promise<void> {
  const area = getSessionArea();
  await area.set({ [STORAGE_KEYS.SHADOW_MIRROR]: mirror });
}
