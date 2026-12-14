import type { SameSiteStatus, VirtualCookie } from './types';

const IPV4_REGEX = /^\d{1,3}(\.\d{1,3}){3}$/;

export function isIpAddress(host: string): boolean {
  const clean = host.trim().toLowerCase();
  if (IPV4_REGEX.test(clean)) return true;
  if (clean.includes(':')) return true; // IPv6 (with or without brackets)
  return false;
}

/**
 * Normalizes a domain key for bucket storage (lowercase, no leading/trailing dot).
 */
export function normalizeDomainKey(domain: string): string {
  return domain.trim().toLowerCase().replace(/^\.+/, '').replace(/\.+$/, '');
}

/**
 * Canonical cookie identity key per RFC 6265 (name + domain + path).
 */
export function getCookieIdentityKey(
  c: Pick<VirtualCookie, 'domain' | 'path' | 'name'>
): string {
  return `${c.domain.toLowerCase()}\0${c.path}\0${c.name}`;
}

/**
 * Computes RFC 6265 §5.1.4 default-path from a request URI path.
 */
export function getDefaultPath(uriPath: string): string {
  if (!uriPath || !uriPath.startsWith('/')) {
    return '/';
  }
  if (uriPath === '/') {
    return '/';
  }
  const lastSlash = uriPath.lastIndexOf('/');
  if (lastSlash <= 0) {
    return '/';
  }
  return uriPath.slice(0, lastSlash);
}

/**
 * RFC 6265 §5.1.3 domain-match.
 */
export function domainMatches(
  requestHost: string,
  cookieDomain: string,
  hostOnly: boolean
): boolean {
  const reqHost = requestHost.trim().toLowerCase().replace(/\.+$/, '');
  const cleanCookieDomain = normalizeDomainKey(cookieDomain);

  if (!reqHost || !cleanCookieDomain) return false;

  if (reqHost === cleanCookieDomain) {
    return true;
  }

  if (hostOnly || isIpAddress(reqHost)) {
    return false;
  }

  return reqHost.endsWith(`.${cleanCookieDomain}`);
}

/**
 * RFC 6265 §5.1.4 path-match.
 */
export function pathMatches(requestPath: string, cookiePath: string): boolean {
  const reqPath = requestPath || '/';
  const cPath = cookiePath || '/';

  if (reqPath === cPath) {
    return true;
  }

  if (reqPath.startsWith(cPath)) {
    if (cPath.endsWith('/')) {
      return true;
    }
    if (reqPath.charAt(cPath.length) === '/') {
      return true;
    }
  }

  return false;
}

export function isCookieExpired(
  cookie: Pick<VirtualCookie, 'session' | 'expirationDate'>,
  nowMs: number = Date.now()
): boolean {
  if (cookie.session || cookie.expirationDate === undefined) {
    return false;
  }
  return cookie.expirationDate * 1000 <= nowMs;
}

/**
 * Parses a Set-Cookie header or document.cookie assignment per RFC 6265.
 * Returns a VirtualCookie (which may already be expired if Max-Age <= 0 or Expires is in the past,
 * signaling callers to remove any existing cookie with the same identity key).
 */
