import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export const ALLOWED_CUSTOM_AI_HEADERS = new Set([
  'accept',
  'user-agent',
  'x-title',
  'http-referer',
  'x-api-key',
  'openai-organization',
  'openai-project',
  'anthropic-version',
  'x-request-id',
]);

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let num = 0;
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const octet = Number(part);
    if (octet < 0 || octet > 255) return null;
    num = ((num << 8) | octet) >>> 0;
  }
  return num;
}

function isPrivateIpv4Int(n: number): boolean {
  const a = (n >>> 24) & 0xff;
  const b = (n >>> 16) & 0xff;

  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 private/docker
  if (a === 192 && b === 0 && ((n >>> 8) & 0xff) === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmark
  if (a >= 224) return true; // multicast & reserved (224.0.0.0/4+)
  return false;
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const cleaned = rawIp.trim().replace(/^\[|\]$/g, '').split('%')[0]?.toLowerCase() || '';
  if (!cleaned) return true;

  const ipVer = isIP(cleaned);
  if (ipVer === 4) {
    const num = ipv4ToInt(cleaned);
    return num === null ? true : isPrivateIpv4Int(num);
  }

  if (ipVer === 6) {
    if (cleaned === '::' || cleaned === '::1') return true;
    // IPv4-mapped IPv6 ::ffff:a.b.c.d or ::ffff:xxxx:yyyy
    if (cleaned.startsWith('::ffff:')) {
      const rest = cleaned.slice('::ffff:'.length);
      if (isIP(rest) === 4) {
        const num = ipv4ToInt(rest);
        return num === null ? true : isPrivateIpv4Int(num);
      }
      const hexParts = rest.split(':');
      if (hexParts.length === 2) {
        const hi = parseInt(hexParts[0] || '0', 16);
        const lo = parseInt(hexParts[1] || '0', 16);
        if (Number.isFinite(hi) && Number.isFinite(lo)) {
          const ipv4Int = (((hi & 0xffff) << 16) | (lo & 0xffff)) >>> 0;
          return isPrivateIpv4Int(ipv4Int);
        }
      }
      return true;
    }

    const firstHextetHex = cleaned.split(':')[0] || '0';
    const firstHextet = parseInt(firstHextetHex, 16);
    if (!Number.isFinite(firstHextet)) return true;
    if ((firstHextet & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
    if ((firstHextet & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((firstHextet & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    return false;
  }

  return true;
}

export function isSafePublicHttpUrl(
  rawUrl: string,
  options: { requireHttps?: boolean } = {}
): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    if (options.requireHttps) {
      if (parsed.protocol !== 'https:') return false;
    } else if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return false;
    }

    if (parsed.username || parsed.password) {
      return false;
    }

    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!host) return false;

    if (
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host.endsWith('.arpa')
    ) {
      return false;
    }

    if (isIP(host) !== 0) {
      return !isPrivateOrReservedIp(host);
    }

    // Block single-label internal Docker/Kubernetes service hostnames (e.g. "redis", "inventory-service")
    if (!host.includes('.')) {
      return false;
    }

    return true;
  } catch {
    return false;
  }
}

export type DnsLookupFn = (
  hostname: string
) => Promise<Array<{ address: string }>>;

export async function assertSafeExternalUrl(
  rawUrl: string,
  options: {
    requireHttps?: boolean;
    lookupFn?: DnsLookupFn;
  } = {}
): Promise<URL> {
  if (!isSafePublicHttpUrl(rawUrl, options)) {
    throw new Error('Blocked unsafe or non-public external URL');
  }

  const parsed = new URL(rawUrl.trim());
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');

  if (isIP(host) === 0) {
    const resolver: DnsLookupFn =
      options.lookupFn ??
      (async (hostname: string) =>
        dnsLookup(hostname, { all: true }));

    let resolved: Array<{ address: string }>;
    try {
      resolved = await resolver(host);
    } catch {
      throw new Error(`Unable to resolve external hostname: ${host}`);
    }

    if (!Array.isArray(resolved) || resolved.length === 0) {
      throw new Error(`Hostname resolved to no addresses: ${host}`);
    }

    for (const entry of resolved) {
      if (isPrivateOrReservedIp(entry.address)) {
        throw new Error(
          `DNS resolution returned private or reserved IP address for ${host}`
        );
      }
    }
  }

  return parsed;
}

export function sanitizeCustomHeaders(raw: unknown): Record<string, string> {
  if (!raw) return {};

  let obj: unknown = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return {};
    try {
      obj = JSON.parse(trimmed);
    } catch {
      throw new Error('Custom headers must be valid JSON');
    }
  }

  if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) {
    throw new Error('Custom headers must be a JSON object');
  }

  const safe: Record<string, string> = {};
  for (const [rawKey, rawVal] of Object.entries(obj)) {
    const key = rawKey.trim();
    const lowerKey = key.toLowerCase();
    if (/[\r\n\0]/.test(key)) {
      throw new Error('Invalid header name (CRLF rejected)');
    }
    if (!ALLOWED_CUSTOM_AI_HEADERS.has(lowerKey)) {
      throw new Error(`Header "${key}" is not permitted in custom provider configuration`);
    }
    const val = String(rawVal ?? '').trim();
    if (/[\r\n\0]/.test(val) || val.length > 1024) {
      throw new Error(`Invalid value for header "${key}"`);
    }
    safe[key] = val;
  }

  return safe;
}
