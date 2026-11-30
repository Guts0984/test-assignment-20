import { BlockList, isIP } from 'node:net';

export type TrustedProxies = { readonly isTrusted: (ip: string) => boolean };

/** `::ffff:1.2.3.4` and `1.2.3.4` are the same client; IPv6 is bucketed by /64 so rotating the low bits cannot dodge a limit. */
export const normalizeIp = (raw: string): string => {
  const ip = raw.trim().replace(/^\[|\]$/g, '');
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
  if (mapped?.[1] !== undefined) return mapped[1];
  return ip.toLowerCase();
};

const expandIpv6 = (ip: string): string[] => {
  const [head = '', tail = ''] = ip.split('::');
  const h = head === '' ? [] : head.split(':');
  const t = tail === '' ? [] : tail.split(':');
  const fill = ip.includes('::') ? Array.from({ length: 8 - h.length - t.length }, () => '0') : [];
  return [...h, ...fill, ...t].map((g) => g.padStart(4, '0'));
};

export const ipBucket = (ip: string): string => {
  const n = normalizeIp(ip);
  if (isIP(n) === 6) return `${expandIpv6(n).slice(0, 4).join(':')}::/64`;
  return n;
};

export const createTrustedProxies = (cidrs: readonly string[]): TrustedProxies => {
  const list = new BlockList();
  for (const c of cidrs) {
    const [addr = '', bits] = c.split('/');
    const family = isIP(addr) === 6 ? 'ipv6' : 'ipv4';
    if (isIP(addr) === 0) throw new Error(`Invalid trusted proxy address: ${c}`);
    if (bits === undefined) list.addAddress(addr, family);
    else list.addSubnet(addr, Number(bits), family);
  }
  return {
    isTrusted: (ip) => {
      const n = normalizeIp(ip);
      const v = isIP(n);
      return v !== 0 && list.check(n, v === 6 ? 'ipv6' : 'ipv4');
    },
  };
};

export type ClientIpInput = {
  readonly socketAddress: string | undefined;
  /** Raw `X-Forwarded-For` header values. Only believed when the direct peer is a trusted proxy. */
  readonly forwardedFor: string | readonly string[] | undefined;
};

/**
 * The real client address. A direct connection ignores every forwarding header. Behind a trusted
 * proxy the chain is read from the right and the first address that is not itself a trusted proxy
 * wins, so an attacker can prepend any fake addresses without effect.
 */
export const resolveClientIp = (input: ClientIpInput, proxies: TrustedProxies): string => {
  const peer = normalizeIp(input.socketAddress ?? '0.0.0.0');
  if (!proxies.isTrusted(peer)) return peer;
  const header = Array.isArray(input.forwardedFor) ? input.forwardedFor.join(',') : (input.forwardedFor ?? '');
  const chain = String(header)
    .split(',')
    .map(normalizeIp)
    .filter((x) => isIP(x) !== 0);
  for (let i = chain.length - 1; i >= 0; i--) {
    const hop = chain[i];
    if (hop !== undefined && !proxies.isTrusted(hop)) return hop;
  }
  return chain[0] ?? peer;
};
