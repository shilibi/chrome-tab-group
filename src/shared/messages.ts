import type {
  AppSnapshot,
  CookieTransferRequest,
  CookieTransferResult,
  DomainCookieSummary,
  ExtensionSettings,
  LocalStorageEntry,
  TabBadgeMeta,
  TabGroupColor,
  TransferEndpoint,
  VirtualCookie,
} from './types';

export type UiToBackgroundMessage =
  | { type: 'GET_SNAPSHOT'; windowId?: number }
  | {
      type: 'ENABLE_ISOLATION';
      groupId: number;
      startEmpty?: boolean;
      reloadTabs?: boolean;
      restoreProfileId?: string;
    }
  | {
      type: 'DISABLE_ISOLATION';
      groupId: number;
      deleteJar?: boolean;
      reloadTabs?: boolean;
    }
  | {
      type: 'CLEAR_GROUP_COOKIES';
      groupId: number;
      domains?: string[];
      reloadTabs?: boolean;
    }
  | {
      type: 'ENABLE_TAB_ISOLATION';
      tabId: number;
      color?: TabGroupColor;
      reloadTab?: boolean;
      restoreProfileId?: string;
    }
  | {
      type: 'DISABLE_TAB_ISOLATION';
      tabId: number;
      deleteJar?: boolean;
      reloadTab?: boolean;
    }
  | {
      type: 'CLEAR_TAB_COOKIES';
      tabId: number;
      domains?: string[];
      reloadTab?: boolean;
    }
  | {
      type: 'CREATE_ISOLATED_TAB';
      url?: string;
      color?: TabGroupColor;
      windowId?: number;
    }
  | {
      type: 'TRANSFER_COOKIES';
      payload: CookieTransferRequest;
    }
  | {
      type: 'GET_ENDPOINT_DOMAINS';
      endpoint: TransferEndpoint;
    }
  | {
      type: 'GET_GROUP_COOKIES';
      groupId?: number;
      profileId?: string;
      domain?: string;
    }
  | {
      type: 'GET_GROUP_LOCAL_STORAGE';
      groupId?: number;
      profileId?: string;
      origin?: string;
    }
  | {
      type: 'DELETE_GROUP_COOKIE';
      groupId?: number;
      profileId?: string;
      domain: string;
      path: string;
      name: string;
    }
  | {
      type: 'DELETE_GROUP_LOCAL_STORAGE_KEY';
      groupId?: number;
      profileId?: string;
      origin: string;
      key: string;
    }
  | {
      type: 'IMPORT_GROUP_COOKIES';
      groupId?: number;
      profileId?: string;
      cookies: VirtualCookie[];
      replaceExisting: boolean;
    }
  | {
      type: 'CREATE_ISOLATED_GROUP';
      title: string;
      color: TabGroupColor;
      url?: string;
      windowId?: number;
    }
  | {
      type: 'DELETE_ARCHIVED_PROFILE';
      profileId: string;
    }
  | {
      type: 'UPDATE_SETTINGS';
      patch: Partial<ExtensionSettings>;
    }
  | {
      type: 'RESET_ALL_DATA';
    }
  | {
      type: 'OPEN_SIDEPANEL';
      windowId?: number;
    };

export type ContentToBackgroundMessage =
  | {
      type: 'CONTENT_INIT';
      url: string;
      origin?: string;
    }
  | {
      type: 'CONTENT_SET_COOKIE';
      url: string;
      cookieString: string;
    }
  | {
      type: 'CONTENT_DELETE_COOKIE';
      url: string;
      name: string;
      domain?: string;
      path?: string;
    }
  | {
      type: 'CONTENT_LS_SET';
      url: string;
      origin: string;
      key: string;
      value: string;
    }
  | {
      type: 'CONTENT_LS_REMOVE';
      url: string;
      origin: string;
      key: string;
    }
  | {
      type: 'CONTENT_LS_CLEAR';
      url: string;
      origin: string;
    };

export type BackgroundToContentPortMessage =
  | {
      type: 'ISOLATION_STATE';
      isolated: boolean;
      groupId: number | null;
      profileId?: string | null;
      tabBadge?: TabBadgeMeta | null;
      cookies: VirtualCookie[];
      localStorage: Record<string, string>;
    }
  | {
      type: 'COOKIES_UPDATED';
      cookies: VirtualCookie[];
    }
  | {
      type: 'LOCAL_STORAGE_UPDATED';
      origin: string;
      entries: Record<string, string>;
      changedKey?: string | null;
      oldValue?: string | null;
      newValue?: string | null;
    }
  | {
      type: 'TAB_BADGE_UPDATED';
      tabBadge: TabBadgeMeta | null;
    };

export type RpcResponse<T = unknown> =
  | { ok: true; data: T }
  | { ok: false; error: string };

export type MessageResponseMap = {
  GET_SNAPSHOT: AppSnapshot;
  ENABLE_ISOLATION: { profileId: string; groupId: number };
  DISABLE_ISOLATION: { groupId: number };
  CLEAR_GROUP_COOKIES: { removedCount: number };
  ENABLE_TAB_ISOLATION: {
    profileId: string;
    tabId: number;
    badgeIndex: number;
    color: TabGroupColor;
  };
  DISABLE_TAB_ISOLATION: { tabId: number };
  CLEAR_TAB_COOKIES: { removedCount: number };
  CREATE_ISOLATED_TAB: {
    tabId: number;
    profileId: string;
    badgeIndex: number;
    color: TabGroupColor;
  };
  TRANSFER_COOKIES: CookieTransferResult;
  GET_ENDPOINT_DOMAINS: DomainCookieSummary[];
  GET_GROUP_COOKIES: VirtualCookie[];
  GET_GROUP_LOCAL_STORAGE: LocalStorageEntry[];
  DELETE_GROUP_COOKIE: { deleted: boolean };
  DELETE_GROUP_LOCAL_STORAGE_KEY: { deleted: boolean };
  IMPORT_GROUP_COOKIES: { importedCount: number };
  CREATE_ISOLATED_GROUP: { groupId: number; tabId: number; profileId: string };
  DELETE_ARCHIVED_PROFILE: { deleted: boolean };
  UPDATE_SETTINGS: ExtensionSettings;
  RESET_ALL_DATA: { cleared: boolean };
  OPEN_SIDEPANEL: { opened: boolean };
};

export async function sendUiMessage<T extends UiToBackgroundMessage>(
  msg: T
): Promise<MessageResponseMap[T['type']]> {
  const response = (await chrome.runtime.sendMessage(msg)) as RpcResponse<
    MessageResponseMap[T['type']]
  >;
  if (!response) {
    throw new Error('No response from background service worker');
  }
  if (!response.ok) {
    throw new Error(response.error || 'Unknown extension error');
  }
  return response.data;
}
