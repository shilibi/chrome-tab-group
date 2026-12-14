import {
  ALL_DNR_RESOURCE_TYPES,
  DNR_LIMITS,
} from '../shared/constants';
import {
  domainMatches,
  formatCookieHeader,
  isCookieExpired,
  isIpAddress,
  normalizeDomainKey,
  pathMatches,
} from '../shared/rfc6265';
import type { VirtualCookie } from '../shared/types';

export interface CompileGroupDnrInput {
  profileId?: string;
  /** Optional single-tab visual badge metadata encoded into Server-Timing at t=0ms. */
  tabBadge?: {
    index: number;
    colorHex: string;
    showTitlePrefix: boolean;
    showFaviconBadge: boolean;
  } | null;
  baseStripRuleId: number;
  /** Optional allocator function returning the next available inject rule ID, or null if exhausted. */
  allocateInjectRuleId?: () => number | null;
  startInjectRuleId?: number;
  tabIds: number[];
  cookies: VirtualCookie[];
  maxInjectRules?: number;
  nowMs?: number;
}

export interface CompileGroupDnrOutput {
  rules: chrome.declarativeNetRequest.Rule[];
  baseStripRuleId: number;
  injectRuleIds: number[];
  nextInjectRuleId: number;
  truncatedDomains: number;
}

function getDomainLabelDepth(domain: string): number {
  return normalizeDomainKey(domain).split('.').filter(Boolean).length;
}

function getPathDepth(path: string): number {
  if (!path || path === '/') return 0;
  return path.split('/').filter(Boolean).length;
}

function escapeRegexLiteral(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function sortCookiesRfc6265(cookies: VirtualCookie[]): VirtualCookie[] {
  return [...cookies].sort((a, b) => {
    if (b.path.length !== a.path.length) {
      return b.path.length - a.path.length;
    }
    return a.creationTime - b.creationTime;
  });
}

const MODIFY_HEADERS_ACTION =
  'modifyHeaders' as unknown as chrome.declarativeNetRequest.RuleActionType;
const HEADER_OP_SET =
  'set' as unknown as chrome.declarativeNetRequest.HeaderOperation;
const HEADER_OP_REMOVE =
  'remove' as unknown as chrome.declarativeNetRequest.HeaderOperation;
const HEADER_OP_APPEND =
  'append' as unknown as chrome.declarativeNetRequest.HeaderOperation;

const MAX_SERVER_TIMING_COOKIE_BYTES = 3072;

/**
 * Sanitizes a Cookie header string to strictly valid HTTP header bytes (RFC 7230 VCHAR + SP/HTAB, 0x20-0x7E)
 * so Chrome's declarativeNetRequest.updateSessionRules NEVER rejects the whole rule batch
 * due to a non-ASCII or control character in a cookie value (e.g. unencoded Chinese characters).
 */
function sanitizeHttpHeaderValue(value: string): string {
  // Strip CR/LF/NUL/control chars and percent-encode any non-ASCII chars (> 0x7E)
  let out = '';
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0x20 && code <= 0x7e) {
      out += value[i];
    } else if (code > 0x7e) {
      out += encodeURIComponent(value[i]);
    }
  }
  return out;
}

function buildServerTimingCookieResponseHeaders(
  nonHttpOnlyCookies: VirtualCookie[],
  priority: number
): chrome.declarativeNetRequest.ModifyHeaderInfo[] | undefined {
  if (nonHttpOnlyCookies.length === 0) return undefined;
  const rawHeader = formatCookieHeader(nonHttpOnlyCookies);
  if (!rawHeader) return undefined;
  const encoded = encodeURIComponent(rawHeader);
  if (encoded.length > MAX_SERVER_TIMING_COOKIE_BYTES) return undefined;
  return [
    {
      header: 'server-timing',
      operation: HEADER_OP_APPEND,
      value: `tgci_c;dur=${priority};desc="${encoded}"`,
    },
  ];
}

const MAIN_FRAME_RESOURCE_TYPES: chrome.declarativeNetRequest.ResourceType[] = [
  'main_frame',
] as unknown as chrome.declarativeNetRequest.ResourceType[];

