import type { LanguageSetting, ResolvedLocale } from './types';

export const MESSAGES = {
  zh_CN: {
    // Common
    'common.loading': '加载中...',
    'common.loadingState': '正在加载状态...',
    'common.refresh': '刷新',
    'common.cancel': '取消',
    'common.create': '创建',
    'common.open': '打开',
    'common.clear': '清空',
    'common.delete': '删除',
    'common.deleteShort': '删',
    'common.inspect': '检视',
    'common.focus': '跳转',
    'common.overwriteTo': '覆盖到...',
    'common.selectAll': '全选',
    'common.browserPage': '浏览器内置页面',
    'common.browserPageShort': '浏览器页面',
    'common.defaultManager': '默认 Cookie 管理器',
    'common.defaultManagerShort': '默认管理器',
    'common.inheritedGroup': '继承标签组',
    'common.inheritedGroupFull': '当前继承所属标签组隔离',
    'common.windowLabel': '窗口 #{id}',
    'common.tabCount': '{count} 个标签页',
    'common.unnamedGroup': '未命名标签组 #{id}',
    'common.unnamedGroupShort': '未命名组 #{id}',
    'common.groupShort': '组 #{id}',
    'common.unnamedArchive': '未命名归档',
    'common.defaultGroupTitle': '独立 Cookie 组',
    'common.autoGroupTitle': '隔离组 #{index}',
    'common.autoTabTitle': '标签 #{index}',

    // Popup Header & Nav
    'popup.brandTitle': '标签 & 标签组 Cookie 隔离',
    'popup.quotaSummary': '单标签 {tabs} · 标签组 {groups} · 规则 {used}/{max}',
    'popup.openSidePanel': '打开管理台',
    'popup.tabSingle': '单标签 ({count})',
    'popup.tabGroups': '标签组 ({count})',
    'popup.tabTransfer': 'Cookie 覆盖',
    'popup.footerUngrouped': '未分组标签页：{count}',

    // Popup Single-Tab section
    'popup.activeTabLabel': '当前标签页',
    'popup.badgeIsolated': '#{index} 独立隔离',
    'popup.toggleTabDisableTip': '关闭本标签页独立隔离',
    'popup.toggleTabEnableTip':
      '开启本标签页空 Cookie & localStorage 独立隔离（带 Favicon 角标 + 标题前缀）',
    'popup.singleIsolatedEmpty': '单标签隔离 · 空 Cookie / LS',
    'popup.singleIsolatedStats': '单标签隔离 · {cookies} Cookie · {ls} LS',
    'popup.isolatedTabsHeading': '已开启独立隔离的标签页',
    'popup.newIsolatedTabBtn': '+ 新建独立隔离标签',
    'popup.newTabUrlPlaceholder':
      '可选初始网址（如：https://shop.jd.com/jdm/home）',
    'popup.noIsolatedTabsTitle': '暂无单标签独立隔离',
    'popup.noIsolatedTabsDescPrefix': '开启后会在标签栏显示 ',
    'popup.noIsolatedTabsDescBadge': 'Favicon 彩色角标',
    'popup.noIsolatedTabsDescMid': ' 与 ',
    'popup.noIsolatedTabsDescPrefixTag': '[#1] 标题前缀',
    'popup.noIsolatedTabsDescSuffix': '，不开管理台也能一眼区分。',
    'popup.clickToFocusTab': '点击切换到该标签页',

    // Popup Groups section
    'popup.groupsHint': '未开启隔离的组默认使用原生 Cookie',
    'popup.newGroupBtn': '+ 新建空 Cookie 组',
    'popup.newGroupTitlePlaceholder': '标签组名称（如：工作账号B）',
    'popup.newGroupUrlPlaceholder': '可选初始网址（如：https://example.com）',
    'popup.noGroupsTitle': '当前浏览器没有标签组',
    'popup.noGroupsDesc':
      '你可以直接在「单标签」页签开启单标签隔离，或点击上方「+ 新建空 Cookie 组」。',
    'popup.toggleGroupDisableTip': '关闭隔离并恢复默认 Cookie 管理器',
    'popup.toggleGroupEnableTip': '开启空 Cookie 隔离',
    'popup.groupIsolatedEmpty': '已隔离 · 空 Cookie / LS',
    'popup.groupIsolatedStats': '已隔离 · {cookies} Cookie · {ls} LS',

    // Side Panel
    'side.brandTitle': 'Tab Group Cookie 管理台',
    'side.quotaSummary': '单标签 {tabs} · 标签组 {groups} · DNR {used}/{max}',
    'side.navTabs': '单标签',
    'side.navGroups': '标签组',
    'side.navTransfer': '覆盖',
    'side.navInspector': '检视器',
    'side.navSettings': '设置',
    'side.activeTabHeading': '当前激活标签页',
    'side.activeTabIsolatedStats': '独立隔离 · {cookies} Cookie · {ls} LS',
    'side.createTabTitle':
      '新建「单标签空 Cookie」页（Favicon 角标 + [#N] 标题前缀）',
    'side.createBtn': '+ 新建',
    'side.emptyTabsDesc':
      '当前暂无独立隔离的单个标签页。开启单标签隔离后会自动给该标签加上彩色 Favicon 角标与 [#N] 标题前缀。',
    'side.createGroupTitle': '快速新建「空 Cookie 隔离」标签组',
    'side.createGroupTitlePlaceholder': '标签组名称（如：测试账号 2）',
    'side.createGroupUrlPlaceholder': '可选初始网址（如：https://github.com）',
    'side.emptyGroupsDesc':
      '当前暂无 Chrome 标签组。未分组标签页可直接在「单标签」页签开启独立隔离。',
    'side.archivedHeading': '最近归档的隔离档案（24h 内可恢复）',
    'side.restoreToGroupPlaceholder': '恢复到组...',
    'side.inspectorSelectPlaceholder': '选择已隔离的标签页或标签组...',
    'side.inspectorTabOption':
      '[标签 #{index}] {title} ({cookies} Cookie · {ls} LS)',
    'side.inspectorGroupOption':
      '[标签组] {title} ({cookies} Cookie · {ls} LS)',
    'side.inspectorCookiesBtn': 'Cookies ({count})',
    'side.inspectorLsBtn': 'localStorage ({count})',
    'side.inspectorFilterCookies': '按域名 / 名称 / 值过滤...',
    'side.inspectorFilterLs': '按 Origin / Key / Value 过滤...',
    'side.exportBtn': '导出',
    'side.importBtn': '导入',
    'side.importPlaceholder': '粘贴导出的 VirtualCookie JSON 数组...',
    'side.importHint': '导入将合并到当前会话',
    'side.importConfirmBtn': '确认导入',
    'side.emptyCookies': '当前会话为空 Cookie',
    'side.emptyLs': '当前会话为空 localStorage',
    'side.colNameDomain': '名称 / 域名',
    'side.colKeyOrigin': '键名 / Origin',
    'side.colValue': '值',
    'side.colFlags': '属性',

    // Side Panel Notices
    'side.noticeTabEnabled': '已为该标签页开启独立隔离（#{index}）。',
    'side.noticeTabDisabled': '已关闭该标签页独立隔离，已恢复默认/所属组行为。',
    'side.noticeTabCleared': '已清空该独立标签页 {count} 条隔离数据。',
    'side.noticeTabCreated': '已打开独立空 Cookie 标签页（#{index}）。',
    'side.noticeGroupEnabled': '已为该标签组开启空 Cookie 隔离。',
    'side.noticeGroupDisabled':
      '已关闭隔离，该标签组已恢复使用 Chrome 原生 Cookie 管理器。',
    'side.noticeGroupCleared': '已清空该标签组内 {count} 条隔离数据。',
    'side.noticeGroupCreated': '已创建并开启空 Cookie 隔离标签组。',
    'side.noticeArchivedRestored': '已将归档的隔离档案恢复到目标标签组。',
    'side.noticeExportSuccess': '已复制 {count} 条 Cookie JSON 到剪贴板。',
    'side.noticeExportFail': '复制失败，请手动导出。',
    'side.noticeImportInvalid': 'JSON 必须是 Cookie 数组',
    'side.noticeImportSuccess': '已导入 {count} 条 Cookie。',
    'side.confirmResetAll':
      '确认清空全部隔离标签与标签组配置及虚拟数据？Chrome 原生默认 Cookie 不受影响。',
    'side.noticeResetDone': '已重置全部扩展隔离数据。',

    // Settings
    'settings.languageHeading': '界面语言 / Language',
    'settings.languageLabel': '显示语言',
    'settings.languageAuto': '跟随浏览器语言（自动）',
    'settings.languageZh': '简体中文',
    'settings.languageEn': 'English',
    'settings.singleTabHeading': '单标签视觉与继承设置',
    'settings.showTabTitlePrefix': '单标签隔离显示标题前缀（如 [#1]）',
    'settings.showTabFaviconBadge': '单标签隔离显示 Favicon 彩色角标',
    'settings.inheritTabIsolationOnChildTab':
      '从独立隔离标签页打开的新链接自动继承同一隔离会话',
    'settings.generalHeading': '通用行为设置',
    'settings.autoReloadOnEnableIsolation': '开启空 Cookie 隔离时自动刷新页面',
    'settings.autoReloadOnDisableIsolation':
      '关闭隔离恢复默认时自动刷新页面',
    'settings.autoReloadOnTabMovedIn': '将已有标签页拖入隔离组时自动刷新',
    'settings.archiveOnGroupClose': '关闭隔离标签/组时保留归档快照 24 小时',
    'settings.clearSessionCookiesOnStartup':
      '浏览器重启时清除会话级（Session）隔离 Cookie',
    'settings.resetHeading': '重置扩展数据',
    'settings.resetDesc':
      '关闭所有单标签与标签组隔离状态并清空扩展内保存的所有虚拟数据（不会修改 Chrome 原生默认 Cookie）。',
    'settings.resetBtn': '重置全部隔离数据',

    // TransferPanel
    'transfer.sourceLabel': '源（复制会话来源）',
    'transfer.targetLabel': '目标（被覆盖的目标标签页或标签组）',
    'transfer.defaultOptionSource': 'Chrome 默认 Cookie 管理器（共 {count} 条）',
    'transfer.defaultOptionTarget':
      'Chrome 默认 Cookie 管理器（高危：影响所有未隔离标签页）',
    'transfer.optgroupTabs': '单标签页',
    'transfer.optgroupGroups': 'Chrome 标签组',
    'transfer.tabIsoOption':
      '[标签 #{index}] {title} ({cookies} Cookie / {ls} LS)',
    'transfer.tabNonIsoOption': '[当前标签] {title} ({mode})',
    'transfer.groupOption': '[标签组] {name} ({suffix})',
    'transfer.groupIsoSuffix': '已隔离 · {cookies} Cookie / {ls} LS',
    'transfer.scopeLabel': '覆盖范围',
    'transfer.scopeAll': '全量覆盖（源会话所有域名 Cookie）',
    'transfer.scopeOpenTabs': '仅覆盖源当前打开标签页的域名',
    'transfer.scopeDomains': '自定义勾选域名（共 {count} 个域名可选）',
    'transfer.searchDomainPlaceholder': '搜索域名...',
    'transfer.noDomains': '暂无可覆盖的域名 Cookie',
    'transfer.bothDefaultAlert':
      '源与目标当前均使用 Chrome 默认 Cookie 管理器（共享同一份 Cookie）。',
    'transfer.enableAndCopyBtn': '一键开启目标隔离并复制默认 Cookie',
    'transfer.warnDefaultTitle': '即将写入 Chrome 原生默认 Cookie 管理器',
    'transfer.warnDefaultDesc':
      '该操作会覆盖 Chrome 默认浏览器中对应域名的 Cookie，影响所有未隔离标签页。',
    'transfer.warnDefaultCheck': '我已了解风险，确认覆盖默认 Cookie',
    'transfer.includeLsLabel': '同时覆盖 localStorage 数据',
    'transfer.autoReloadLabel': '覆盖完成后自动刷新目标标签页',
    'transfer.submitBusy': '正在覆盖...',
    'transfer.submitBtn': '执行会话覆盖',
    'transfer.successMsg':
      '覆盖完成：写入 {cookies} 条 Cookie{lsPart}（涉及 {domains} 个域名，清理旧项 {removed} 条{reloadPart}）。',
    'transfer.successLsPart': '、{count} 条 localStorage',
    'transfer.successReloadPart': '，已刷新 {count} 个标签页',

    // Context Menus
    'menu.root': 'Cookie 隔离',
    'menu.actionNewTab': '新建隔离标签页',
    'menu.actionNewGroup': '新建隔离标签组',
    'menu.openSidePanel': '打开管理台',
    'menu.linkOpenTab': '在新建隔离标签页中打开链接',
    'menu.linkOpenGroup': '在新建隔离标签组中打开链接',
    'menu.newTab': '新建隔离标签页',
    'menu.newTabCurrentUrl': '用当前网址新建隔离标签页',
    'menu.newGroup': '新建隔离标签组',
    'menu.subCurrentTab': '当前标签页',
    'menu.enableTab': '开启独立隔离',
    'menu.disableTab': '关闭独立隔离',
    'menu.clearTab': '清空会话数据',
    'menu.subCurrentGroup': '当前标签组',
    'menu.enableGroup': '开启标签组隔离',
    'menu.disableGroup': '关闭标签组隔离',
    'menu.clearGroup': '清空标签组数据',
    'menu.subTransfer': '会话覆盖',
    'menu.overwriteTo': '覆盖当前会话到...',
    'menu.importFrom': '从其他会话导入到当前...',
    'menu.importFromDefault': 'Chrome 默认会话（当前域名）',
    'menu.itemTabLabel': '标签 #{index} · {title}',
    'menu.itemGroupLabel': '标签组 · {title}{suffix}',
    'menu.itemGroupDefaultSuffix': '（默认）',
    'menu.noOverwriteTargets': '暂无其他已隔离会话',

    // Engine & Transfer Errors
    'err.maxSessions': '已达到隔离会话数量上限（999 个）。',
    'err.tabNotIsolated': '该标签页未开启隔离。',
    'err.groupNotIsolated': '该标签组未开启隔离。',
    'err.createTabFailed': '创建标签页失败',
    'err.enableBeforeImport': '请先开启隔离后再导入。',
    'err.sameEndpoint': '源与目标相同，无需覆盖。',
    'err.sameProfile': '源与目标当前共享同一份隔离会话，无需覆盖。',
    'err.bothDefault':
      '源与目标当前均使用 Chrome 默认 Cookie 管理器，共享同一份 Cookie。请先为目标开启隔离后再执行覆盖。',
    'err.selectDomain': '请至少选择一个要覆盖的域名。',
    'err.confirmOverwriteDefault':
      '覆盖到 Chrome 默认 Cookie 管理器会影响所有未隔离标签页，需要二次确认。',
  },

  en: {
    // Common
    'common.loading': 'Loading...',
    'common.loadingState': 'Loading status...',
    'common.refresh': 'Refresh',
    'common.cancel': 'Cancel',
    'common.create': 'Create',
    'common.open': 'Open',
    'common.clear': 'Clear',
    'common.delete': 'Delete',
    'common.deleteShort': 'Del',
    'common.inspect': 'Inspect',
    'common.focus': 'Focus',
    'common.overwriteTo': 'Copy to...',
    'common.selectAll': 'Select all',
    'common.browserPage': 'Browser internal page',
    'common.browserPageShort': 'Browser page',
    'common.defaultManager': 'Default Cookie Manager',
    'common.defaultManagerShort': 'Default',
    'common.inheritedGroup': 'Inherited from group',
    'common.inheritedGroupFull': 'Inheriting parent Tab Group isolation',
    'common.windowLabel': 'Window #{id}',
    'common.tabCount': '{count} tabs',
    'common.unnamedGroup': 'Untitled Group #{id}',
    'common.unnamedGroupShort': 'Untitled #{id}',
    'common.groupShort': 'Group #{id}',
    'common.unnamedArchive': 'Untitled Archive',
    'common.defaultGroupTitle': 'Isolated Group',
    'common.autoGroupTitle': 'Isolated #{index}',
    'common.autoTabTitle': 'Tab #{index}',

    // Popup Header & Nav
    'popup.brandTitle': 'Tab & Group Cookie Isolator',
    'popup.quotaSummary': 'Tabs {tabs} · Groups {groups} · Rules {used}/{max}',
    'popup.openSidePanel': 'Side Panel',
    'popup.tabSingle': 'Tabs ({count})',
    'popup.tabGroups': 'Groups ({count})',
    'popup.tabTransfer': 'Overwrite',
    'popup.footerUngrouped': 'Ungrouped tabs: {count}',

    // Popup Single-Tab section
    'popup.activeTabLabel': 'Current Tab',
    'popup.badgeIsolated': '#{index} Isolated',
    'popup.toggleTabDisableTip': 'Disable single-tab isolation',
    'popup.toggleTabEnableTip':
      'Enable empty Cookie & localStorage isolation for this tab (with Favicon badge + title prefix)',
    'popup.singleIsolatedEmpty': 'Tab Isolated · Empty Cookie / LS',
    'popup.singleIsolatedStats': 'Tab Isolated · {cookies} Cookies · {ls} LS',
    'popup.isolatedTabsHeading': 'Isolated Single Tabs',
    'popup.newIsolatedTabBtn': '+ New Isolated Tab',
    'popup.newTabUrlPlaceholder':
      'Optional URL (e.g. https://example.com)',
    'popup.noIsolatedTabsTitle': 'No isolated tabs yet',
    'popup.noIsolatedTabsDescPrefix': 'Shows a colored ',
    'popup.noIsolatedTabsDescBadge': 'Favicon badge',
    'popup.noIsolatedTabsDescMid': ' and ',
    'popup.noIsolatedTabsDescPrefixTag': '[#1] title prefix',
    'popup.noIsolatedTabsDescSuffix':
      ' right in your tab bar so you can tell accounts apart at a glance.',
    'popup.clickToFocusTab': 'Click to switch to this tab',

    // Popup Groups section
    'popup.groupsHint': 'Unconfigured groups use native Chrome cookies',
    'popup.newGroupBtn': '+ New Isolated Group',
    'popup.newGroupTitlePlaceholder': 'Group name (e.g. Work Account B)',
    'popup.newGroupUrlPlaceholder': 'Optional URL (e.g. https://example.com)',
    'popup.noGroupsTitle': 'No Chrome Tab Groups',
    'popup.noGroupsDesc':
      'Use the "Tabs" tab to isolate a single tab, or click "+ New Isolated Group" above.',
    'popup.toggleGroupDisableTip':
      'Disable isolation and restore Chrome default cookies',
    'popup.toggleGroupEnableTip': 'Enable empty Cookie isolation',
    'popup.groupIsolatedEmpty': 'Isolated · Empty Cookie / LS',
    'popup.groupIsolatedStats': 'Isolated · {cookies} Cookies · {ls} LS',

    // Side Panel
    'side.brandTitle': 'Cookie Isolator Console',
    'side.quotaSummary': 'Tabs {tabs} · Groups {groups} · DNR {used}/{max}',
    'side.navTabs': 'Tabs',
    'side.navGroups': 'Groups',
    'side.navTransfer': 'Overwrite',
    'side.navInspector': 'Inspector',
    'side.navSettings': 'Settings',
    'side.activeTabHeading': 'Active Tab',
    'side.activeTabIsolatedStats': 'Isolated · {cookies} Cookies · {ls} LS',
    'side.createTabTitle':
      'Open New Isolated Tab (Favicon badge + [#N] title prefix)',
    'side.createBtn': '+ New',
    'side.emptyTabsDesc':
      'No single-tab isolated sessions yet. Enabling isolation adds a colored Favicon badge and [#N] title prefix to the tab.',
    'side.createGroupTitle': 'Quick Create Isolated Tab Group',
    'side.createGroupTitlePlaceholder': 'Group name (e.g. Test Account 2)',
    'side.createGroupUrlPlaceholder':
      'Optional URL (e.g. https://github.com)',
    'side.emptyGroupsDesc':
      'No Chrome Tab Groups yet. You can isolate individual tabs in the "Tabs" tab or create a group above.',
    'side.archivedHeading': 'Archived Snapshots (restorable within 24h)',
    'side.restoreToGroupPlaceholder': 'Restore to group...',
    'side.inspectorSelectPlaceholder': 'Select an isolated tab or group...',
    'side.inspectorTabOption':
      '[Tab #{index}] {title} ({cookies} Cookies · {ls} LS)',
    'side.inspectorGroupOption':
      '[Group] {title} ({cookies} Cookies · {ls} LS)',
    'side.inspectorCookiesBtn': 'Cookies ({count})',
    'side.inspectorLsBtn': 'localStorage ({count})',
    'side.inspectorFilterCookies': 'Filter by domain / name / value...',
    'side.inspectorFilterLs': 'Filter by origin / key / value...',
    'side.exportBtn': 'Export',
    'side.importBtn': 'Import',
    'side.importPlaceholder': 'Paste exported VirtualCookie JSON array...',
    'side.importHint': 'Imported cookies will merge into this session',
    'side.importConfirmBtn': 'Confirm Import',
    'side.emptyCookies': 'No cookies in this session',
    'side.emptyLs': 'No localStorage entries in this session',
    'side.colNameDomain': 'Name / Domain',
    'side.colKeyOrigin': 'Key / Origin',
    'side.colValue': 'Value',
    'side.colFlags': 'Flags',

    // Side Panel Notices
    'side.noticeTabEnabled': 'Enabled single-tab isolation (#{index}).',
    'side.noticeTabDisabled':
      'Disabled single-tab isolation and restored default/group behavior.',
    'side.noticeTabCleared': 'Cleared {count} isolated items from this tab.',
    'side.noticeTabCreated': 'Opened new isolated tab (#{index}).',
    'side.noticeGroupEnabled': 'Enabled empty Cookie isolation for this group.',
    'side.noticeGroupDisabled':
      'Disabled isolation; this group now uses Chrome default cookies.',
    'side.noticeGroupCleared': 'Cleared {count} isolated items from this group.',
    'side.noticeGroupCreated': 'Created and isolated new Tab Group.',
    'side.noticeArchivedRestored':
      'Restored archived profile into target Tab Group.',
    'side.noticeExportSuccess': 'Copied {count} cookies as JSON to clipboard.',
    'side.noticeExportFail': 'Failed to copy to clipboard.',
    'side.noticeImportInvalid': 'JSON must be an array of cookies',
    'side.noticeImportSuccess': 'Imported {count} cookies.',
    'side.confirmResetAll':
      'Reset all isolated tabs, groups, and virtual session data? Native Chrome cookies will NOT be affected.',
    'side.noticeResetDone': 'Reset all extension isolation data.',

    // Settings
    'settings.languageHeading': 'Language / 界面语言',
    'settings.languageLabel': 'Display Language',
    'settings.languageAuto': 'Follow Browser (Auto)',
    'settings.languageZh': '简体中文',
    'settings.languageEn': 'English',
    'settings.singleTabHeading': 'Single-Tab Visuals & Inheritance',
    'settings.showTabTitlePrefix':
      'Show title prefix on isolated tabs (e.g. [#1])',
    'settings.showTabFaviconBadge':
      'Show colored Favicon badge on isolated tabs',
    'settings.inheritTabIsolationOnChildTab':
      'Inherit isolation on new links/popups opened from an isolated tab',
    'settings.generalHeading': 'General Behavior',
    'settings.autoReloadOnEnableIsolation':
      'Auto-reload page when enabling isolation',
    'settings.autoReloadOnDisableIsolation':
      'Auto-reload page when disabling isolation',
    'settings.autoReloadOnTabMovedIn':
      'Auto-reload tab when dragged into an isolated group',
    'settings.archiveOnGroupClose':
      'Keep 24-hour archive snapshot when closing isolated tab/group',
    'settings.clearSessionCookiesOnStartup':
      'Clear session-only isolated cookies on browser restart',
    'settings.resetHeading': 'Reset Extension Data',
    'settings.resetDesc':
      'Disable all tab and group isolation and wipe virtual session data stored by this extension (native Chrome cookies remain untouched).',
    'settings.resetBtn': 'Reset All Isolation Data',

    // TransferPanel
    'transfer.sourceLabel': 'Source (copy session from)',
    'transfer.targetLabel': 'Target (overwrite tab or group)',
    'transfer.defaultOptionSource':
      'Chrome Default Cookie Manager ({count} cookies)',
    'transfer.defaultOptionTarget':
      'Chrome Default Cookie Manager (Danger: affects all non-isolated tabs)',
    'transfer.optgroupTabs': 'Single Tabs',
    'transfer.optgroupGroups': 'Chrome Tab Groups',
    'transfer.tabIsoOption':
      '[Tab #{index}] {title} ({cookies} Cookies / {ls} LS)',
    'transfer.tabNonIsoOption': '[Current Tab] {title} ({mode})',
    'transfer.groupOption': '[Group] {name} ({suffix})',
    'transfer.groupIsoSuffix': 'Isolated · {cookies} Cookies / {ls} LS',
    'transfer.scopeLabel': 'Overwrite Scope',
    'transfer.scopeAll': 'All domains in source session',
    'transfer.scopeOpenTabs': 'Only domains currently open in source',
    'transfer.scopeDomains': 'Select specific domains ({count} available)',
    'transfer.searchDomainPlaceholder': 'Search domains...',
    'transfer.noDomains': 'No domains with cookies available',
    'transfer.bothDefaultAlert':
      'Both source and target currently use Chrome Default Cookie Manager (they already share cookies).',
    'transfer.enableAndCopyBtn': 'Isolate Target & Copy Default Cookies',
    'transfer.warnDefaultTitle':
      'Writing to Chrome Native Default Cookie Manager',
    'transfer.warnDefaultDesc':
      'This overwrites matching domain cookies in Chrome default storage and affects all non-isolated tabs.',
    'transfer.warnDefaultCheck':
      'I understand the risk and confirm overwriting default cookies',
    'transfer.includeLsLabel': 'Also overwrite localStorage data',
    'transfer.autoReloadLabel': 'Auto-reload target tabs after overwrite',
    'transfer.submitBusy': 'Overwriting...',
    'transfer.submitBtn': 'Overwrite Session',
    'transfer.successMsg':
      'Overwrite complete: copied {cookies} cookies{lsPart} across {domains} domains (removed {removed} old items{reloadPart}).',
    'transfer.successLsPart': ' & {count} localStorage entries',
    'transfer.successReloadPart': ', reloaded {count} tabs',

    // Context Menus
    'menu.root': 'Cookie Isolator',
    'menu.actionNewTab': 'New Isolated Tab',
    'menu.actionNewGroup': 'New Isolated Tab Group',
    'menu.openSidePanel': 'Open Console',
    'menu.linkOpenTab': 'Open Link in New Isolated Tab',
    'menu.linkOpenGroup': 'Open Link in New Isolated Group',
    'menu.newTab': 'New Isolated Tab',
    'menu.newTabCurrentUrl': 'Duplicate URL in New Isolated Tab',
    'menu.newGroup': 'New Isolated Tab Group',
    'menu.subCurrentTab': 'Current Tab',
    'menu.enableTab': 'Enable Tab Isolation',
    'menu.disableTab': 'Disable Tab Isolation',
    'menu.clearTab': 'Clear Session Data',
    'menu.subCurrentGroup': 'Current Tab Group',
    'menu.enableGroup': 'Enable Group Isolation',
    'menu.disableGroup': 'Disable Group Isolation',
    'menu.clearGroup': 'Clear Group Data',
    'menu.subTransfer': 'Overwrite Session',
    'menu.overwriteTo': 'Copy Current Session to...',
    'menu.importFrom': 'Import Session into Current...',
    'menu.importFromDefault': 'Chrome Default Session (open domains)',
    'menu.itemTabLabel': 'Tab #{index} · {title}',
    'menu.itemGroupLabel': 'Group · {title}{suffix}',
    'menu.itemGroupDefaultSuffix': ' (Default)',
    'menu.noOverwriteTargets': 'No other isolated sessions',

    // Engine & Transfer Errors
    'err.maxSessions': 'Reached maximum isolated session limit (999).',
    'err.tabNotIsolated': 'This tab is not isolated.',
    'err.groupNotIsolated': 'This tab group is not isolated.',
    'err.createTabFailed': 'Failed to create tab.',
    'err.enableBeforeImport': 'Please enable isolation before importing.',
    'err.sameEndpoint': 'Source and target are the same.',
    'err.sameProfile': 'Source and target already share the same isolated session.',
    'err.bothDefault':
      'Both source and target use Chrome Default Cookie Manager. Please isolate the target first.',
    'err.selectDomain': 'Please select at least one domain to overwrite.',
    'err.confirmOverwriteDefault':
      'Overwriting Chrome Default Cookie Manager affects all non-isolated tabs and requires explicit confirmation.',
  },
} as const;

