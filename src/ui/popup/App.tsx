import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { TAB_GROUP_COLOR_HEX } from '../../shared/constants';
import { createTranslator } from '../../shared/i18n';
import { sendUiMessage } from '../../shared/messages';
import type { AppSnapshot, TabGroupColor } from '../../shared/types';
import { TransferPanel } from '../components/TransferPanel';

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

export const PopupApp: React.FC = () => {
  const [snapshot, setSnapshot] = useState<AppSnapshot | null>(null);
  const [tab, setTab] = useState<'tabs' | 'groups' | 'transfer'>('tabs');
  const [transferSource, setTransferSource] = useState<string | undefined>();
  const [error, setError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const [showCreateTab, setShowCreateTab] = useState(false);
  const [newTabUrl, setNewTabUrl] = useState('');
  const [newTabColor, setNewTabColor] = useState<TabGroupColor>('blue');

  const [showCreateGroup, setShowCreateGroup] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newColor, setNewColor] = useState<TabGroupColor>('blue');
  const [newUrl, setNewUrl] = useState('');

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
  }, [refresh]);

  const handleToggleTabIsolation = async (tabId: number, enable: boolean) => {
    setBusyKey(`tab:${tabId}`);
    setError(null);
    try {
      if (enable) {
        await sendUiMessage({ type: 'ENABLE_TAB_ISOLATION', tabId });
      } else {
        await sendUiMessage({ type: 'DISABLE_TAB_ISOLATION', tabId });
      }
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleClearTab = async (tabId: number) => {
    setBusyKey(`tab:${tabId}`);
    try {
      await sendUiMessage({
        type: 'CLEAR_TAB_COOKIES',
        tabId,
        reloadTab: true,
      });
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleCreateIsolatedTab = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await sendUiMessage({
        type: 'CREATE_ISOLATED_TAB',
        url: newTabUrl.trim() || undefined,
        color: newTabColor,
      });
      setShowCreateTab(false);
      setNewTabUrl('');
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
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

  const handleToggleGroupIsolation = async (
    groupId: number,
    enable: boolean
  ) => {
    setBusyKey(`group:${groupId}`);
    setError(null);
    try {
      if (enable) {
        await sendUiMessage({
          type: 'ENABLE_ISOLATION',
          groupId,
          startEmpty: true,
        });
      } else {
        await sendUiMessage({
          type: 'DISABLE_ISOLATION',
          groupId,
        });
      }
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleClearGroup = async (groupId: number) => {
    setBusyKey(`group:${groupId}`);
    try {
      await sendUiMessage({
        type: 'CLEAR_GROUP_COOKIES',
        groupId,
        reloadTabs: true,
      });
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleCreateIsolatedGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await sendUiMessage({
        type: 'CREATE_ISOLATED_GROUP',
        title: newTitle.trim() || t('common.defaultGroupTitle'),
        color: newColor,
        url: newUrl.trim() || undefined,
      });
      setShowCreateGroup(false);
      setNewTitle('');
      setNewUrl('');
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleOpenSidePanel = () => {
    const winId = snapshot?.currentWindowId;
    if (winId !== null && winId !== undefined && chrome.sidePanel?.open) {
      chrome.sidePanel
        .open({ windowId: winId })
        .then(() => {
          window.close();
        })
        .catch(() => {
          void chrome.tabs.create({
            url: chrome.runtime.getURL('sidepanel.html'),
            windowId: winId,
          });
          window.close();
        });
      return;
    }

    void chrome.tabs.create({
      url: chrome.runtime.getURL('sidepanel.html'),
    });
    window.close();
  };

  const activeTab = snapshot?.activeTab ?? null;

  return (
    <div className="popup-shell">
      <header className="header">
        <div className="brand">
          <div className="brand-icon">TG</div>
          <div>
            <div className="brand-title">{t('popup.brandTitle')}</div>
            {snapshot && (
              <div className="muted" style={{ fontSize: 11 }}>
                {t('popup.quotaSummary', {
                  tabs: snapshot.quota.isolatedSingleTabCount,
                  groups: snapshot.quota.isolatedGroupCount,
                  used: snapshot.quota.usedSessionRules,
                  max: snapshot.quota.maxSessionRules,
                })}
              </div>
            )}
          </div>
        </div>
        <div className="header-actions">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => handleOpenSidePanel()}
          >
            {t('popup.openSidePanel')}
          </button>
        </div>
      </header>

      <nav className="tabs-bar">
        <button
          type="button"
          className={`tab-btn ${tab === 'tabs' ? 'active' : ''}`}
          onClick={() => setTab('tabs')}
        >
          {t('popup.tabSingle', { count: snapshot?.isolatedTabs.length ?? 0 })}
        </button>
        <button
          type="button"
          className={`tab-btn ${tab === 'groups' ? 'active' : ''}`}
          onClick={() => setTab('groups')}
        >
          {t('popup.tabGroups', { count: snapshot?.groups.length ?? 0 })}
        </button>
        <button
          type="button"
          className={`tab-btn ${tab === 'transfer' ? 'active' : ''}`}
          onClick={() => setTab('transfer')}
        >
          {t('popup.tabTransfer')}
        </button>
      </nav>

      <main className="content">
        {error && <div className="alert alert-error">{error}</div>}

        {!snapshot ? (
          <div className="empty-state">{t('common.loading')}</div>
        ) : tab === 'tabs' ? (
          <>
            {activeTab && (
              <div
                className={`card ${
                  activeTab.effectiveMode !== 'default' ? 'card-isolated' : ''
                }`}
              >
                <div className="row" style={{ marginBottom: 6 }}>
                  <span className="muted" style={{ fontWeight: 600 }}>
                    {t('popup.activeTabLabel')}
                  </span>
                  {activeTab.effectiveMode === 'tab' && (
                    <span
                      className="badge"
                      style={{
                        background:
                          TAB_GROUP_COLOR_HEX[activeTab.badgeColor || 'blue'],
                        color: '#fff',
                      }}
                    >
                      {t('popup.badgeIsolated', {
                        index: activeTab.badgeIndex ?? 1,
                      })}
                    </span>
                  )}
                </div>

                <div className="row">
                  <div style={{ minWidth: 0 }}>
                    <div className="group-name">{activeTab.title}</div>
                    <div className="muted" style={{ fontSize: 11.5 }}>
                      {activeTab.domain || t('common.browserPage')}
                    </div>
                  </div>
                  <label
                    className="toggle"
                    title={
                      activeTab.effectiveMode === 'tab'
                        ? t('popup.toggleTabDisableTip')
                        : t('popup.toggleTabEnableTip')
                    }
                  >
                    <input
                      type="checkbox"
                      checked={activeTab.effectiveMode === 'tab'}
                      disabled={busyKey === `tab:${activeTab.tabId}`}
                      onChange={(e) =>
                        void handleToggleTabIsolation(
                          activeTab.tabId,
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
                      activeTab.effectiveMode !== 'default'
                        ? 'badge-isolated'
                        : 'badge-default'
                    }`}
                  >
                    {activeTab.effectiveMode === 'tab'
                      ? activeTab.cookieCount === 0 &&
                        activeTab.localStorageCount === 0
                        ? t('popup.singleIsolatedEmpty')
                        : t('popup.singleIsolatedStats', {
                            cookies: activeTab.cookieCount,
                            ls: activeTab.localStorageCount,
                          })
                      : activeTab.effectiveMode === 'group'
                        ? t('common.inheritedGroupFull')
                        : t('common.defaultManager')}
                  </span>
                  <div className="row-wrap">
                    {activeTab.effectiveMode === 'tab' && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={
                          busyKey === `tab:${activeTab.tabId}` ||
                          (activeTab.cookieCount === 0 &&
                            activeTab.localStorageCount === 0)
                        }
                        onClick={() => void handleClearTab(activeTab.tabId)}
                      >
                        {t('common.clear')}
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        setTransferSource(`tab:${activeTab.tabId}`);
                        setTab('transfer');
                      }}
                    >
                      {t('common.overwriteTo')}
                    </button>
                  </div>
                </div>
              </div>
            )}

            <div className="row">
              <span className="muted">{t('popup.isolatedTabsHeading')}</span>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => setShowCreateTab((v) => !v)}
              >
                {showCreateTab
                  ? t('common.cancel')
                  : t('popup.newIsolatedTabBtn')}
              </button>
            </div>

            {showCreateTab && (
              <form
                className="card"
                onSubmit={handleCreateIsolatedTab}
                style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
              >
                <input
                  className="input"
                  placeholder={t('popup.newTabUrlPlaceholder')}
                  value={newTabUrl}
                  onChange={(e) => setNewTabUrl(e.target.value)}
                />
                <div className="row">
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
                  <button type="submit" className="btn btn-primary btn-sm">
                    {t('common.open')}
                  </button>
                </div>
              </form>
            )}

            {snapshot.isolatedTabs.length === 0 ? (
              <div className="card empty-state">
                <div style={{ fontWeight: 600, marginBottom: 4 }}>
                  {t('popup.noIsolatedTabsTitle')}
                </div>
                <div className="muted">
                  {t('popup.noIsolatedTabsDescPrefix')}
                  <strong>{t('popup.noIsolatedTabsDescBadge')}</strong>
                  {t('popup.noIsolatedTabsDescMid')}
                  <strong>{t('popup.noIsolatedTabsDescPrefixTag')}</strong>
                  {t('popup.noIsolatedTabsDescSuffix')}
                </div>
              </div>
            ) : (
              snapshot.isolatedTabs.map((item) => {
                const isBusy = busyKey === `tab:${item.tabId}`;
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
                        title={t('popup.clickToFocusTab')}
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
                            {item.domain || 'about:blank'} · {item.cookieCount}{' '}
                            Cookie · {item.localStorageCount} LS
                          </div>
                        </div>
                      </div>
                      <label className="toggle">
                        <input
                          type="checkbox"
                          checked
                          disabled={isBusy}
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
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() =>
                          void handleFocusTab(item.tabId, item.windowId)
                        }
                      >
                        {t('common.focus')}
                      </button>
                      <div className="row-wrap">
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={
                            isBusy ||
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
                            setTab('transfer');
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
        ) : tab === 'groups' ? (
          <>
            <div className="row">
              <span className="muted">{t('popup.groupsHint')}</span>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => setShowCreateGroup((v) => !v)}
              >
                {showCreateGroup
                  ? t('common.cancel')
                  : t('popup.newGroupBtn')}
              </button>
            </div>

            {showCreateGroup && (
              <form
                className="card"
                onSubmit={handleCreateIsolatedGroup}
                style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
              >
                <input
                  className="input"
                  placeholder={t('popup.newGroupTitlePlaceholder')}
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                />
                <input
                  className="input"
                  placeholder={t('popup.newGroupUrlPlaceholder')}
                  value={newUrl}
                  onChange={(e) => setNewUrl(e.target.value)}
                />
                <div className="row">
                  <div className="row-wrap">
                    {COLORS.map((c) => (
                      <button
                        key={c}
                        type="button"
                        className={`color-swatch ${
                          newColor === c ? 'selected' : ''
                        }`}
                        style={{ background: TAB_GROUP_COLOR_HEX[c] }}
                        onClick={() => setNewColor(c)}
                        title={c}
                      />
                    ))}
                  </div>
                  <button type="submit" className="btn btn-primary btn-sm">
                    {t('common.create')}
                  </button>
                </div>
              </form>
            )}

            {snapshot.groups.length === 0 ? (
              <div className="card empty-state">
                <div style={{ fontWeight: 600, marginBottom: 4 }}>
                  {t('popup.noGroupsTitle')}
                </div>
                <div className="muted">{t('popup.noGroupsDesc')}</div>
              </div>
            ) : (
              snapshot.groups.map((g) => {
                const isIsolated = g.mode === 'isolated';
                const isBusy = busyKey === `group:${g.groupId}`;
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
                            {t('common.tabCount', { count: g.tabs.length })}
                            {g.openDomains.length > 0
                              ? ` · ${g.openDomains.slice(0, 2).join(', ')}`
                              : ''}
                          </div>
                        </div>
                      </div>

                      <label
                        className="toggle"
                        title={
                          isIsolated
                            ? t('popup.toggleGroupDisableTip')
                            : t('popup.toggleGroupEnableTip')
                        }
                      >
                        <input
                          type="checkbox"
                          checked={isIsolated}
                          disabled={isBusy}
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
                        {isIsolated && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            disabled={
                              isBusy ||
                              (g.cookieCount === 0 && g.localStorageCount === 0)
                            }
                            onClick={() => void handleClearGroup(g.groupId)}
                          >
                            {t('common.clear')}
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            setTransferSource(`group:${g.groupId}`);
                            setTab('transfer');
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
        ) : (
          <TransferPanel
            snapshot={snapshot}
            initialSource={transferSource}
            onTransferred={refresh}
          />
        )}
      </main>

      <footer className="footer">
        <span>
          {t('popup.footerUngrouped', {
            count: snapshot?.ungroupedTabCount ?? 0,
          })}
        </span>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => void refresh()}
        >
          {t('common.refresh')}
        </button>
      </footer>
    </div>
  );
};