const SUB_RESOURCE_TYPES: chrome.declarativeNetRequest.ResourceType[] =
  ALL_DNR_RESOURCE_TYPES.filter((t) => (t as unknown as string) !== 'main_frame');

function buildInjectRuleCondition(params: {
  tabIds: number[];
  domainKey: string;
  hostOnly: boolean;
  path: string;
  isHttps: boolean;
  domainType?: 'firstParty' | 'thirdParty';
  resourceTypes?: chrome.declarativeNetRequest.ResourceType[];
}): chrome.declarativeNetRequest.RuleCondition {
  const {
    tabIds,
    domainKey,
    hostOnly,
    path,
    isHttps,
    domainType,
    resourceTypes = ALL_DNR_RESOURCE_TYPES,
  } = params;
  const scheme = isHttps ? 'https' : 'http';

  const condition: chrome.declarativeNetRequest.RuleCondition = {
    tabIds,
    resourceTypes,
  };

  if (domainType) {
    condition.domainType =
      domainType as unknown as chrome.declarativeNetRequest.DomainType;
  }

  // Scope via requestDomains for DNS domains (omit for IP literals since urlFilter/regexFilter pins them)
  if (!isIpAddress(domainKey)) {
    condition.requestDomains = [domainKey];
  }

  if (path === '/') {
    if (hostOnly) {
      // Exact host match on ANY port (standard or :PORT) without matching subdomains
      condition.urlFilter = `|${scheme}://${domainKey}^`;
    } else {
      // Matches domainKey and *.domainKey on ANY port, restricted to scheme
      condition.urlFilter = `|${scheme}://`;
    }
  } else {
    // Non-root path prefix matching (handles both standard port and custom :PORT accurately)
    const escapedDomain = escapeRegexLiteral(domainKey);
    const normalizedPath = path.endsWith('/') ? path.slice(0, -1) : path;
    const escapedPath = escapeRegexLiteral(normalizedPath);
    const hostPattern = hostOnly
      ? escapedDomain
      : `(?:[^/]+\\.)?${escapedDomain}`;
    condition.regexFilter = `^${scheme}://${hostPattern}(?::\\d+)?${escapedPath}(?:/|$|\\?)`;
  }

  return condition;
}

/**
 * Pure compiler: transforms an isolated tab group's VirtualCookie list into
 * an optimized, exact set of Chrome MV3 declarativeNetRequest Session Rules.
 *
 * Guarantees:
 * 1. Base strip rule (priority 10) removes native browser cookies for all group tabIds.
 * 2. Exact hostOnly vs subdomain (.example.com) precedence.
 * 3. Path prefix cookie merging with strictly increasing priority by path depth.
 * 4. Secure cookies are never emitted on plain HTTP rules.
 * 5. SameSite protection: thirdParty requests only receive SameSite=None cookies.
 * 6. Respects rule budget via LRU domain ordering when approaching Chrome's 5,000 rule limit.
 */
