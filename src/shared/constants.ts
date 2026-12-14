import type { ExtensionSettings, TabGroupColor } from './types';

export const STORAGE_KEYS = {
  PROFILES: 'tgci:profiles',
  SETTINGS: 'tgci:settings',
  JAR_PREFIX: 'tgci:jar:',
  LS_PREFIX: 'tgci:ls:',
  SESSION_STATE: 'tgci:session_state',
  SHADOW_MIRROR: 'tgci:shadow_mirror',
} as const;

export const ALARM_NAMES = {
  COOKIE_GC: 'tgci:cookie_gc',
  ARCHIVE_GC: 'tgci:archive_gc',
} as const;

export const PORT_NAMES = {
  CONTENT_BRIDGE: 'tgci:content_bridge',
} as const;

export const DYNAMIC_SCRIPT_IDS = {
  MAIN_HOOK: 'tgci-dynamic-main-hook',
  ISOLATED_BRIDGE: 'tgci-dynamic-isolated-bridge',
} as const;

export const DNR_LIMITS = {
  BASE_STRIP_RULE_MIN: 1,
  BASE_STRIP_RULE_MAX: 999,
  INJECT_RULE_MIN: 1000,
  INJECT_RULE_MAX: 4999,
  MAX_SESSION_RULES: 5000,
  SOFT_RULE_BUDGET: 4200,
  BASE_STRIP_PRIORITY: 10,
  INJECT_BASE_PRIORITY: 20,
} as const;

export const ALL_DNR_RESOURCE_TYPES: chrome.declarativeNetRequest.ResourceType[] = [
  'main_frame',
  'sub_frame',
  'stylesheet',
  'script',
  'image',
  'font',
  'object',
  'xmlhttprequest',
  'ping',
  'csp_report',
  'media',
  'websocket',
  'webtransport',
  'webbundle',
  'other',
] as unknown as chrome.declarativeNetRequest.ResourceType[];

export const DEFAULT_SETTINGS: ExtensionSettings = {
  language: 'auto',
  autoReloadOnEnableIsolation: true,
  autoReloadOnDisableIsolation: true,
  autoReloadOnTabMovedIn: false,
  archiveOnGroupClose: true,
  clearSessionCookiesOnStartup: true,
  defaultOverwriteScope: 'all',
  showTabTitlePrefix: true,
  showTabFaviconBadge: true,
  inheritTabIsolationOnChildTab: true,
};

export const TAB_BADGE_COLOR_PALETTE: TabGroupColor[] = [
  'blue',
  'green',
  'orange',
  'purple',
  'red',
  'cyan',
  'pink',
  'yellow',
];

export const TAB_GROUP_COLOR_HEX: Record<TabGroupColor, string> = {
  grey: '#5f6368',
  blue: '#1a73e8',
  red: '#d93025',
  yellow: '#f9ab00',
  green: '#188038',
  pink: '#d01884',
  purple: '#9334e6',
  cyan: '#007b83',
  orange: '#e8710a',
};

export const MAX_ARCHIVED_PROFILES = 15;
export const ARCHIVE_RETENTION_MS = 24 * 60 * 60 * 1000;
