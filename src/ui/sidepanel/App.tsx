import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { TAB_GROUP_COLOR_HEX } from '../../shared/constants';
import { createTranslator } from '../../shared/i18n';
import { sendUiMessage } from '../../shared/messages';
import type {
  AppSnapshot,
  ExtensionSettings,
  LanguageSetting,
  LocalStorageEntry,
  TabGroupColor,
  VirtualCookie,
} from '../../shared/types';
import { TransferPanel } from '../components/TransferPanel';

type SideTab = 'tabs' | 'groups' | 'transfer' | 'inspector' | 'settings';

const COLORS: TabGroupColor[] = [
  'blue',
  'green',
  'red',
  'yellow',
  'purple',
  'cyan',
  'orange',
  'pink',
  'grey',
];

interface InspectorOption {
  profileId: string;
  label: string;
  groupId?: number;
}

export const SidePanelApp: React.FC = () => {
  const [snapshot, setSnapshot] = useState<AppSnapshot | null>(null);
  const [activeTab, setActiveTab] = useState<SideTab>('tabs');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<boolean>(false);

  // Create single tab state
  const [newTabUrl, setNewTabUrl] = useState('');
  const [newTabColor, setNewTabColor] = useState<TabGroupColor>('blue');

  // Create group state
  const [newTitle, setNewTitle] = useState('');
  const [newColor, setNewColor] = useState<TabGroupColor>('blue');
  const [newUrl, setNewUrl] = useState('');

  // Transfer pre-selection
  const [transferSource, setTransferSource] = useState<string | undefined>();

  // Inspector state (keyed by profileId so both Single Tabs & Tab Groups work!)
  const [inspectProfileId, setInspectProfileId] = useState<string>('');
  const [inspectMode, setInspectMode] = useState<'cookies' | 'localStorage'>(
    'cookies'
  );
  const [inspectQuery, setInspectQuery] = useState('');
  const [inspectCookies, setInspectCookies] = useState<VirtualCookie[]>([]);
  const [inspectLsEntries, setInspectLsEntries] = useState<LocalStorageEntry[]>(
    []
  );
  const [importJsonText, setImportJsonText] = useState('');
  const [showImportBox, setShowImportBox] = useState(false);

  const t = useMemo(
    () => createTranslator(snapshot?.settings.language),
    [snapshot?.settings.language]
  );

  const refresh = useCallback(async () => {
    try {
      const data = await sendUiMessage({ type: 'GET_SNAPSHOT' });
      setSnapshot(data);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => {
      void refresh();
    }, 3000);
    return () => clearInterval(timer);
  }, [refresh]);

  const inspectorOptions = useMemo<InspectorOption[]>(() => {
    if (!snapshot) return [];
    const seen = new Set<string>();
    const opts: InspectorOption[] = [];

    for (const item of snapshot.isolatedTabs) {
      if (!item.profileId || seen.has(item.profileId)) continue;
      seen.add(item.profileId);
      const shortTitle =
        item.title.length > 22 ? `${item.title.slice(0, 22)}…` : item.title;
      opts.push({
        profileId: item.profileId,
        label: t('side.inspectorTabOption', {
          index: item.badgeIndex ?? 1,
          title: shortTitle,
          cookies: item.cookieCount,
          ls: item.localStorageCount,
        }),
      });
    }

    for (const g of snapshot.groups) {
      if (g.mode !== 'isolated' || !g.profileId || seen.has(g.profileId)) {
        continue;
      }
      seen.add(g.profileId);
      opts.push({
        profileId: g.profileId,
        groupId: g.groupId,
        label: t('side.inspectorGroupOption', {
          title: g.title || t('common.groupShort', { id: g.groupId }),
          cookies: g.cookieCount,
          ls: g.localStorageCount,
        }),
      });
    }

    return opts;
  }, [snapshot, t]);

  useEffect(() => {
    if (
      activeTab === 'inspector' &&
      !inspectProfileId &&
      inspectorOptions.length > 0
    ) {
      setInspectProfileId(inspectorOptions[0].profileId);
    }
  }, [activeTab, inspectProfileId, inspectorOptions]);

  const loadInspectorData = useCallback(async () => {
    if (!inspectProfileId) {
      setInspectCookies([]);
      setInspectLsEntries([]);
      return;
    }
    try {
      const [cookieList, lsList] = await Promise.all([
        sendUiMessage({
          type: 'GET_GROUP_COOKIES',
          profileId: inspectProfileId,
        }),
        sendUiMessage({
          type: 'GET_GROUP_LOCAL_STORAGE',
          profileId: inspectProfileId,
        }),
      ]);
      setInspectCookies(cookieList);
      setInspectLsEntries(lsList);
    } catch {
      setInspectCookies([]);
      setInspectLsEntries([]);
    }
  }, [inspectProfileId]);

  useEffect(() => {
    if (activeTab === 'inspector') {
      void loadInspectorData();
    }
  }, [activeTab, loadInspectorData]);

  const filteredCookies = useMemo(() => {
    const q = inspectQuery.trim().toLowerCase();
    if (!q) return inspectCookies;
    return inspectCookies.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.domain.toLowerCase().includes(q) ||
        c.value.toLowerCase().includes(q)
    );
  }, [inspectCookies, inspectQuery]);

  const filteredLsEntries = useMemo(() => {
    const q = inspectQuery.trim().toLowerCase();
    if (!q) return inspectLsEntries;
    return inspectLsEntries.filter(
      (e) =>
        e.key.toLowerCase().includes(q) ||
        e.origin.toLowerCase().includes(q) ||
        e.value.toLowerCase().includes(q)
    );
  }, [inspectLsEntries, inspectQuery]);

  // ==================== Single-Tab Handlers ====================

  const handleToggleTabIsolation = async (tabId: number, enable: boolean) => {
    setBusy(true);
    setNotice(null);
    try {
      if (enable) {
        const res = await sendUiMessage({ type: 'ENABLE_TAB_ISOLATION', tabId });
        setNotice(t('side.noticeTabEnabled', { index: res.badgeIndex }));
      } else {
        await sendUiMessage({ type: 'DISABLE_TAB_ISOLATION', tabId });
        setNotice(t('side.noticeTabDisabled'));
      }
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleClearTab = async (tabId: number) => {
    setBusy(true);
    try {
      const res = await sendUiMessage({
        type: 'CLEAR_TAB_COOKIES',
        tabId,
        reloadTab: true,
      });
      setNotice(t('side.noticeTabCleared', { count: res.removedCount }));
      await refresh();
      await loadInspectorData();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCreateIsolatedTab = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await sendUiMessage({
        type: 'CREATE_ISOLATED_TAB',
        url: newTabUrl.trim() || undefined,
        color: newTabColor,
      });
      setNewTabUrl('');
      setNotice(t('side.noticeTabCreated', { index: res.badgeIndex }));
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleFocusTab = async (tabId: number, windowId: number) => {
    try {
      await chrome.tabs.update(tabId, { active: true });
      await chrome.windows.update(windowId, { focused: true });
    } catch {
      // ignore
    }
  };

  // ==================== Group Handlers ====================

  const handleToggleGroupIsolation = async (
    groupId: number,
    enable: boolean
  ) => {
    setBusy(true);
    setNotice(null);
    try {
      if (enable) {
        await sendUiMessage({
          type: 'ENABLE_ISOLATION',
          groupId,
          startEmpty: true,
        });
        setNotice(t('side.noticeGroupEnabled'));
      } else {
        await sendUiMessage({ type: 'DISABLE_ISOLATION', groupId });
        setNotice(t('side.noticeGroupDisabled'));
      }
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleClearGroup = async (groupId: number) => {
    setBusy(true);
    try {
      const res = await sendUiMessage({
        type: 'CLEAR_GROUP_COOKIES',
        groupId,
        reloadTabs: true,
      });
      setNotice(t('side.noticeGroupCleared', { count: res.removedCount }));
      await refresh();
      await loadInspectorData();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCreateIsolatedGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await sendUiMessage({
        type: 'CREATE_ISOLATED_GROUP',
        title: newTitle.trim() || t('common.defaultGroupTitle'),
        color: newColor,
        url: newUrl.trim() || undefined,
      });
      setNewTitle('');
      setNewUrl('');
      setNotice(t('side.noticeGroupCreated'));
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRestoreArchived = async (
    profileId: string,
    targetGroupId: number
  ) => {
    setBusy(true);
    try {
      await sendUiMessage({
        type: 'ENABLE_ISOLATION',
        groupId: targetGroupId,
        startEmpty: false,
        restoreProfileId: profileId,
        reloadTabs: true,
      });
      setNotice(t('side.noticeArchivedRestored'));
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteArchived = async (profileId: string) => {
    await sendUiMessage({ type: 'DELETE_ARCHIVED_PROFILE', profileId });
    await refresh();
  };

  // ==================== Inspector & Settings Handlers ====================

  const handleDeleteCookie = async (c: VirtualCookie) => {
    if (!inspectProfileId) return;
    await sendUiMessage({
      type: 'DELETE_GROUP_COOKIE',
      profileId: inspectProfileId,
      domain: c.domain,
      path: c.path,
      name: c.name,
    });
    await loadInspectorData();
    await refresh();
  };

  const handleDeleteLsEntry = async (entry: LocalStorageEntry) => {
    if (!inspectProfileId) return;
    await sendUiMessage({
      type: 'DELETE_GROUP_LOCAL_STORAGE_KEY',
      profileId: inspectProfileId,
      origin: entry.origin,
      key: entry.key,
    });
    await loadInspectorData();
    await refresh();
  };

  const handleExportCookies = async () => {
    const json = JSON.stringify(inspectCookies, null, 2);
    try {
      await navigator.clipboard.writeText(json);
      setNotice(
        t('side.noticeExportSuccess', { count: inspectCookies.length })
      );
    } catch {
      setNotice(t('side.noticeExportFail'));
    }
  };

  const handleImportCookies = async () => {
    if (!inspectProfileId) return;
    try {
      const parsed = JSON.parse(importJsonText) as VirtualCookie[];
      if (!Array.isArray(parsed)) {
        throw new Error(t('side.noticeImportInvalid'));
      }
      const res = await sendUiMessage({
        type: 'IMPORT_GROUP_COOKIES',
        profileId: inspectProfileId,
        cookies: parsed,
        replaceExisting: false,
      });
      setImportJsonText('');
      setShowImportBox(false);
      setNotice(t('side.noticeImportSuccess', { count: res.importedCount }));
      await loadInspectorData();
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleUpdateSetting = async <K extends keyof ExtensionSettings>(
    key: K,
    value: ExtensionSettings[K]
  ) => {
    await sendUiMessage({
      type: 'UPDATE_SETTINGS',
      patch: { [key]: value },
    });
    await refresh();
  };

  const handleResetAll = async () => {
    if (!window.confirm(t('side.confirmResetAll'))) {
      return;
    }
    setBusy(true);
    try {
      await sendUiMessage({ type: 'RESET_ALL_DATA' });
      setInspectProfileId('');
      setInspectCookies([]);
      setInspectLsEntries([]);
      setNotice(t('side.noticeResetDone'));
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const currentTab = snapshot?.activeTab ?? null;

  return (
    <div className="sidepanel-shell">
      <header className="header">
        <div className="brand">
          <div className="brand-icon">TG</div>
          <div>
            <div className="brand-title">{t('side.brandTitle')}</div>
            {snapshot && (
              <div className="muted" style={{ fontSize: 11 }}>
                {t('side.quotaSummary', {
                  tabs: snapshot.quota.isolatedSingleTabCount,
                  groups: snapshot.quota.isolatedGroupCount,
                  used: snapshot.quota.usedSessionRules,
                  max: snapshot.quota.maxSessionRules,
                })}
              </div>
            )}
          </div>
        </div>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => void refresh()}
        >
          {t('common.refresh')}
        </button>
      </header>

      <nav className="tabs-bar">
        {(
          [
            ['tabs', t('side.navTabs')],
            ['groups', t('side.navGroups')],
            ['transfer', t('side.navTransfer')],
            ['inspector', t('side.navInspector')],
            ['settings', t('side.navSettings')],
          ] as [SideTab, string][]
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            className={`tab-btn ${activeTab === id ? 'active' : ''}`}
            onClick={() => setActiveTab(id)}
          >
            {label}
          </button>
        ))}
      </nav>

      <main className="content">
        {error && <div className="alert alert-error">{error}</div>}
        {notice && <div className="alert alert-success">{notice}</div>}

        {!snapshot ? (
          <div className="empty-state">{t('common.loadingState')}</div>
        ) : activeTab === 'tabs' ? (
          <>
            {currentTab && (
              <div
                className={`card ${
                  currentTab.effectiveMode !== 'default' ? 'card-isolated' : ''
                }`}
              >
                <div className="row" style={{ marginBottom: 6 }}>
                  <span className="field-label">
                    {t('side.activeTabHeading')}
                  </span>
                  {currentTab.effectiveMode === 'tab' && (
                    <span
                      className="badge"
                      style={{
                        background:
                          TAB_GROUP_COLOR_HEX[currentTab.badgeColor || 'blue'],
                        color: '#fff',
                      }}
                    >
                      {t('popup.badgeIsolated', {
                        index: currentTab.badgeIndex ?? 1,
                      })}
                    </span>
                  )}
                </div>
                <div className="row">
                  <div style={{ minWidth: 0 }}>
                    <div className="group-name">{currentTab.title}</div>
                    <div className="muted" style={{ fontSize: 11.5 }}>
                      {currentTab.domain || t('common.browserPageShort')}
                    </div>
                  </div>
                  <label className="toggle">
                    <input
                      type="checkbox"
                      checked={currentTab.effectiveMode === 'tab'}
                      disabled={busy}
                      onChange={(e) =>
                        void handleToggleTabIsolation(
                          currentTab.tabId,
                          e.target.checked
                        )
                      }
                    />
                    <span className="toggle-track">
                      <span className="toggle-thumb" />
                    </span>
                  </label>
                </div>
                <div className="row" style={{ marginTop: 8 }}>
                  <span
                    className={`badge ${
                      currentTab.effectiveMode !== 'default'
                        ? 'badge-isolated'
                        : 'badge-default'
                    }`}
                  >
                    {currentTab.effectiveMode === 'tab'
                      ? t('side.activeTabIsolatedStats', {
                          cookies: currentTab.cookieCount,
                          ls: currentTab.localStorageCount,
                        })
                      : currentTab.effectiveMode === 'group'
                        ? t('common.inheritedGroupFull')
                        : t('common.defaultManager')}
                  </span>
                  <div className="row-wrap">
                    {currentTab.profileId && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => {
                          setInspectProfileId(currentTab.profileId!);
                          setActiveTab('inspector');
                        }}
                      >
                        {t('common.inspect')}
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        setTransferSource(`tab:${currentTab.tabId}`);
                        setActiveTab('transfer');
                      }}
                    >
                      {t('common.overwriteTo')}
                    </button>
                  </div>
                </div>
              </div>
            )}

            <form
              className="card"
              onSubmit={handleCreateIsolatedTab}
              style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
            >
              <div className="field-label">{t('side.createTabTitle')}</div>
              <div className="row">
                <input
                  className="input"
                  placeholder={t('popup.newTabUrlPlaceholder')}
                  value={newTabUrl}
                  onChange={(e) => setNewTabUrl(e.target.value)}
                />
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={busy}
                  style={{ whiteSpace: 'nowrap' }}
                >
                  {t('side.createBtn')}
                </button>
              </div>
              <div className="row-wrap">
                {COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    className={`color-swatch ${
                      newTabColor === c ? 'selected' : ''
                    }`}
                    style={{ background: TAB_GROUP_COLOR_HEX[c] }}
                    onClick={() => setNewTabColor(c)}
                    title={c}
                  />
                ))}
              </div>
            </form>

            {snapshot.isolatedTabs.length === 0 ? (
              <div className="card empty-state">{t('side.emptyTabsDesc')}</div>
            ) : (
              snapshot.isolatedTabs.map((item) => {
                const hex =
                  TAB_GROUP_COLOR_HEX[item.badgeColor || 'blue'] || '#1a73e8';
                return (
                  <div key={item.tabId} className="card card-isolated">
                    <div className="row">
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 8,
                          minWidth: 0,
                          cursor: 'pointer',
                        }}
                        onClick={() =>
                          void handleFocusTab(item.tabId, item.windowId)
                        }
                      >
                        <span
                          className="badge"
                          style={{ background: hex, color: '#fff', flexShrink: 0 }}
                        >
                          #{item.badgeIndex ?? 1}
                        </span>
                        <div style={{ minWidth: 0 }}>
                          <div className="group-name">{item.title}</div>
                          <div className="muted" style={{ fontSize: 11.5 }}>
                            {t('common.windowLabel', { id: item.windowId })} ·{' '}
                            {item.domain || 'about:blank'}
                          </div>
                        </div>
                      </div>
                      <label className="toggle">
                        <input
                          type="checkbox"
                          checked
                          disabled={busy}
                          onChange={() =>
                            void handleToggleTabIsolation(item.tabId, false)
                          }
                        />
                        <span className="toggle-track">
                          <span className="toggle-thumb" />
                        </span>
                      </label>
                    </div>

                    <div className="row" style={{ marginTop: 8 }}>
                      <span className="badge badge-isolated">
                        {item.cookieCount === 0 && item.localStorageCount === 0
                          ? t('popup.groupIsolatedEmpty')
                          : `${item.cookieCount} Cookie · ${item.localStorageCount} LS`}
                      </span>
                      <div className="row-wrap">
                        {item.profileId && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => {
                              setInspectProfileId(item.profileId!);
                              setActiveTab('inspector');
                            }}
                          >
                            {t('common.inspect')}
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={
                            busy ||
                            (item.cookieCount === 0 &&
                              item.localStorageCount === 0)
                          }
                          onClick={() => void handleClearTab(item.tabId)}
                        >
                          {t('common.clear')}
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            setTransferSource(`tab:${item.tabId}`);
                            setActiveTab('transfer');
                          }}
                        >
                          {t('common.overwriteTo')}
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </>
        ) : activeTab === 'groups' ? (
          <>
            <form
              className="card"
              onSubmit={handleCreateIsolatedGroup}
              style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
            >
              <div className="field-label">{t('side.createGroupTitle')}</div>
              <div className="row">
                <input
                  className="input"
                  placeholder={t('side.createGroupTitlePlaceholder')}
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                />
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={busy}
                  style={{ whiteSpace: 'nowrap' }}
                >
                  {t('side.createBtn')}
                </button>
              </div>
              <input
                className="input"
                placeholder={t('side.createGroupUrlPlaceholder')}
                value={newUrl}
                onChange={(e) => setNewUrl(e.target.value)}
              />
              <div className="row-wrap">
                {COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    className={`color-swatch ${newColor === c ? 'selected' : ''}`}
                    style={{ background: TAB_GROUP_COLOR_HEX[c] }}
                    onClick={() => setNewColor(c)}
                    title={c}
                  />
                ))}
              </div>
            </form>

            {snapshot.groups.length === 0 ? (
              <div className="card empty-state">
                {t('side.emptyGroupsDesc')}
              </div>
            ) : (
              snapshot.groups.map((g) => {
                const isIsolated = g.mode === 'isolated';
                return (
                  <div
                    key={g.groupId}
                    className={`card ${isIsolated ? 'card-isolated' : ''}`}
                  >
                    <div className="row">
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 8,
                          minWidth: 0,
                        }}
                      >
                        <span
                          className="group-dot"
                          style={{
                            background:
                              TAB_GROUP_COLOR_HEX[g.color] || '#5f6368',
                          }}
                        />
                        <div style={{ minWidth: 0 }}>
                          <div className="group-name">
                            {g.title ||
                              t('common.unnamedGroup', { id: g.groupId })}
                          </div>
                          <div className="muted" style={{ fontSize: 11.5 }}>
                            {t('common.windowLabel', { id: g.windowId })} ·{' '}
                            {t('common.tabCount', { count: g.tabs.length })}
                          </div>
                        </div>
                      </div>
                      <label className="toggle">
                        <input
                          type="checkbox"
                          checked={isIsolated}
                          disabled={busy}
                          onChange={(e) =>
                            void handleToggleGroupIsolation(
                              g.groupId,
                              e.target.checked
                            )
                          }
                        />
                        <span className="toggle-track">
                          <span className="toggle-thumb" />
                        </span>
                      </label>
                    </div>

                    <div className="row" style={{ marginTop: 8 }}>
                      <span
                        className={`badge ${
                          isIsolated ? 'badge-isolated' : 'badge-default'
                        }`}
                      >
                        {isIsolated
                          ? g.cookieCount === 0 && g.localStorageCount === 0
                            ? t('popup.groupIsolatedEmpty')
                            : t('popup.groupIsolatedStats', {
                                cookies: g.cookieCount,
                                ls: g.localStorageCount,
                              })
                          : t('common.defaultManager')}
                      </span>

                      <div className="row-wrap">
                        {isIsolated && g.profileId && (
                          <>
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() => {
                                setInspectProfileId(g.profileId!);
                                setActiveTab('inspector');
                              }}
                            >
                              {t('common.inspect')}
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm"
                              disabled={
                                busy ||
                                (g.cookieCount === 0 &&
                                  g.localStorageCount === 0)
                              }
                              onClick={() => void handleClearGroup(g.groupId)}
                            >
                              {t('common.clear')}
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            setTransferSource(`group:${g.groupId}`);
                            setActiveTab('transfer');
                          }}
                        >
                          {t('common.overwriteTo')}
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })
            )}

            {snapshot.archivedProfiles.length > 0 && (
              <div className="card">
                <div className="field-label" style={{ marginBottom: 8 }}>
                  {t('side.archivedHeading')}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {snapshot.archivedProfiles.map((p) => (
                    <div
                      key={p.profileId}
                      className="row"
                      style={{
                        padding: '6px 8px',
                        borderRadius: 6,
                        background: 'var(--surface-subtle)',
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 600, fontSize: 12.5 }}>
                          {p.titleSnapshot || t('common.unnamedArchive')}
                        </div>
                        <div className="muted" style={{ fontSize: 11 }}>
                          {p.cookieCount} Cookie · {p.localStorageCount} LS
                        </div>
                      </div>
                      <div className="row-wrap">
                        {snapshot.groups[0] && (
                          <select
                            className="select"
                            style={{
                              width: 'auto',
                              padding: '3px 6px',
                              fontSize: 11.5,
                            }}
                            defaultValue=""
                            onChange={(e) => {
                              const gid = Number(e.target.value);
                              if (!Number.isNaN(gid) && gid > 0) {
                                void handleRestoreArchived(p.profileId, gid);
                              }
                            }}
                          >
                            <option value="" disabled>
                              {t('side.restoreToGroupPlaceholder')}
                            </option>
                            {snapshot.groups.map((g) => (
                              <option key={g.groupId} value={g.groupId}>
                                {g.title ||
                                  t('common.groupShort', { id: g.groupId })}
                              </option>
                            ))}
                          </select>
                        )}
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          onClick={() => void handleDeleteArchived(p.profileId)}
                        >
                          {t('common.delete')}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        ) : activeTab === 'transfer' ? (
          <TransferPanel
            snapshot={snapshot}
            initialSource={transferSource}
            onTransferred={refresh}
          />
        ) : activeTab === 'inspector' ? (
          <div
            className="card"
            style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
          >
            <div className="row">
              <select
                className="select"
                value={inspectProfileId}
                onChange={(e) => setInspectProfileId(e.target.value)}
              >
                <option value="">
                  {t('side.inspectorSelectPlaceholder')}
                </option>
                {inspectorOptions.map((opt) => (
                  <option key={opt.profileId} value={opt.profileId}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            {inspectProfileId && (
              <>
                <div className="row-wrap">
                  <button
                    type="button"
                    className={`btn btn-sm ${
                      inspectMode === 'cookies' ? 'btn-primary' : ''
                    }`}
                    onClick={() => setInspectMode('cookies')}
                  >
                    {t('side.inspectorCookiesBtn', {
                      count: inspectCookies.length,
                    })}
                  </button>
                  <button
                    type="button"
                    className={`btn btn-sm ${
                      inspectMode === 'localStorage' ? 'btn-primary' : ''
                    }`}
                    onClick={() => setInspectMode('localStorage')}
                  >
                    {t('side.inspectorLsBtn', {
                      count: inspectLsEntries.length,
                    })}
                  </button>
                </div>

                <div className="row">
                  <input
                    className="input"
                    placeholder={
                      inspectMode === 'cookies'
                        ? t('side.inspectorFilterCookies')
                        : t('side.inspectorFilterLs')
                    }
                    value={inspectQuery}
                    onChange={(e) => setInspectQuery(e.target.value)}
                  />
                  {inspectMode === 'cookies' && (
                    <>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => void handleExportCookies()}
                      >
                        {t('side.exportBtn')}
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => setShowImportBox((v) => !v)}
                      >
                        {t('side.importBtn')}
                      </button>
                    </>
                  )}
                </div>

                {inspectMode === 'cookies' && showImportBox && (
                  <div
                    style={{ display: 'flex', flexDirection: 'column', gap: 6 }}
                  >
                    <textarea
                      className="textarea mono"
                      rows={4}
                      placeholder={t('side.importPlaceholder')}
                      value={importJsonText}
                      onChange={(e) => setImportJsonText(e.target.value)}
                    />
                    <div className="row">
                      <span className="muted">{t('side.importHint')}</span>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => void handleImportCookies()}
                      >
                        {t('side.importConfirmBtn')}
                      </button>
                    </div>
                  </div>
                )}

                {inspectMode === 'cookies' ? (
                  filteredCookies.length === 0 ? (
                    <div className="empty-state">{t('side.emptyCookies')}</div>
                  ) : (
                    <div style={{ overflowX: 'auto' }}>
                      <table className="cookie-table">
                        <thead>
                          <tr>
                            <th>{t('side.colNameDomain')}</th>
                            <th>{t('side.colValue')}</th>
                            <th>{t('side.colFlags')}</th>
                            <th />
                          </tr>
                        </thead>
                        <tbody>
                          {filteredCookies.map((c) => (
                            <tr key={`${c.domain}:${c.path}:${c.name}`}>
                              <td>
                                <div className="mono" style={{ fontWeight: 600 }}>
                                  {c.name}
                                </div>
                                <div
                                  className="muted mono"
                                  style={{ fontSize: 10.5 }}
                                >
                                  {c.domain}
                                  {c.path}
                                </div>
                              </td>
                              <td className="mono" style={{ maxWidth: 120 }}>
                                {c.value.length > 36
                                  ? `${c.value.slice(0, 36)}…`
                                  : c.value}
                              </td>
                              <td>
                                <div className="row-wrap">
                                  {c.httpOnly && (
                                    <span className="badge badge-default">
                                      HttpOnly
                                    </span>
                                  )}
                                  {c.secure && (
                                    <span className="badge badge-success">
                                      Secure
                                    </span>
                                  )}
                                  {c.session && (
                                    <span className="badge badge-warn">
                                      Session
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td>
                                <button
                                  type="button"
                                  className="btn btn-sm btn-danger"
                                  onClick={() => void handleDeleteCookie(c)}
                                >
                                  {t('common.deleteShort')}
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )
                ) : filteredLsEntries.length === 0 ? (
                  <div className="empty-state">{t('side.emptyLs')}</div>
                ) : (
                  <div style={{ overflowX: 'auto' }}>
                    <table className="cookie-table">
                      <thead>
                        <tr>
                          <th>{t('side.colKeyOrigin')}</th>
                          <th>{t('side.colValue')}</th>
                          <th />
                        </tr>
                      </thead>
                      <tbody>
                        {filteredLsEntries.map((entry) => (
                          <tr key={`${entry.origin}:${entry.key}`}>
                            <td>
                              <div className="mono" style={{ fontWeight: 600 }}>
                                {entry.key}
                              </div>
                              <div
                                className="muted mono"
                                style={{ fontSize: 10.5 }}
                              >
                                {entry.origin}
                              </div>
                            </td>
                            <td className="mono" style={{ maxWidth: 150 }}>
                              {entry.value.length > 48
                                ? `${entry.value.slice(0, 48)}…`
                                : entry.value}
                            </td>
                            <td>
                              <button
                                type="button"
                                className="btn btn-sm btn-danger"
                                onClick={() => void handleDeleteLsEntry(entry)}
                              >
                                {t('common.deleteShort')}
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )}
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div
              className="card"
              style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
            >
              <div className="field-label">
                {t('settings.languageHeading')}
              </div>
              <label className="row" htmlFor="tgci-language-select">
                <span>{t('settings.languageLabel')}</span>
                <select
                  id="tgci-language-select"
                  className="select"
                  style={{ width: 'auto', minWidth: 170 }}
                  value={snapshot.settings.language || 'auto'}
                  onChange={(e) =>
                    void handleUpdateSetting(
                      'language',
                      e.target.value as LanguageSetting
                    )
                  }
                >
                  <option value="auto">{t('settings.languageAuto')}</option>
                  <option value="zh_CN">{t('settings.languageZh')}</option>
                  <option value="en">{t('settings.languageEn')}</option>
                </select>
              </label>
            </div>

            <div
              className="card"
              style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
            >
              <div className="field-label">
                {t('settings.singleTabHeading')}
              </div>

              {(
                [
                  ['showTabTitlePrefix', t('settings.showTabTitlePrefix')],
                  ['showTabFaviconBadge', t('settings.showTabFaviconBadge')],
                  [
                    'inheritTabIsolationOnChildTab',
                    t('settings.inheritTabIsolationOnChildTab'),
                  ],
                ] as [keyof ExtensionSettings, string][]
              ).map(([key, label]) => (
                <label key={key} className="row" style={{ cursor: 'pointer' }}>
                  <span>{label}</span>
                  <input
                    type="checkbox"
                    checked={Boolean(snapshot.settings[key])}
                    onChange={(e) =>
                      void handleUpdateSetting(key, e.target.checked as never)
                    }
                  />
                </label>
              ))}
            </div>

            <div
              className="card"
              style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
            >
              <div className="field-label">{t('settings.generalHeading')}</div>

              {(
                [
                  [
                    'autoReloadOnEnableIsolation',
                    t('settings.autoReloadOnEnableIsolation'),
                  ],
                  [
                    'autoReloadOnDisableIsolation',
                    t('settings.autoReloadOnDisableIsolation'),
                  ],
                  [
                    'autoReloadOnTabMovedIn',
                    t('settings.autoReloadOnTabMovedIn'),
                  ],
                  ['archiveOnGroupClose', t('settings.archiveOnGroupClose')],
                  [
                    'clearSessionCookiesOnStartup',
                    t('settings.clearSessionCookiesOnStartup'),
                  ],
                ] as [keyof ExtensionSettings, string][]
              ).map(([key, label]) => (
                <label key={key} className="row" style={{ cursor: 'pointer' }}>
                  <span>{label}</span>
                  <input
                    type="checkbox"
                    checked={Boolean(snapshot.settings[key])}
                    onChange={(e) =>
                      void handleUpdateSetting(key, e.target.checked as never)
                    }
                  />
                </label>
              ))}
            </div>

            <div className="card">
              <div className="field-label" style={{ marginBottom: 6 }}>
                {t('settings.resetHeading')}
              </div>
              <div className="muted" style={{ marginBottom: 10 }}>
                {t('settings.resetDesc')}
              </div>
              <button
                type="button"
                className="btn btn-danger"
                disabled={busy}
                onClick={() => void handleResetAll()}
              >
                {t('settings.resetBtn')}
              </button>
            </div>
          </div>
        )}
      </main>
    </div>
  );
};