export function parseSetCookieHeader(
  headerValue: string,
  requestUrl: string,
  options?: {
    nowMs?: number;
    fromDocumentJs?: boolean;
  }
): VirtualCookie | null {
  const nowMs = options?.nowMs ?? Date.now();
  const fromDocumentJs = options?.fromDocumentJs ?? false;

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(requestUrl);
  } catch {
    return null;
  }

  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return null;
  }

  const parts = headerValue.split(';');
  const firstPart = parts[0]?.trim() ?? '';
  if (!firstPart) return null;

  const eqIdx = firstPart.indexOf('=');
  let name: string;
  let value: string;
  if (eqIdx === -1) {
    // Nameless cookie is allowed by browsers when value is non-empty, but ignore empty
    name = '';
    value = firstPart;
  } else {
    name = firstPart.slice(0, eqIdx).trim();
    value = firstPart.slice(eqIdx + 1).trim();
  }

  if (!name && !value) return null;

  const requestHost = parsedUrl.hostname.toLowerCase();
  const isSecureOrigin = parsedUrl.protocol === 'https:' || requestHost === 'localhost' || requestHost === '127.0.0.1';

  let domainAttr: string | null = null;
  let pathAttr: string | null = null;
  let secure = false;
  let httpOnly = false;
  let sameSite: SameSiteStatus = 'unspecified';
  let maxAgeSec: number | null = null;
  let expiresSec: number | null = null;

  for (let i = 1; i < parts.length; i++) {
    const rawAttr = parts[i].trim();
    if (!rawAttr) continue;

    const attrEq = rawAttr.indexOf('=');
    const attrName = (attrEq === -1 ? rawAttr : rawAttr.slice(0, attrEq)).trim().toLowerCase();
    const attrVal = attrEq === -1 ? '' : rawAttr.slice(attrEq + 1).trim();

    switch (attrName) {
      case 'expires': {
        const parsedTime = Date.parse(attrVal);
        if (!Number.isNaN(parsedTime)) {
          expiresSec = Math.floor(parsedTime / 1000);
        }
        break;
      }
      case 'max-age': {
        if (/^-?\d+$/.test(attrVal)) {
          maxAgeSec = Number.parseInt(attrVal, 10);
        }
        break;
      }
      case 'domain': {
        const cleaned = normalizeDomainKey(attrVal);
        if (cleaned) {
          domainAttr = cleaned;
        }
        break;
      }
      case 'path': {
        if (attrVal.startsWith('/')) {
          pathAttr = attrVal;
        }
        break;
      }
      case 'secure': {
        secure = true;
        break;
      }
      case 'httponly': {
        httpOnly = true;
        break;
      }
      case 'samesite': {
        const lower = attrVal.toLowerCase();
        if (lower === 'strict') sameSite = 'strict';
        else if (lower === 'lax') sameSite = 'lax';
        else if (lower === 'none') sameSite = 'no_restriction';
        break;
      }
      default:
        break;
    }
  }

  // RFC 6265: JS (document.cookie) cannot set HttpOnly cookies
  if (fromDocumentJs && httpOnly) {
    return null;
  }

  // Validate Secure & SameSite=None rules
  if (sameSite === 'no_restriction' && !secure) {
    // Modern Chrome rejects SameSite=None without Secure
    return null;
  }
  if (secure && !isSecureOrigin) {
    return null;
  }

  // Domain validation
  let hostOnly = true;
  let finalDomain = requestHost;

  if (domainAttr !== null) {
    if (isIpAddress(requestHost)) {
      if (domainAttr !== requestHost) return null;
      hostOnly = true;
      finalDomain = requestHost;
    } else if (domainMatches(requestHost, domainAttr, false)) {
      hostOnly = false;
      finalDomain = `.${domainAttr}`;
    } else {
      // Request host does not match specified Domain attribute -> reject per RFC 6265
      return null;
    }
  }

  const finalPath = pathAttr ?? getDefaultPath(parsedUrl.pathname);

  // Cookie Prefixes validation (RFC 6265bis)
  if (name.startsWith('__Secure-')) {
    if (!secure || !isSecureOrigin) return null;
  }
  if (name.startsWith('__Host-')) {
    if (!secure || !isSecureOrigin || !hostOnly || finalPath !== '/') {
      return null;
    }
  }

  // Expiration calculation (Max-Age takes precedence over Expires)
  let session = true;
  let expirationDate: number | undefined;

  if (maxAgeSec !== null) {
    session = false;
    expirationDate = maxAgeSec <= 0 ? 0 : Math.floor(nowMs / 1000) + maxAgeSec;
  } else if (expiresSec !== null) {
    session = false;
    expirationDate = expiresSec;
  }

  return {
    name,
    value,
    domain: finalDomain,
    hostOnly,
    path: finalPath,
    secure,
    httpOnly: fromDocumentJs ? false : httpOnly,
    sameSite,
    session,
    expirationDate,
    creationTime: nowMs,
    lastAccessedTime: nowMs,
  };
}

