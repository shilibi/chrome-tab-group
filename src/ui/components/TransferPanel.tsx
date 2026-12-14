import React, { useEffect, useMemo, useState } from 'react';
import { createTranslator } from '../../shared/i18n';
import { sendUiMessage } from '../../shared/messages';
import type {
  AppSnapshot,
  DomainCookieSummary,
  TabIsolationViewItem,
  TransferEndpoint,
  TransferScope,
} from '../../shared/types';

interface TransferPanelProps {
  snapshot: AppSnapshot;
  initialSource?: string;
  initialTarget?: string;
  onTransferred: () => Promise<void>;
}

const DEFAULT_VALUE = 'default';

export function encodeEndpoint(ep: TransferEndpoint): string {
  if (ep.type === 'default') return DEFAULT_VALUE;
  if (ep.type === 'tab') return `tab:${ep.tabId}`;
  return `group:${ep.groupId}`;
}

function decodeEndpoint(val: string): TransferEndpoint {
  if (val === DEFAULT_VALUE) {
    return { type: 'default' };
  }
  if (val.startsWith('tab:')) {
    return { type: 'tab', tabId: Number(val.slice(4)) };
  }
  return { type: 'group', groupId: Number(val.slice(6)) };
}

export const TransferPanel: React.FC<TransferPanelProps> = ({
  snapshot,
  initialSource,
  initialTarget,
  onTransferred,
}) => {
  const t = useMemo(
    () => createTranslator(snapshot.settings.language),
    [snapshot.settings.language]
  );
  // Combine isolated single tabs + active tab (if not already in isolatedTabs)
  const selectableTabs = useMemo<TabIsolationViewItem[]>(() => {
    const list = [...snapshot.isolatedTabs];
    if (
      snapshot.activeTab &&
      !list.some((t) => t.tabId === snapshot.activeTab!.tabId)
    ) {
      list.unshift(snapshot.activeTab);
    }
    return list;
  }, [snapshot.isolatedTabs, snapshot.activeTab]);

  const pickDifferentTarget = (src: string): string => {
    const otherIsoTab = snapshot.isolatedTabs.find(
      (t) => `tab:${t.tabId}` !== src
    );
    if (otherIsoTab) return `tab:${otherIsoTab.tabId}`;
    const otherIsoGroup = snapshot.groups.find(
      (g) => g.mode === 'isolated' && `group:${g.groupId}` !== src
    );
    if (otherIsoGroup) return `group:${otherIsoGroup.groupId}`;
    const otherAnyGroup = snapshot.groups.find(
      (g) => `group:${g.groupId}` !== src
    );
    if (otherAnyGroup) return `group:${otherAnyGroup.groupId}`;
    const otherAnyTab = selectableTabs.find((t) => `tab:${t.tabId}` !== src);
    if (otherAnyTab) return `tab:${otherAnyTab.tabId}`;
    return DEFAULT_VALUE;
  };

  const [sourceKey, setSourceKey] = useState<string>(
    initialSource || DEFAULT_VALUE
  );
  const [targetKey, setTargetKey] = useState<string>(() => {
    if (initialTarget) return initialTarget;
    return pickDifferentTarget(initialSource || DEFAULT_VALUE);
  });

  const [scopeMode, setScopeMode] = useState<
    'all' | 'source_open_tabs' | 'domains'
  >(snapshot.settings.defaultOverwriteScope);
  const [includeLocalStorage, setIncludeLocalStorage] = useState<boolean>(true);
  const [autoReload, setAutoReload] = useState<boolean>(true);
  const [confirmDefault, setConfirmDefault] = useState<boolean>(false);

  const [sourceDomains, setSourceDomains] = useState<DomainCookieSummary[]>([]);
  const [selectedDomains, setSelectedDomains] = useState<Set<string>>(
    new Set()
  );
  const [domainSearch, setDomainSearch] = useState<string>('');

  const [busy, setBusy] = useState<boolean>(false);
  const [status, setStatus] = useState<{
    kind: 'success' | 'error';
    text: string;
  } | null>(null);

  useEffect(() => {
    if (initialSource) {
      setSourceKey(initialSource);
      setTargetKey((prev) =>
        prev === initialSource ? pickDifferentTarget(initialSource) : prev
      );
    }
  }, [initialSource]);

  useEffect(() => {
    if (initialTarget) setTargetKey(initialTarget);
  }, [initialTarget]);

  const resolveEndpointInfo = (key: string) => {
    if (key === DEFAULT_VALUE) {
      return { isDefault: true, group: null, tab: null };
    }
    if (key.startsWith('tab:')) {
      const tid = Number(key.slice(4));
      const t = selectableTabs.find((x) => x.tabId === tid) ?? null;
      return {
        isDefault: !t || t.effectiveMode === 'default',
        group: null,
        tab: t,
      };
    }
    const gid = Number(key.slice(6));
    const g = snapshot.groups.find((x) => x.groupId === gid) ?? null;
    return {
      isDefault: !g || g.mode === 'default',
      group: g,
      tab: null,
    };
  };

  const srcInfo = resolveEndpointInfo(sourceKey);
  const tgtInfo = resolveEndpointInfo(targetKey);
  const sourceIsDefault = srcInfo.isDefault;
  const targetIsDefault = tgtInfo.isDefault;
  const sameEndpoint = sourceKey === targetKey;

  useEffect(() => {
    setConfirmDefault(false);
    setStatus(null);
    let cancelled = false;

    void sendUiMessage({
      type: 'GET_ENDPOINT_DOMAINS',
      endpoint: decodeEndpoint(sourceKey),
    })
      .then((domains) => {
        if (cancelled) return;
        setSourceDomains(domains);
        setSelectedDomains(new Set(domains.map((d) => d.domain)));
      })
      .catch(() => {
        if (!cancelled) setSourceDomains([]);
      });

    return () => {
      cancelled = true;
    };
  }, [sourceKey]);

  const filteredDomains = useMemo(() => {
    const q = domainSearch.trim().toLowerCase();
    if (!q) return sourceDomains;
    return sourceDomains.filter((d) => d.domain.toLowerCase().includes(q));
  }, [sourceDomains, domainSearch]);

  const toggleDomain = (domain: string) => {
    setSelectedDomains((prev) => {
      const next = new Set(prev);
      if (next.has(domain)) next.delete(domain);
      else next.add(domain);
      return next;
    });
  };

  const handleEnableTargetAndTransfer = async () => {
    setBusy(true);
    setStatus(null);
    try {
      if (tgtInfo.group) {
        await sendUiMessage({
          type: 'ENABLE_ISOLATION',
          groupId: tgtInfo.group.groupId,
          startEmpty: true,
          reloadTabs: false,
        });
      } else if (tgtInfo.tab) {
        await sendUiMessage({
          type: 'ENABLE_TAB_ISOLATION',
          tabId: tgtInfo.tab.tabId,
          reloadTab: false,
        });
      } else {
        return;
      }
      await runTransfer();
    } catch (err) {
      setStatus({
        kind: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  const runTransfer = async () => {
    const scope: TransferScope =
      scopeMode === 'domains'
        ? { mode: 'domains', domains: Array.from(selectedDomains) }
        : { mode: scopeMode };

    const res = await sendUiMessage({
      type: 'TRANSFER_COOKIES',
      payload: {
        source: decodeEndpoint(sourceKey),
        target: decodeEndpoint(targetKey),
        scope,
        includeLocalStorage,
        autoReloadTargetTabs: autoReload,
        confirmOverwriteDefault: targetIsDefault ? confirmDefault : undefined,
      },
    });

    setStatus({
      kind: 'success',
      text: t('transfer.successMsg', {
        cookies: res.copiedCount,
        lsPart: includeLocalStorage
          ? t('transfer.successLsPart', { count: res.copiedLocalStorageCount })
          : '',
        domains: res.affectedDomains.length,
        removed: res.removedCount + res.removedLocalStorageCount,
        reloadPart:
          res.reloadedTabCount > 0
            ? t('transfer.successReloadPart', { count: res.reloadedTabCount })
            : '',
      }),
    });
    await onTransferred();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setStatus(null);
    try {
      await runTransfer();
    } catch (err) {
      setStatus({
        kind: 'error',
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusy(false);
    }
  };

  const renderTabOptionLabel = (item: TabIsolationViewItem) => {
    const shortTitle =
      item.title.length > 20 ? `${item.title.slice(0, 20)}…` : item.title;
    if (item.effectiveMode === 'tab') {
      return t('transfer.tabIsoOption', {
        index: item.badgeIndex ?? 1,
        title: shortTitle,
        cookies: item.cookieCount,
        ls: item.localStorageCount,
      });
    }
    return t('transfer.tabNonIsoOption', {
      title: shortTitle,
      mode:
        item.effectiveMode === 'group'
          ? t('common.inheritedGroup')
          : t('common.defaultManagerShort'),
    });
  };

  const renderGroupOptionLabel = (groupId: number) => {
    const g = snapshot.groups.find((item) => item.groupId === groupId);
    if (!g) return t('common.groupShort', { id: groupId });
    const name = g.title || t('common.unnamedGroupShort', { id: g.groupId });
    const suffix =
      g.mode === 'isolated'
        ? t('transfer.groupIsoSuffix', {
            cookies: g.cookieCount,
            ls: g.localStorageCount,
          })
        : t('common.defaultManagerShort');
    return t('transfer.groupOption', { name, suffix });
  };

  return (
    <form
      className="card"
      onSubmit={handleSubmit}
      style={{ display: 'flex', flexDirection: 'column', gap: 10 }}
    >
      <div className="field">
        <label className="field-label" htmlFor="tgci-source-select">
          {t('transfer.sourceLabel')}
        </label>
        <select
          id="tgci-source-select"
          className="select"
          value={sourceKey}
          onChange={(e) => setSourceKey(e.target.value)}
        >
          <option value={DEFAULT_VALUE}>
            {t('transfer.defaultOptionSource', {
              count: snapshot.defaultCookieCount,
            })}
          </option>
          {selectableTabs.length > 0 && (
            <optgroup label={t('transfer.optgroupTabs')}>
              {selectableTabs.map((item) => (
                <option
                  key={`src-tab-${item.tabId}`}
                  value={encodeEndpoint({ type: 'tab', tabId: item.tabId })}
                >
                  {renderTabOptionLabel(item)}
                </option>
              ))}
            </optgroup>
          )}
          {snapshot.groups.length > 0 && (
            <optgroup label={t('transfer.optgroupGroups')}>
              {snapshot.groups.map((g) => (
                <option
                  key={`src-grp-${g.groupId}`}
                  value={encodeEndpoint({ type: 'group', groupId: g.groupId })}
                >
                  {renderGroupOptionLabel(g.groupId)}
                </option>
              ))}
            </optgroup>
          )}
        </select>
      </div>

      <div className="field">
        <label className="field-label" htmlFor="tgci-target-select">
          {t('transfer.targetLabel')}
        </label>
        <select
          id="tgci-target-select"
          className="select"
          value={targetKey}
          onChange={(e) => setTargetKey(e.target.value)}
        >
          {selectableTabs.length > 0 && (
            <optgroup label={t('transfer.optgroupTabs')}>
              {selectableTabs.map((item) => (
                <option
                  key={`tgt-tab-${item.tabId}`}
                  value={encodeEndpoint({ type: 'tab', tabId: item.tabId })}
                >
                  {renderTabOptionLabel(item)}
                </option>
              ))}
            </optgroup>
          )}
          {snapshot.groups.length > 0 && (
            <optgroup label={t('transfer.optgroupGroups')}>
              {snapshot.groups.map((g) => (
                <option
                  key={`tgt-grp-${g.groupId}`}
                  value={encodeEndpoint({ type: 'group', groupId: g.groupId })}
                >
                  {renderGroupOptionLabel(g.groupId)}
                </option>
              ))}
            </optgroup>
          )}
          <option value={DEFAULT_VALUE}>
            {t('transfer.defaultOptionTarget')}
          </option>
        </select>
      </div>

      <div className="field">
        <label className="field-label" htmlFor="tgci-scope-select">
          {t('transfer.scopeLabel')}
        </label>
        <select
          id="tgci-scope-select"
          className="select"
          value={scopeMode}
          onChange={(e) =>
            setScopeMode(
              e.target.value as 'all' | 'source_open_tabs' | 'domains'
            )
          }
        >
          <option value="all">{t('transfer.scopeAll')}</option>
          <option value="source_open_tabs">
            {t('transfer.scopeOpenTabs')}
          </option>
          <option value="domains">
            {t('transfer.scopeDomains', { count: sourceDomains.length })}
          </option>
        </select>
      </div>

      {scopeMode === 'domains' && (
        <div className="field">
          <div className="row">
            <input
              type="text"
              className="input"
              placeholder={t('transfer.searchDomainPlaceholder')}
              value={domainSearch}
              onChange={(e) => setDomainSearch(e.target.value)}
            />
            <button
              type="button"
              className="btn btn-sm"
              onClick={() =>
                setSelectedDomains(new Set(filteredDomains.map((d) => d.domain)))
              }
            >
              {t('common.selectAll')}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setSelectedDomains(new Set())}
            >
              {t('common.clear')}
            </button>
          </div>
          <div className="domain-list">
            {filteredDomains.length === 0 ? (
              <div className="muted" style={{ padding: 8, textAlign: 'center' }}>
                {t('transfer.noDomains')}
              </div>
            ) : (
              filteredDomains.map((d) => (
                <label key={d.domain} className="domain-item">
                  <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <input
                      type="checkbox"
                      checked={selectedDomains.has(d.domain)}
                      onChange={() => toggleDomain(d.domain)}
                    />
                    <span className="mono">{d.domain}</span>
                  </span>
                  <span className="badge badge-default">{d.cookieCount}</span>
                </label>
              ))
            )}
          </div>
        </div>
      )}

      {sourceIsDefault && targetIsDefault && !sameEndpoint && (
        <div className="alert alert-info">
          <div>{t('transfer.bothDefaultAlert')}</div>
          {(tgtInfo.group || tgtInfo.tab) && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              style={{ marginTop: 6 }}
              disabled={busy}
              onClick={() => void handleEnableTargetAndTransfer()}
            >
              {t('transfer.enableAndCopyBtn')}
            </button>
          )}
        </div>
      )}

      {!sourceIsDefault && targetIsDefault && (
        <div className="alert alert-warn">
          <div style={{ fontWeight: 600, marginBottom: 4 }}>
            {t('transfer.warnDefaultTitle')}
          </div>
          <div>{t('transfer.warnDefaultDesc')}</div>
          <label
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              marginTop: 6,
              cursor: 'pointer',
              fontWeight: 500,
            }}
          >
            <input
              type="checkbox"
              checked={confirmDefault}
              onChange={(e) => setConfirmDefault(e.target.checked)}
            />
            {t('transfer.warnDefaultCheck')}
          </label>
        </div>
      )}

      <label
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          fontSize: 12,
          cursor: 'pointer',
        }}
      >
        <input
          type="checkbox"
          checked={includeLocalStorage}
          onChange={(e) => setIncludeLocalStorage(e.target.checked)}
        />
        {t('transfer.includeLsLabel')}
      </label>

      <label
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          fontSize: 12,
          cursor: 'pointer',
        }}
      >
        <input
          type="checkbox"
          checked={autoReload}
          onChange={(e) => setAutoReload(e.target.checked)}
        />
        {t('transfer.autoReloadLabel')}
      </label>

      {status && (
        <div
          className={`alert ${
            status.kind === 'success' ? 'alert-success' : 'alert-error'
          }`}
        >
          {status.text}
        </div>
      )}

      <button
        type="submit"
        className="btn btn-primary"
        disabled={
          busy ||
          sameEndpoint ||
          (sourceIsDefault && targetIsDefault) ||
          (targetIsDefault && !confirmDefault) ||
          (scopeMode === 'domains' && selectedDomains.size === 0)
        }
      >
        {busy ? t('transfer.submitBusy') : t('transfer.submitBtn')}
      </button>
    </form>
  );
};
