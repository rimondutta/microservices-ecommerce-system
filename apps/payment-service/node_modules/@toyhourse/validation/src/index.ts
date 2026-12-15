export * from './ssrf.js';

/**
 * Linear-time email validation avoiding catastrophic backtracking (ReDoS).
 */
export function normalizeAndValidateEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const email = raw.trim().toLowerCase();
  if (!email || email.length > 254 || email.includes(' ')) return null;
  const atIdx = email.indexOf('@');
  const lastAtIdx = email.lastIndexOf('@');
  const lastDotIdx = email.lastIndexOf('.');
  if (
    atIdx <= 0 ||
    atIdx !== lastAtIdx ||
    lastDotIdx <= atIdx + 1 ||
    lastDotIdx >= email.length - 1
  ) {
    return null;
  }
  return email;
}

/**
 * Escapes regular expression metacharacters to prevent NoSQL / ReDoS injection.
 */
export function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Checks for valid 24-hex MongoDB ObjectId without importing mongoose.
 */
export function isValidObjectId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-fA-F]{24}$/.test(value);
}

/**
 * Rounds currency values deterministically to 2 decimal places.
 */
export function roundMoney(amount: number): number {
  if (!Number.isFinite(amount)) {
    throw new Error('Monetary amount must be a finite number');
  }
  return Math.round((amount + Number.EPSILON) * 100) / 100;
}

/**
 * Validates idempotency key format.
 */
export function validateIdempotencyKey(key: unknown): string | null {
  if (typeof key !== 'string') return null;
  const trimmed = key.trim();
  if (trimmed.length < 8 || trimmed.length > 128) return null;
  if (!/^[a-zA-Z0-9._:-]+$/.test(trimmed)) return null;
  return trimmed;
}
