import { NextRequest, NextResponse } from 'next/server';
import bcrypt from 'bcryptjs';
import connectToDatabase from '@/lib/db';
import User from '@/models/User';
import {
  hashInviteToken,
  validateAdminPasswordStrength,
} from '@/lib/security/password';
import { checkRateLimit, createRateLimitResponse } from '@/lib/ratelimit';

/**
 * POST /api/auth/accept-invite
 * Atomically consumes a single-use invitation or admin password reset token
 * and sets a strong (>= 12 chars) password.
 */
export async function POST(req: NextRequest) {
  try {
    const ip =
      req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      req.headers.get('x-real-ip') ||
      '127.0.0.1';
    const rate = await checkRateLimit(`accept-invite:${ip}`, 'auth');
    if (!rate.success) {
      return createRateLimitResponse(rate);
    }

    const body = await req.json().catch(() => ({}));
    const rawToken = typeof body.token === 'string' ? body.token.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';

    if (!rawToken || rawToken.length < 32) {
      return NextResponse.json(
        { error: 'Invalid or missing invitation token' },
        { status: 400 }
      );
    }

    const strength = validateAdminPasswordStrength(password);
    if (!strength.valid) {
      return NextResponse.json({ error: strength.error }, { status: 400 });
    }

    await connectToDatabase();
    const tokenHash = hashInviteToken(rawToken);
    const hashedPassword = await bcrypt.hash(password, 12);

    // Single-use atomic consumption prevents replay races
    const consumedUser = await User.findOneAndUpdate(
      {
        inviteTokenHash: tokenHash,
        inviteTokenExpiresAt: { $gt: new Date() },
      },
      {
        $set: {
          password: hashedPassword,
          inviteTokenHash: null,
          inviteTokenExpiresAt: null,
        },
      },
      { new: true }
    ).select('_id email role');

    if (!consumedUser) {
      return NextResponse.json(
        { error: 'Invitation token is invalid or has expired' },
        { status: 400 }
      );
    }

    return NextResponse.json({
      success: true,
      message: 'Password has been set. You may now log in.',
    });
  } catch (error: unknown) {
    console.error(
      '[POST /api/auth/accept-invite] Error:',
      error instanceof Error ? error.message : String(error)
    );
    return NextResponse.json(
      { error: 'Failed to complete invitation setup' },
      { status: 500 }
    );
  }
}