export type MessageKey = keyof typeof MESSAGES.zh_CN;
export type TranslateFn = (
  key: MessageKey,
  params?: Record<string, string | number>
) => string;

export function detectBrowserLocale(): ResolvedLocale {
  let raw = '';
  try {
    if (
      typeof chrome !== 'undefined' &&
      chrome.i18n &&
      typeof chrome.i18n.getUILanguage === 'function'
    ) {
      raw = chrome.i18n.getUILanguage() || '';
    }
  } catch {
    // ignore
  }
  if (!raw && typeof navigator !== 'undefined' && navigator.language) {
    raw = navigator.language;
  }
  return raw.toLowerCase().startsWith('zh') ? 'zh_CN' : 'en';
}

export function resolveLocale(setting?: LanguageSetting): ResolvedLocale {
  if (setting === 'zh_CN' || setting === 'en') {
    return setting;
  }
  return detectBrowserLocale();
}

export function translate(
  locale: ResolvedLocale,
  key: MessageKey,
  params?: Record<string, string | number>
): string {
  const dict = MESSAGES[locale] ?? MESSAGES.en;
  let text: string = dict[key] ?? MESSAGES.en[key] ?? key;
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      text = text.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v));
    }
  }
  return text;
}

export function createTranslator(setting?: LanguageSetting): TranslateFn {
  const locale = resolveLocale(setting);
  return (key, params) => translate(locale, key, params);
}