/**
 * Matches cookies for a target URL according to RFC 6265 §5.4 ordering.
 */
export function matchCookiesForUrl(
  cookies: VirtualCookie[],
  url: string,
  options?: {
    includeHttpOnly?: boolean;
    isThirdParty?: boolean;
    nowMs?: number;
  }
): VirtualCookie[] {
  const includeHttpOnly = options?.includeHttpOnly ?? true;
  const isThirdParty = options?.isThirdParty ?? false;
  const nowMs = options?.nowMs ?? Date.now();

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch {
    return [];
  }

  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return [];
  }

  const host = parsedUrl.hostname.toLowerCase();
  const path = parsedUrl.pathname || '/';
  const isHttps = parsedUrl.protocol === 'https:';

  const matched = cookies.filter((cookie) => {
    if (isCookieExpired(cookie, nowMs)) return false;
    if (!includeHttpOnly && cookie.httpOnly) return false;
    if (cookie.secure && !isHttps) return false;
    if (!domainMatches(host, cookie.domain, cookie.hostOnly)) return false;
    if (!pathMatches(path, cookie.path)) return false;

    if (isThirdParty) {
      // Only SameSite=None cookies may be sent on third-party requests
      if (cookie.sameSite !== 'no_restriction') return false;
    }

    return true;
  });

  // RFC 6265 §5.4: longer path first, then earlier creationTime first
  matched.sort((a, b) => {
    if (b.path.length !== a.path.length) {
      return b.path.length - a.path.length;
    }
    return a.creationTime - b.creationTime;
  });

  return matched;
}

export function formatCookieHeader(cookies: VirtualCookie[]): string {
  return cookies
    .map((c) => (c.name ? `${c.name}=${c.value}` : c.value))
    .join('; ');
}

export function chromeCookieToVirtualCookie(
  c: chrome.cookies.Cookie,
  nowMs: number = Date.now()
): VirtualCookie {
  const normalizedDomain = c.hostOnly
    ? normalizeDomainKey(c.domain)
    : `.${normalizeDomainKey(c.domain)}`;

  return {
    name: c.name,
    value: c.value,
    domain: normalizedDomain,
    hostOnly: c.hostOnly,
    path: c.path || '/',
    secure: c.secure,
    httpOnly: c.httpOnly,
    sameSite: c.sameSite || 'unspecified',
    session: c.session,
    expirationDate: c.session ? undefined : c.expirationDate,
    creationTime: nowMs,
    lastAccessedTime: nowMs,
  };
}

export function buildUrlForCookie(c: Pick<VirtualCookie, 'domain' | 'path' | 'secure'>): string {
  const host = normalizeDomainKey(c.domain);
  const protocol = c.secure ? 'https:' : 'http:';
  const path = c.path.startsWith('/') ? c.path : `/${c.path}`;
  return `${protocol}//${host}${path}`;
}

export function virtualCookieToChromeSetDetails(
  c: VirtualCookie,
  storeId?: string
): chrome.cookies.SetDetails {
  const details: chrome.cookies.SetDetails = {
    url: buildUrlForCookie(c),
    name: c.name,
    value: c.value,
    path: c.path || '/',
    secure: c.secure,
    httpOnly: c.httpOnly,
    sameSite: c.sameSite,
  };

  if (!c.hostOnly) {
    details.domain = c.domain.startsWith('.') ? c.domain : `.${c.domain}`;
  }

  if (!c.session && c.expirationDate !== undefined) {
    details.expirationDate = c.expirationDate;
  }

  if (storeId) {
    details.storeId = storeId;
  }

  return details;
}
