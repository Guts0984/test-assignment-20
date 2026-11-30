import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createTrustedProxies, ipBucket, normalizeIp, resolveClientIp } from './client-ip';

const proxies = createTrustedProxies(['127.0.0.1/32', '10.0.0.0/8']);
const resolve = (socketAddress: string, forwardedFor?: string) => resolveClientIp({ socketAddress, forwardedFor }, proxies);

describe('client ip', () => {
  it('a direct connection ignores forwarding headers entirely', () => {
    expect(resolve('203.0.113.9', '1.2.3.4')).toBe('203.0.113.9');
    expect(resolve('203.0.113.9', '10.0.0.1, 1.2.3.4')).toBe('203.0.113.9');
  });

  it('a trusted proxy is believed', () => {
    expect(resolve('127.0.0.1', '198.51.100.7')).toBe('198.51.100.7');
    expect(resolve('10.2.3.4', '198.51.100.7')).toBe('198.51.100.7');
  });

  it('fake addresses prepended by the client do not matter: the right-most untrusted hop wins', () => {
    expect(resolve('127.0.0.1', '9.9.9.9, 8.8.8.8, 198.51.100.7')).toBe('198.51.100.7');
    expect(resolve('127.0.0.1', '9.9.9.9, 198.51.100.7, 10.0.0.5')).toBe('198.51.100.7');
  });

  it('garbage in the header never throws and falls back to the peer', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 80 }), (h) => {
        const ip = resolve('127.0.0.1', h);
        expect(typeof ip).toBe('string');
      }),
    );
    expect(resolve('127.0.0.1', 'not-an-ip, <script>')).toBe('127.0.0.1');
    expect(resolve('127.0.0.1', undefined)).toBe('127.0.0.1');
  });

  it('IPv4-mapped IPv6 is the same client as the IPv4 address', () => {
    expect(normalizeIp('::ffff:203.0.113.9')).toBe('203.0.113.9');
    expect(resolve('::ffff:203.0.113.9', '1.1.1.1')).toBe('203.0.113.9');
    expect(resolve('::ffff:127.0.0.1', '198.51.100.7')).toBe('198.51.100.7');
  });

  it('IPv6 clients in one /64 share a bucket, other networks do not', () => {
    expect(ipBucket('2001:db8:1:2:aaaa:bbbb:cccc:dddd')).toBe(ipBucket('2001:db8:1:2::1'));
    expect(ipBucket('2001:db8:1:3::1')).not.toBe(ipBucket('2001:db8:1:2::1'));
    expect(ipBucket('203.0.113.9')).toBe('203.0.113.9');
  });

  it('rejects a malformed proxy list at startup', () => {
    expect(() => createTrustedProxies(['not-an-ip'])).toThrow(/Invalid trusted proxy/);
  });
});