export function compileGroupDnrRules(
  input: CompileGroupDnrInput
): CompileGroupDnrOutput {
  const {
    profileId = 'isolated',
    tabBadge = null,
    baseStripRuleId,
    allocateInjectRuleId,
    startInjectRuleId = DNR_LIMITS.INJECT_RULE_MIN,
    tabIds,
    cookies,
    maxInjectRules = 2000,
    nowMs = Date.now(),
  } = input;

  let fallbackNextId = startInjectRuleId;
  const allocId =
    allocateInjectRuleId ??
    (() => {
      if (fallbackNextId > DNR_LIMITS.INJECT_RULE_MAX) return null;
      return fallbackNextId++;
    });

  if (tabIds.length === 0) {
    return {
      rules: [],
      baseStripRuleId,
      injectRuleIds: [],
      nextInjectRuleId: startInjectRuleId,
      truncatedDomains: 0,
    };
  }

  const rules: chrome.declarativeNetRequest.Rule[] = [];
  const injectRuleIds: number[] = [];

  // 1. Base strip rule: removes Chrome's native Cookie header on all requests from isolated tabs,
  //    and appends Server-Timing markers so MAIN/ISOLATED document_start hooks & tab badges activate at t=0ms.
  const safeProfileToken = profileId.replace(/[^a-zA-Z0-9_-]/g, '');
  const baseResponseHeaders: chrome.declarativeNetRequest.ModifyHeaderInfo[] = [
    {
      header: 'server-timing',
      operation: HEADER_OP_APPEND,
      value: `tgci;desc="${safeProfileToken}"`,
    },
  ];
  if (tabBadge) {
    const cleanHex = tabBadge.colorHex.replace(/[^a-fA-F0-9]/g, '') || '1a73e8';
    const flags = `${tabBadge.showTitlePrefix ? '1' : '0'}${
      tabBadge.showFaviconBadge ? '1' : '0'
    }`;
    baseResponseHeaders.push({
      header: 'server-timing',
      operation: HEADER_OP_APPEND,
      value: `tgci_b;dur=${tabBadge.index};desc="${cleanHex}_${flags}"`,
    });
  }

  rules.push({
    id: baseStripRuleId,
    priority: DNR_LIMITS.BASE_STRIP_PRIORITY,
    action: {
      type: MODIFY_HEADERS_ACTION,
      requestHeaders: [
        {
          header: 'cookie',
          operation: HEADER_OP_REMOVE,
        },
      ],
      responseHeaders: baseResponseHeaders,
    },
    condition: {
      tabIds: [...tabIds],
      resourceTypes: ALL_DNR_RESOURCE_TYPES,
    },
  });

  const activeCookies = cookies.filter((c) => !isCookieExpired(c, nowMs));
  if (activeCookies.length === 0) {
    return {
      rules,
      baseStripRuleId,
      injectRuleIds,
      nextInjectRuleId: startInjectRuleId,
      truncatedDomains: 0,
    };
  }

  // 2. Discover all (domainKey, hostOnly) targets and rank them by recency for budget protection
  interface TargetSpec {
    domainKey: string;
    hostOnly: boolean;
    lastAccessed: number;
  }

  const targetMap = new Map<string, TargetSpec>();
  for (const c of activeCookies) {
    const domainKey = normalizeDomainKey(c.domain);
    const effectiveHostOnly = c.hostOnly || isIpAddress(domainKey);
    const key = `${effectiveHostOnly ? 'H' : 'D'}:${domainKey}`;
    const existing = targetMap.get(key);
    if (!existing) {
      targetMap.set(key, {
        domainKey,
        hostOnly: effectiveHostOnly,
        lastAccessed: c.lastAccessedTime,
      });
    } else if (c.lastAccessedTime > existing.lastAccessed) {
      existing.lastAccessed = c.lastAccessedTime;
    }
  }

  // Sort targets by most recently accessed first so LRU truncation preserves active sites
  const targets = Array.from(targetMap.values()).sort(
    (a, b) => b.lastAccessed - a.lastAccessed
  );

  let truncatedDomains = 0;

  for (const target of targets) {
    // Collect ALL active cookies that apply to this target
    // - For hostOnly target H: include hostOnly cookies for H AND non-hostOnly cookies matching H
    // - For domain target D (!hostOnly): include only non-hostOnly cookies matching D
    const applicableCookies = activeCookies.filter((c) => {
      if (!target.hostOnly && c.hostOnly) return false;
      return domainMatches(target.domainKey, c.domain, c.hostOnly);
    });

    if (applicableCookies.length === 0) continue;

    // Collect all distinct paths from applicable cookies (always include '/' if any cookie has '/')
    const distinctPaths = Array.from(
      new Set(applicableCookies.map((c) => c.path || '/'))
    ).sort((a, b) => a.length - b.length);

    // Pre-build candidate rules for this target to check budget atomically per target
    const targetRules: chrome.declarativeNetRequest.Rule[] = [];
    const labelDepth = getDomainLabelDepth(target.domainKey);

    for (const path of distinctPaths) {
      const pathMatched = applicableCookies.filter((c) =>
        pathMatches(path, c.path || '/')
      );
      if (pathMatched.length === 0) continue;

      const pathDepth = getPathDepth(path);
      const basePriority =
        DNR_LIMITS.INJECT_BASE_PRIORITY +
        labelDepth * 100 +
        (target.hostOnly ? 50 : 0) +
        pathDepth * 10;

      // Evaluate HTTPS vs HTTP (Secure cookies only on HTTPS)
      const httpsFirstParty = sortCookiesRfc6265(pathMatched);
      const httpsThirdParty = sortCookiesRfc6265(
        pathMatched.filter((c) => c.sameSite === 'no_restriction' && c.secure)
      );

      const httpNonSecure = pathMatched.filter((c) => !c.secure);
      const httpFirstParty = sortCookiesRfc6265(httpNonSecure);
      // SameSite=None requires Secure in modern Chrome, so http third-party is empty unless unspecified?
      // Strictly: third-party HTTP never carries SameSite=None (requires Secure) or Lax/Strict.

      const httpsFirstHeader = sanitizeHttpHeaderValue(
        formatCookieHeader(httpsFirstParty)
      );
      const httpsThirdHeader = sanitizeHttpHeaderValue(
        formatCookieHeader(httpsThirdParty)
      );
      const httpFirstHeader = sanitizeHttpHeaderValue(
        formatCookieHeader(httpFirstParty)
      );

      // HTTPS rule(s)
      const httpsFirstJsCookies = httpsFirstParty.filter((c) => !c.httpOnly);
      const httpFirstJsCookies = httpFirstParty.filter((c) => !c.httpOnly);

      if (httpsFirstHeader) {
        if (httpsThirdHeader && httpsThirdHeader === httpsFirstHeader) {
          // Both first-party and third-party send identical header -> single rule (covers main_frame + sub-resources)
          const prio = basePriority + 4;
          const respHeaders = buildServerTimingCookieResponseHeaders(
            httpsFirstJsCookies,
            prio
          );
          targetRules.push({
            id: 0, // assigned below
            priority: prio,
            action: {
              type: MODIFY_HEADERS_ACTION,
              requestHeaders: [
                {
                  header: 'cookie',
                  operation: HEADER_OP_SET,
                  value: httpsFirstHeader,
                },
              ],
              ...(respHeaders ? { responseHeaders: respHeaders } : {}),
            },
            condition: buildInjectRuleCondition({
              tabIds: [...tabIds],
              domainKey: target.domainKey,
              hostOnly: target.hostOnly,
              path,
              isHttps: true,
              resourceTypes: ALL_DNR_RESOURCE_TYPES,
            }),
          });
        } else {
          // Top-level main_frame HTTPS rule (NO domainType because address-bar / reload main_frame has empty initiator!)
          const mainPrio = basePriority + 8;
          const mainRespHeaders = buildServerTimingCookieResponseHeaders(
            httpsFirstJsCookies,
            mainPrio
          );
          targetRules.push({
            id: 0,
            priority: mainPrio,
            action: {
              type: MODIFY_HEADERS_ACTION,
              requestHeaders: [
                {
                  header: 'cookie',
                  operation: HEADER_OP_SET,
                  value: httpsFirstHeader,
                },
              ],
              ...(mainRespHeaders ? { responseHeaders: mainRespHeaders } : {}),
            },
            condition: buildInjectRuleCondition({
              tabIds: [...tabIds],
              domainKey: target.domainKey,
              hostOnly: target.hostOnly,
              path,
              isHttps: true,
              resourceTypes: MAIN_FRAME_RESOURCE_TYPES,
            }),
          });

          // First-party sub-resource HTTPS rule (sub_frame, xmlhttprequest, script, etc.)
          const subPrio = basePriority + 6;
          const subRespHeaders = buildServerTimingCookieResponseHeaders(
            httpsFirstJsCookies,
            subPrio
          );
          targetRules.push({
            id: 0,
            priority: subPrio,
            action: {
              type: MODIFY_HEADERS_ACTION,
              requestHeaders: [
                {
                  header: 'cookie',
                  operation: HEADER_OP_SET,
                  value: httpsFirstHeader,
                },
              ],
              ...(subRespHeaders ? { responseHeaders: subRespHeaders } : {}),
            },
            condition: buildInjectRuleCondition({
              tabIds: [...tabIds],
              domainKey: target.domainKey,
              hostOnly: target.hostOnly,
              path,
              isHttps: true,
              domainType: 'firstParty',
              resourceTypes: SUB_RESOURCE_TYPES,
            }),
          });

          // Third-party sub-resource HTTPS rule (only SameSite=None; Secure cookies)
          if (httpsThirdHeader) {
            targetRules.push({
              id: 0,
              priority: basePriority + 4,
              action: {
                type: MODIFY_HEADERS_ACTION,
                requestHeaders: [
                  {
                    header: 'cookie',
                    operation: HEADER_OP_SET,
                    value: httpsThirdHeader,
                  },
                ],
              },
              condition: buildInjectRuleCondition({
                tabIds: [...tabIds],
                domainKey: target.domainKey,
                hostOnly: target.hostOnly,
                path,
                isHttps: true,
                domainType: 'thirdParty',
                resourceTypes: SUB_RESOURCE_TYPES,
              }),
            });
          }
        }
      }

      // HTTP rules (non-Secure cookies only): main_frame without domainType + firstParty sub-resources
      if (httpFirstHeader) {
        const mainHttpPrio = basePriority + 3;
        const mainHttpRespHeaders = buildServerTimingCookieResponseHeaders(
          httpFirstJsCookies,
          mainHttpPrio
        );
        targetRules.push({
          id: 0,
          priority: mainHttpPrio,
          action: {
            type: MODIFY_HEADERS_ACTION,
            requestHeaders: [
              {
                header: 'cookie',
                operation: HEADER_OP_SET,
                value: httpFirstHeader,
              },
            ],
            ...(mainHttpRespHeaders ? { responseHeaders: mainHttpRespHeaders } : {}),
          },
          condition: buildInjectRuleCondition({
            tabIds: [...tabIds],
            domainKey: target.domainKey,
            hostOnly: target.hostOnly,
            path,
            isHttps: false,
            resourceTypes: MAIN_FRAME_RESOURCE_TYPES,
          }),
        });

        const subHttpPrio = basePriority + 2;
        const subHttpRespHeaders = buildServerTimingCookieResponseHeaders(
          httpFirstJsCookies,
          subHttpPrio
        );
        targetRules.push({
          id: 0,
          priority: subHttpPrio,
          action: {
            type: MODIFY_HEADERS_ACTION,
            requestHeaders: [
              {
                header: 'cookie',
                operation: HEADER_OP_SET,
                value: httpFirstHeader,
              },
            ],
            ...(subHttpRespHeaders ? { responseHeaders: subHttpRespHeaders } : {}),
          },
          condition: buildInjectRuleCondition({
            tabIds: [...tabIds],
            domainKey: target.domainKey,
            hostOnly: target.hostOnly,
            path,
            isHttps: false,
            domainType: 'firstParty',
            resourceTypes: SUB_RESOURCE_TYPES,
          }),
        });
      }
    }

    // Check budget before committing this target's rules
    if (injectRuleIds.length + targetRules.length > maxInjectRules) {
      truncatedDomains++;
      continue;
    }

    let exhausted = false;
    const allocatedForTarget: chrome.declarativeNetRequest.Rule[] = [];
    for (const rule of targetRules) {
      const id = allocId();
      if (id === null) {
        exhausted = true;
        break;
      }
      rule.id = id;
      allocatedForTarget.push(rule);
    }

    if (exhausted) {
      truncatedDomains++;
      break;
    }

    for (const rule of allocatedForTarget) {
      injectRuleIds.push(rule.id);
      rules.push(rule);
    }
  }

  return {
    rules,
    baseStripRuleId,
    injectRuleIds,
    nextInjectRuleId: fallbackNextId,
    truncatedDomains,
  };
}
