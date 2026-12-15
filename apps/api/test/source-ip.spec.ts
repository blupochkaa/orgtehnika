import { BadRequestException } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthConfig } from '../src/auth-config.js';
import { getSourceIp } from '../src/source-ip.js';

describe('source IP resolution', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('rejects invalid trusted proxies at startup', () => {
    vi.stubEnv('AUTH_TRUSTED_PROXIES', '*');
    expect(() => new AuthConfig()).toThrow('Invalid trusted proxy configuration');
  });

  it('ignores a forwarded header from an untrusted connection', () => {
    expect(getSourceIp('192.0.2.1', '198.51.100.1', ['192.0.2.2'])).toBe('192.0.2.1');
  });

  it('uses the first untrusted address from the right of a trusted proxy chain', () => {
    expect(getSourceIp(
      '192.0.2.1',
      '203.0.113.1, 198.51.100.2, 192.0.2.2',
      ['192.0.2.1', '192.0.2.2'],
    )).toBe('198.51.100.2');
  });

  it('normalizes IPv6 and IPv4-mapped IPv6 before matching or counting', () => {
    expect(getSourceIp('::ffff:192.0.2.1', undefined, [])).toBe('192.0.2.1');
    expect(getSourceIp('::ffff:c000:201', undefined, [])).toBe('192.0.2.1');
    expect(getSourceIp('2001:0DB8:0000:0000:0000:0000:0000:0001', undefined, []))
      .toBe('2001:db8::1');
    expect(getSourceIp('::ffff:192.0.2.1', '2001:DB8::1', ['192.0.2.1']))
      .toBe('2001:db8::1');
  });

  it('rejects absent or malformed forwarded chains from trusted proxies', () => {
    for (const header of [undefined, '', 'not-an-ip', '203.0.113.1,', '203.0.113.1, invalid']) {
      expect(() => getSourceIp('192.0.2.1', header, ['192.0.2.1']))
        .toThrow(BadRequestException);
    }
  });

  it('rejects chains with no untrusted source and invalid socket addresses', () => {
    expect(() => getSourceIp('192.0.2.1', '192.0.2.2', ['192.0.2.1', '192.0.2.2']))
      .toThrow(BadRequestException);
    expect(() => getSourceIp(undefined, undefined, [])).toThrow(BadRequestException);
    expect(() => getSourceIp('invalid', undefined, [])).toThrow(BadRequestException);
  });

  it('rejects wildcard or malformed trusted proxy configuration', () => {
    expect(() => getSourceIp('192.0.2.1', undefined, ['*']))
      .toThrow('Invalid trusted proxy configuration');
    expect(() => getSourceIp('192.0.2.1', undefined, ['not-an-ip']))
      .toThrow('Invalid trusted proxy configuration');
  });
});
