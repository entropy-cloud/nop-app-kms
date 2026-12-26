// src/deepsearch/netgate.ts — the shared egress gate (deepsearch design §10.3, zero-dependency).
//
// Finalized design: while `allow-remote-endpoint` is false, EVERY configured outbound
// endpoint host must be an IP LITERAL — deepsearch.provider['base-url'],
// embedding.endpoint, and search.rerank.endpoint all share ONE decision. No DNS means no
// rebinding, no TOCTOU between validation and fetch, and nothing to resolve. Violations
// fail fast at startup and again at call time (defense in depth).
//
// The single explicit authorization switch stays `deepsearch.provider['allow-remote-endpoint']`:
// setting it to true (with a data-egress decision record) admits named hosts on all three
// channels. There is no per-channel bypass and no new config key.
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

// The RAW host text of a configured endpoint, not URL.hostname: WHATWG URL normalizes
// integer hosts (2130706433 -> 127.0.0.1), which would silently launder an encoded bypass.
export function rawEndpointHost(raw: string): string {
  return raw
    .replace(/^https?:\/\//i, '')
    .replace(/^[^/@]*@/, '') // userinfo
    .split('/')[0]
    .split('?')[0]
    .replace(/:\d{1,5}$/, ''); // port
}

export interface EgressPolicyConfig {
  embedding?: { adapter?: string; endpoint?: string };
  search?: { rerank?: { adapter?: string; endpoint?: string } };
  deepsearch?: {
    enabled?: boolean;
    provider?: { 'base-url'?: string; 'allow-remote-endpoint'?: boolean };
  };
}

/** The three outbound channels admitted by the one shared decision, in fixed order. */
export function egressEndpoints(config: EgressPolicyConfig): Array<{ channel: string; endpoint: string }> {
  const out: Array<{ channel: string; endpoint: string }> = [];
  const baseUrl = config?.deepsearch?.provider?.['base-url'];
  if (baseUrl) out.push({ channel: 'deepsearch.provider.base-url', endpoint: String(baseUrl) });
  if (config?.embedding?.adapter === 'openai-compat' && config.embedding.endpoint) {
    out.push({ channel: 'embedding.endpoint', endpoint: String(config.embedding.endpoint) });
  }
  if (config?.search?.rerank?.adapter === 'openai-compat' && config.search.rerank.endpoint) {
    out.push({ channel: 'search.rerank.endpoint', endpoint: String(config.search.rerank.endpoint) });
  }
  return out;
}

function hasPolicyDecision(config: EgressPolicyConfig): boolean {
  // The decision surface is assembled by loadConfig / ServiceState.open, which always
  // carries deepsearch.provider. A bare module-level config (embed.ts / search.ts unit
  // seams) has no decision switch at all and is not an AppConfig; the startup gate is
  // the production authority for those paths.
  return config?.deepsearch?.provider != null;
}

// Per-channel recheck used by embed.ts, the search.ts rerank path and the startup gate.
export function assertEgressEndpoint(
  config: EgressPolicyConfig,
  channel: string,
  endpoint: string,
): void {
  if (!hasPolicyDecision(config)) return;
  if (config.deepsearch?.provider?.['allow-remote-endpoint'] === true) return;
  const rawHost = rawEndpointHost(String(endpoint));
  if (!isIpLiteralHost(rawHost)) {
    // the deepsearch wording is a shipped diagnostic; keep it stable for consumers
    const subject =
      channel === 'deepsearch.provider.base-url'
        ? 'deepsearch egress policy: base-url host'
        : `egress policy: ${channel} host`;
    throw new ConfigError(
      `${subject} "${rawHost}" is not an IP literal. ` +
        'Set allow-remote-endpoint: true (with a data-egress decision record) to allow named hosts.',
    );
  }
}

// Throws (ConfigError -> fail fast) unless every configured outbound channel is admitted.
export function assertEgressPolicy(config: EgressPolicyConfig): void {
  for (const { channel, endpoint } of egressEndpoints(config)) {
    assertEgressEndpoint(config, channel, endpoint);
  }
}
