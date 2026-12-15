import crypto from 'node:crypto';
import { cleanEnv } from '@/lib/env';

export interface PasswordValidationResult {
  valid: boolean;
  error?: string;
}

/**
 * Enforces strong passwords (>= 12 chars with mixed classes) on privileged admin/manager accounts.
 */
export function validateAdminPasswordStrength(password: string): PasswordValidationResult {
  if (typeof password !== 'string' || password.length < 12) {
    return {
      valid: false,
      error: 'Admin and manager passwords must be at least 12 characters long.',
    };
  }
  if (password.length > 128) {
    return { valid: false, error: 'Password must not exceed 128 characters.' };
  }
  const hasLower = /[a-z]/.test(password);
  const hasUpper = /[A-Z]/.test(password);
  const hasDigit = /\d/.test(password);
  const hasSymbol = /[^A-Za-z0-9]/.test(password);

  if (!hasLower || !hasUpper || !hasDigit || !hasSymbol) {
    return {
      valid: false,
      error:
        'Password must include uppercase letters, lowercase letters, numbers, and special characters.',
    };
  }
  return { valid: true };
}

/**
 * Generates a cryptographically secure random unguessable password placeholder
 * (only used before an invited user activates their account via single-use token).
 */
export function generateSecureRandomSecret(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('hex');
}

/**
 * Creates a single-use cryptographic invitation/reset token.
 * Only `tokenHash` is persisted; `rawToken` is emailed out-of-band.
 */
export function createSingleUseInviteToken(ttlHours = 24): {
  rawToken: string;
  tokenHash: string;
  expiresAt: Date;
} {
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashInviteToken(rawToken);
  const expiresAt = new Date(Date.now() + ttlHours * 60 * 60 * 1000);
  return { rawToken, tokenHash, expiresAt };
}

export function hashInviteToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken.trim()).digest('hex');
}

/**
 * Resolves the canonical public application URL from environment variables.
 * Never falls back to legacy unrelated domains.
 */
export function resolveAppOriginUrl(): string {
  const candidate =
    cleanEnv(process.env.NEXTAUTH_URL) ||
    cleanEnv(process.env.NEXT_PUBLIC_SITE_URL) ||
    '';

  if (!candidate) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('NEXTAUTH_URL or NEXT_PUBLIC_SITE_URL must be configured in production');
    }
    return 'http://localhost:3000';
  }

  const parsed = new URL(candidate);
  if (process.env.NODE_ENV === 'production' && parsed.protocol !== 'https:') {
    throw new Error('Production NEXTAUTH_URL / NEXT_PUBLIC_SITE_URL must use HTTPS');
  }
  return candidate.replace(/\/+$/, '');
}
