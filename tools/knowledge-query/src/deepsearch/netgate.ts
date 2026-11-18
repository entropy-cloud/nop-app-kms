// src/deepsearch/netgate.ts — the egress gate (deepsearch design §10.3, zero-dependency).
//
// Finalized design: while `allow-remote-endpoint` is false, the provider base-url host
// must be an IP LITERAL. No DNS means no rebinding, no TOCTOU between validation and
// fetch, and nothing to resolve. Violations fail fast at startup and again at call time
// (defense in depth).
//
// Rejected forms beyond plain hostnames:
//   - integer/encoded IPv4:        2130706433, 0x7f000001
//   - octal/leading-zero octets:   0177.0.0.1, 010.0.0.1
//   - abbreviated IPv4:            127.1 (fewer than 4 dotted groups)
//   - IPv4-mapped IPv6:            ::ffff:8.8.8.8 (any mapped form)
//   - NAT64:                       64:ff9b::/96 embedded IPv4
//   - 6to4:                        2002::/16 embedded IPv4
//   - IPv6 with an embedded scope or percent-encoding
// Redirects are a separate layer: the LLM client sends `redirect: 'manual'` and treats
// any 3xx as a failure, which covers POST redirects too.

import { ConfigError } from '../config.ts';

const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

function isStrictIpv4(host: string): boolean {
  const m = IPV4_RE.exec(host);
  if (!m) return false;
  return m.slice(1).every((g) => {
    if (g.length > 1 && g.startsWith('0')) return false; // 0177 octal trick
    const n = Number(g);
    return Number.isInteger(n) && n >= 0 && n <= 255;
  });
}

function isAllowedIpv6(host: string): boolean {
  const h = host.toLowerCase();
  if (h.includes('%')) return false; // scope/zone ids are not plain literals
  // IPv4-mapped / NAT64 / 6to4 embed an IPv4 destination and connect to the public
  // v4 internet; reject every spelling — the abbreviated prefix check missed the full
  // form `0:0:0:0:0:ffff:8.8.8.8` (2026-10-19 audit P3-2).
  if (/(^|:)((ffff|0){1,4}:)?\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)) return false;
  if (h.startsWith('::ffff:')) return false; // IPv4-mapped, always
  if (h.startsWith('64:ff9b:')) return false; // NAT64
  if (h.startsWith('2002:')) return false; // 6to4
  if (h.includes(':')) return true; // some other plain IPv6 literal (e.g. ::1, fc00::1)
  return false;
}

export function isIpLiteralHost(host: string): boolean {
  if (!host) return false;
  const h = host.replace(/^\[|\]$/g, ''); // bracketed IPv6
  if (h.includes(':')) return isAllowedIpv6(h);
  return isStrictIpv4(h);
}

// Throws (ConfigError -> fail fast) unless the egress policy admits the base-url.
export function assertEgressPolicy(config: {
  deepsearch?: {
    enabled?: boolean;
    provider?: { 'base-url'?: string; 'allow-remote-endpoint'?: boolean };
  };
}): void {
  const provider = config.deepsearch?.provider;
  if (!provider?.['base-url']) return;
  if (provider['allow-remote-endpoint'] === true) return;
  const raw = provider['base-url'];
  // validate the RAW host text, not URL.hostname: WHATWG URL normalizes integer hosts
  // (2130706433 -> 127.0.0.1), which would silently launder an encoded bypass.
  const afterScheme = raw.replace(/^https?:\/\//i, '');
  const rawHost = afterScheme
    .replace(/^[^/@]*@/, '') // userinfo
    .split('/')[0]
    .split('?')[0]
    .replace(/:\d{1,5}$/, ''); // port
  if (!isIpLiteralHost(rawHost)) {
    throw new ConfigError(
      `deepsearch egress policy: base-url host "${rawHost}" is not an IP literal. ` +
        'Set allow-remote-endpoint: true (with a data-egress decision record) to allow named hosts.',
    );
  }
}
