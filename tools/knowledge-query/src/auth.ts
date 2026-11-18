// src/auth.ts — WI-O2 bearer auth + token-bucket rate limiting + CORS helpers
// (deployment design §2.2). Zero dependencies; the bucket is a fixed-window per-minute
// counter keyed by client identity (bearer token when auth is on, peer address
// otherwise) — good enough for the single-consumer deployment, deterministic to test.

const LOOPBACK = /^(127\.|::1$|localhost$)/i;

export function isLoopbackBind(bind: string): boolean {
  return LOOPBACK.test(bind.trim());
}

// Credential transport: Authorization header first (the program path), then `?token=`
// (the browser path — a page navigation cannot attach a header, so the console is opened
// as `/?token=<token>` and re-forwards it as a header). Header wins when both are present.
export function bearerFrom(
  headers: Record<string, string | string[] | undefined> | null | undefined,
  url?: URL | null,
): string | null {
  const raw = headers?.authorization;
  const text = typeof raw === 'string' ? raw : Array.isArray(raw) ? (raw[0] ?? '') : '';
  const m = text.match(/^Bearer\s+(.+)$/i);
  if (m) return m[1].trim();
  const query = url?.searchParams.get('token');
  return query && query.trim() ? query.trim() : null;
}

// Fixed-window bucket: capacity per 60s window. take() consumes one token or reports
// the seconds until the window resets (Retry-After).
export class TokenBucket {
  readonly capacityPerMinute: number;
  private windowStart = Date.now();
  private used = 0;

  constructor(capacityPerMinute: number) {
    this.capacityPerMinute = capacityPerMinute;
  }

  take(now = Date.now()): { ok: true } | { ok: false; retryAfterSeconds: number } {
    if (now - this.windowStart >= 60_000) {
      this.windowStart = now;
      this.used = 0;
    }
    if (this.used >= this.capacityPerMinute) {
      const retryAfterSeconds = Math.max(1, Math.ceil((this.windowStart + 60_000 - now) / 1000));
      return { ok: false, retryAfterSeconds };
    }
    this.used += 1;
    return { ok: true };
  }
}

// One bucket set per client identity; entries idle for a full window are dropped so an
// unbounded key space (spoofed tokens/IPs) cannot grow the map forever.
export class RateLimiter {
  readonly searchPerMinute: number;
  readonly deepsearchPerMinute: number;
  private buckets = new Map<string, { search: TokenBucket; deepsearch: TokenBucket; at: number }>();

  constructor(searchPerMinute: number, deepsearchPerMinute: number) {
    this.searchPerMinute = searchPerMinute;
    this.deepsearchPerMinute = deepsearchPerMinute;
  }

  take(kind: 'search' | 'deepsearch', identity: string, now = Date.now()) {
    let entry = this.buckets.get(identity);
    if (!entry || now - entry.at >= 60_000) {
      if (this.buckets.size > 10_000) this.buckets.clear(); // spoof guard: reset, don't grow
      entry = {
        search: new TokenBucket(this.searchPerMinute),
        deepsearch: new TokenBucket(this.deepsearchPerMinute),
        at: now,
      };
      this.buckets.set(identity, entry);
    }
    entry.at = now;
    return entry[kind].take(now);
  }
}

export function corsHeadersFor(origin: string | null, allowed: string[]): Record<string, string> {
  if (!origin || !allowed.length) return {};
  if (!allowed.includes(origin)) return {};
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-methods': 'GET,POST,DELETE,OPTIONS',
    'access-control-allow-headers': 'content-type,authorization,x-kqs-scenario',
    vary: 'Origin',
  };
}
