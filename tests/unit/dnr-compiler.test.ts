import { describe, expect, it } from 'vitest';
import { compileGroupDnrRules } from '../../src/background/dnr-compiler';
import { parseSetCookieHeader } from '../../src/shared/rfc6265';

describe('DNR Session Rule Compiler', () => {
  const NOW = 1_700_000_000_000;

  it('produces only base strip rule when cookie jar is empty (REQ-1 empty cookie start)', () => {
    const out = compileGroupDnrRules({
      baseStripRuleId: 1,
      startInjectRuleId: 1000,
      tabIds: [10, 11],
      cookies: [],
      nowMs: NOW,
    });

    expect(out.rules).toHaveLength(1);
    expect(out.rules[0].id).toBe(1);
    expect(out.rules[0].priority).toBe(10);
    expect(out.rules[0].condition.tabIds).toEqual([10, 11]);
    expect(out.rules[0].action.requestHeaders).toEqual([
      { header: 'cookie', operation: 'remove' },
    ]);
  });

  it('produces zero rules when tabIds is empty', () => {
    const out = compileGroupDnrRules({
      baseStripRuleId: 1,
      startInjectRuleId: 1000,
      tabIds: [],
      cookies: [
        parseSetCookieHeader('a=1; Path=/', 'https://example.com/', {
          nowMs: NOW,
        })!,
      ],
      nowMs: NOW,
    });
    expect(out.rules).toHaveLength(0);
  });

  it('merges parent domain and path prefix cookies with strictly higher priority on deeper paths', () => {
    const cParent = parseSetCookieHeader(
      'org=acme; Domain=example.com; Path=/',
      'https://app.example.com/',
      { nowMs: NOW }
    )!;
    const cHostRoot = parseSetCookieHeader(
      'sid=u1; Path=/; Secure',
      'https://app.example.com/',
      { nowMs: NOW + 10 }
    )!;
    const cHostAdmin = parseSetCookieHeader(
      'role=super; Path=/admin; Secure',
      'https://app.example.com/admin',
      { nowMs: NOW + 20 }
    )!;

    const out = compileGroupDnrRules({
      baseStripRuleId: 5,
      startInjectRuleId: 1000,
      tabIds: [42],
      cookies: [cParent, cHostRoot, cHostAdmin],
      nowMs: NOW + 100,
    });

    const httpsHostRoot = out.rules.find(
      (r) =>
        r.id !== 5 &&
        r.condition.urlFilter === '|https://app.example.com^' &&
        r.condition.domainType === 'firstParty'
    );
    const httpsHostAdmin = out.rules.find(
      (r) =>
        r.id !== 5 &&
        r.condition.regexFilter?.includes('app\\.example\\.com') &&
        r.condition.regexFilter?.includes('/admin') &&
        r.condition.domainType === 'firstParty'
    );
    const httpHostRoot = out.rules.find(
      (r) =>
        r.id !== 5 &&
        r.condition.urlFilter === '|http://app.example.com^' &&
        r.condition.domainType === 'firstParty'
    );

    expect(httpsHostRoot).toBeDefined();
    expect(httpsHostAdmin).toBeDefined();
    expect(httpHostRoot).toBeDefined();

    // Admin rule includes /admin cookie AND / cookies (org + sid), with higher priority
    expect(httpsHostAdmin!.action.requestHeaders![0].value).toBe(
      'role=super; org=acme; sid=u1'
    );
    expect(httpsHostRoot!.action.requestHeaders![0].value).toBe(
      'org=acme; sid=u1'
    );
    expect(httpsHostAdmin!.priority!).toBeGreaterThan(httpsHostRoot!.priority!);

    // Plain HTTP rule NEVER leaks Secure cookies (sid, role)
    expect(httpHostRoot!.action.requestHeaders![0].value).toBe('org=acme');
  });

  it('omits requestDomains for IP literal hosts (e.g. 127.0.0.1) and matches exact host+port', () => {
    const cIp = parseSetCookieHeader(
      'session=local123; Path=/',
      'http://127.0.0.1:4567/login',
      { nowMs: NOW }
    )!;

    const out = compileGroupDnrRules({
      baseStripRuleId: 2,
      startInjectRuleId: 1000,
      tabIds: [99],
      cookies: [cIp],
      nowMs: NOW + 10,
    });

    const httpRule = out.rules.find(
      (r) => r.condition.urlFilter === '|http://127.0.0.1^'
    );
    expect(httpRule).toBeDefined();
    expect(httpRule!.condition.requestDomains).toBeUndefined();
    expect(httpRule!.action.requestHeaders![0].value).toBe('session=local123');
  });

  it('enforces maxInjectRules budget by keeping most recently accessed domains', () => {
    const oldCookie = parseSetCookieHeader('a=1; Path=/', 'https://old.com/', {
      nowMs: NOW - 10_000,
    })!;
    const freshCookie = parseSetCookieHeader(
      'b=2; Path=/',
      'https://fresh.com/',
      { nowMs: NOW }
    )!;

    // Each non-secure domain now produces 4 rules (https main+sub, http main+sub), so budget=4 keeps only fresh.com
    const out = compileGroupDnrRules({
      baseStripRuleId: 1,
      startInjectRuleId: 1000,
      tabIds: [1],
      cookies: [oldCookie, freshCookie],
      maxInjectRules: 4,
      nowMs: NOW + 10,
    });

    expect(out.truncatedDomains).toBe(1);
    const domains = out.rules
      .filter((r) => r.id !== 1)
      .flatMap((r) => r.condition.requestDomains ?? []);
    expect(domains).toContain('fresh.com');
    expect(domains).not.toContain('old.com');
  });
});
