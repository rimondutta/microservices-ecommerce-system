import crypto from 'crypto';
import { cleanEnv } from '@/lib/env';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const SALT_LENGTH = 16;
const AUTH_TAG_LENGTH = 16;
const KEY_VERSION = 'v2';

function getPrimarySecret(): string {
  const candidates = [
    cleanEnv(process.env.AI_SETTINGS_ENCRYPTION_KEY),
    cleanEnv(process.env.NEXTAUTH_SECRET),
    cleanEnv(process.env.AUTH_SECRET),
    cleanEnv(process.env.JWT_SECRET),
    cleanEnv(process.env.SECRET),
  ].filter(Boolean);

  const secret = candidates[0] || '';
  const minLen = process.env.NODE_ENV === 'production' ? 16 : 8;

  if (!secret || secret.length < minLen) {
    throw new Error(
      '[crypto] Missing or weak encryption secret (AI_SETTINGS_ENCRYPTION_KEY / NEXTAUTH_SECRET / JWT_SECRET)'
    );
  }
  return secret;
}

function deriveV2Key(secret: string, salt: Buffer): Buffer {
  return crypto.scryptSync(secret, salt, 32);
}

function getAllConfiguredSecrets(): string[] {
  const rawList = [
    process.env.AI_SETTINGS_ENCRYPTION_KEY,
    process.env.NEXTAUTH_SECRET,
    process.env.AUTH_SECRET,
    process.env.JWT_SECRET,
    process.env.SECRET,
  ];

  const seen = new Set<string>();
  const result: string[] = [];

  for (const raw of rawList) {
    if (!raw) continue;
    const stripped = cleanEnv(raw);
    for (const candidate of [stripped, raw]) {
      if (candidate && !seen.has(candidate)) {
        seen.add(candidate);
        result.push(candidate);
      }
    }
  }
  return result;
}

function getLegacyCandidateKeys(): Buffer[] {
  const keys: Buffer[] = [];
  for (const secret of getAllConfiguredSecrets()) {
    const key = /^[0-9a-fA-F]{64}$/.test(secret)
      ? Buffer.from(secret, 'hex')
      : crypto.createHash('sha256').update(secret).digest();
    if (!keys.some((existing) => existing.equals(key))) {
      keys.push(key);
    }
  }
  return keys;
}

/**
 * Encrypts a plaintext API key using versioned AES-256-GCM + scrypt key derivation.
 * Fails closed when encryption secrets are missing or invalid.
 * Format: v2:<saltHex>:<ivHex>:<authTagHex>:<ciphertextHex>
 */
export function encryptApiKey(text: string): string {
  if (!text || !text.trim()) return '';

  const secret = getPrimarySecret();
  const salt = crypto.randomBytes(SALT_LENGTH);
  const iv = crypto.randomBytes(IV_LENGTH);
  const key = deriveV2Key(secret, salt);

  const cipher = crypto.createCipheriv(ALGORITHM, key, iv, {
    authTagLength: AUTH_TAG_LENGTH,
  });
  let encrypted = cipher.update(text, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const authTag = cipher.getAuthTag().toString('hex');

  return `${KEY_VERSION}:${salt.toString('hex')}:${iv.toString('hex')}:${authTag}:${encrypted}`;
}

/**
 * Decrypts versioned (v2) or legacy 3-part AES-256-GCM ciphertexts across rotated secrets.
 * Verifies authentication tag before returning plaintext.
 */
export function decryptApiKey(cipherText?: string): string {
  if (!cipherText || !cipherText.trim()) return '';
  const parts = cipherText.trim().split(':');

  // Version 2 format: v2:saltHex:ivHex:authTagHex:encryptedHex
  if (parts.length === 5 && parts[0] === KEY_VERSION) {
    const [, saltHex, ivHex, authTagHex, encryptedHex] = parts;
    const salt = Buffer.from(saltHex, 'hex');
    const iv = Buffer.from(ivHex, 'hex');
    const authTag = Buffer.from(authTagHex, 'hex');

    if (
      salt.length !== SALT_LENGTH ||
      iv.length !== IV_LENGTH ||
      authTag.length !== AUTH_TAG_LENGTH
    ) {
      return '';
    }

    for (const secret of getAllConfiguredSecrets()) {
      try {
        const key = deriveV2Key(secret, salt);
        const decipher = crypto.createDecipheriv(ALGORITHM, key, iv, {
          authTagLength: AUTH_TAG_LENGTH,
        });
        decipher.setAuthTag(authTag);
        let decrypted = decipher.update(encryptedHex, 'hex', 'utf8');
        decrypted += decipher.final('utf8');
        if (decrypted) return decrypted;
      } catch {
        // Try next candidate secret during key rotation
      }
    }
    return '';
  }

  // Legacy 3-part format: ivHex:authTagHex:encryptedHex
  if (parts.length === 3) {
    try {
      const [ivHex, authTagHex, encryptedHex] = parts;
      const iv = Buffer.from(ivHex, 'hex');
      const authTag = Buffer.from(authTagHex, 'hex');
      for (const key of getLegacyCandidateKeys()) {
        try {
          const decipher = crypto.createDecipheriv(ALGORITHM, key, iv, {
            authTagLength: AUTH_TAG_LENGTH,
          });
          decipher.setAuthTag(authTag);
          let decrypted = decipher.update(encryptedHex, 'hex', 'utf8');
          decrypted += decipher.final('utf8');
          if (decrypted) return decrypted;
        } catch {
          // Try next candidate key
        }
      }
    } catch {
      return '';
    }
    return '';
  }

  return '';
}

/**
 * Masks an API key for safe display in the admin dashboard:
 * e.g., "AIzaSy...1234" -> "••••••••••••1234"
 */
export function maskApiKey(key?: string): string {
  if (!key || typeof key !== 'string') return '';
  const trimmed = key.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 4) return '••••';
  const last4 = trimmed.slice(-4);
  return `••••••••••••${last4}`;
}

/**
 * Detects masked placeholders submitted back by UI forms so existing DB ciphertexts are preserved.
 */
export function isMaskedKey(val?: string): boolean {
  if (!val || typeof val !== 'string') return false;
  const trimmed = val.trim();
  return trimmed.includes('••••') || trimmed.includes('****');
}
