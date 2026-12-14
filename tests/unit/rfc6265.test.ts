import { describe, expect, it } from 'vitest';
import {
  domainMatches,
  formatCookieHeader,
  isCookieExpired,
  matchCookiesForUrl,
  parseSetCookieHeader,
  pathMatches,
} from '../../src/shared/rfc6265';

describe('RFC 6265 Cookie Parser & Matcher', () => {
  const NOW = 1_700_000_000_000;

  it('parses basic session cookie with default-path and hostOnly=true', () => {
    const c = parseSetCookieHeader(
      'sid=abc123; HttpOnly; Secure; SameSite=Lax',
      'https://app.example.com/dashboard/settings',
      { nowMs: NOW }
    );
    expect(c).not.toBeNull();
    expect(c!.name).toBe('sid');
    expect(c!.value).toBe('abc123');
    expect(c!.domain).toBe('app.example.com');
    expect(c!.hostOnly).toBe(true);
    expect(c!.path).toBe('/dashboard');
    expect(c!.httpOnly).toBe(true);
    expect(c!.secure).toBe(true);
    expect(c!.sameSite).toBe('lax');
    expect(c!.session).toBe(true);
  });

  it('gives Max-Age precedence over Expires and treats Max-Age=0 as expired', () => {
    const future = new Date(NOW + 86400_000).toUTCString();
    const expired = parseSetCookieHeader(
      `token=xyz; Expires=${future}; Max-Age=0; Path=/`,
      'https://example.com/',
      { nowMs: NOW }
    );
    expect(expired).not.toBeNull();
    expect(isCookieExpired(expired!, NOW)).toBe(true);

    const valid = parseSetCookieHeader(
      'token=xyz; Max-Age=3600; Path=/',
      'https://example.com/',
      { nowMs: NOW }
    );
    expect(valid).not.toBeNull();
    expect(valid!.session).toBe(false);
    expect(valid!.expirationDate).toBe(Math.floor(NOW / 1000) + 3600);
    expect(isCookieExpired(valid!, NOW)).toBe(false);
  });

  it('validates Domain attribute and rejects cross-domain spoofing', () => {
    const ok = parseSetCookieHeader(
      'a=1; Domain=example.com; Path=/',
      'https://sub.example.com/home',
      { nowMs: NOW }
    );
    expect(ok).not.toBeNull();
    expect(ok!.hostOnly).toBe(false);
    expect(ok!.domain).toBe('.example.com');

    const spoofed = parseSetCookieHeader(
      'a=1; Domain=other.com; Path=/',
      'https://sub.example.com/home',
      { nowMs: NOW }
    );
    expect(spoofed).toBeNull();
  });

  it('enforces __Host-, __Secure-, SameSite=None+Secure, and document.cookie HttpOnly rules', () => {
    // __Host- requires Secure, hostOnly, and Path=/
    expect(
      parseSetCookieHeader('__Host-s=1; Secure; Path=/', 'https://a.com/', {
        nowMs: NOW,
      })
    ).not.toBeNull();
    expect(
      parseSetCookieHeader(
        '__Host-s=1; Secure; Domain=a.com; Path=/',
        'https://a.com/',
        { nowMs: NOW }
      )
    ).toBeNull();
    expect(
      parseSetCookieHeader('__Host-s=1; Secure; Path=/app', 'https://a.com/', {
        nowMs: NOW,
      })
    ).toBeNull();

    // SameSite=None without Secure is rejected
    expect(
      parseSetCookieHeader('x=1; SameSite=None; Path=/', 'https://a.com/', {
        nowMs: NOW,
      })
    ).toBeNull();

    // JS cannot set HttpOnly cookie
    expect(
      parseSetCookieHeader('js=1; HttpOnly; Path=/', 'https://a.com/', {
        nowMs: NOW,
        fromDocumentJs: true,
      })
    ).toBeNull();
  });

  it('matches domains, paths, secure flag, sameSite, and sorts per RFC 6265 §5.4', () => {
    expect(domainMatches('sub.example.com', '.example.com', false)).toBe(true);
    expect(domainMatches('sub.example.com', 'example.com', true)).toBe(false);
    expect(domainMatches('notexample.com', '.example.com', false)).toBe(false);

    expect(pathMatches('/admin/users', '/admin')).toBe(true);
    expect(pathMatches('/administrator', '/admin')).toBe(false);
    expect(pathMatches('/admin', '/')).toBe(true);

    const cRoot = parseSetCookieHeader(
      'root=1; Domain=example.com; Path=/',
      'https://app.example.com/',
      { nowMs: NOW }
    )!;
    const cAdmin = parseSetCookieHeader(
      'admin=2; Path=/admin; Secure; HttpOnly',
      'https://app.example.com/admin',
      { nowMs: NOW + 100 }
    )!;
    const cThirdParty = parseSetCookieHeader(
      'tp=3; Path=/; Secure; SameSite=None',
      'https://app.example.com/',
      { nowMs: NOW + 200 }
    )!;

    // HTTPS first-party /admin/panel gets admin (longer path) before root & tp
    const httpsMatches = matchCookiesForUrl(
      [cRoot, cAdmin, cThirdParty],
      'https://app.example.com/admin/panel',
      { includeHttpOnly: true, isThirdParty: false, nowMs: NOW + 500 }
    );
    expect(formatCookieHeader(httpsMatches)).toBe('admin=2; root=1; tp=3');

    // HTTP excludes Secure cookies
    const httpMatches = matchCookiesForUrl(
      [cRoot, cAdmin, cThirdParty],
      'http://app.example.com/admin/panel',
      { includeHttpOnly: true, isThirdParty: false, nowMs: NOW + 500 }
    );
    expect(formatCookieHeader(httpMatches)).toBe('root=1');

    // JS view excludes HttpOnly
    const jsMatches = matchCookiesForUrl(
      [cRoot, cAdmin, cThirdParty],
      'https://app.example.com/admin/panel',
      { includeHttpOnly: false, isThirdParty: false, nowMs: NOW + 500 }
    );
    expect(formatCookieHeader(jsMatches)).toBe('root=1; tp=3');

    // Third-party only sends SameSite=None; Secure
    const tpMatches = matchCookiesForUrl(
      [cRoot, cAdmin, cThirdParty],
      'https://app.example.com/admin/panel',
      { includeHttpOnly: true, isThirdParty: true, nowMs: NOW + 500 }
    );
    expect(formatCookieHeader(tpMatches)).toBe('tp=3');
  });
});
