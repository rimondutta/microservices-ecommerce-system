import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import connectToDatabase from '@/lib/db';
import User from '@/models/User';
import bcrypt from 'bcryptjs';
import nodemailer from 'nodemailer';
import {
  createSingleUseInviteToken,
  generateSecureRandomSecret,
  resolveAppOriginUrl,
} from '@/lib/security/password';
import { checkRateLimit, createRateLimitResponse } from '@/lib/ratelimit';
import { isValidObjectId, normalizeAndValidateEmail } from '@toyhourse/validation';

// GET: List all admin/manager users
export async function GET() {
  try {
    const session = await getServerSession(authOptions);
    if (!session || session.user.role !== 'admin') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    await connectToDatabase();

    const admins = await User.find({ role: { $in: ['admin', 'manager'] } })
      .select('name email role createdAt')
      .sort({ createdAt: -1 })
      .lean();

    return NextResponse.json({ admins });
  } catch (error: unknown) {
    console.error('[GET /api/admin/invite] Error:', error instanceof Error ? error.message : String(error));
    return NextResponse.json({ error: 'Failed to load administrators' }, { status: 500 });
  }
}

// POST: Invite a new admin via single-use hashed expiring token
export async function POST(req: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || session.user.role !== 'admin') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const rate = await checkRateLimit(`invite:${session.user.id}`, 'auth');
    if (!rate.success) {
      return createRateLimitResponse(rate);
    }

    const { email, name, role } = await req.json();
    const normalizedEmail = normalizeAndValidateEmail(email);
    const cleanName = typeof name === 'string' ? name.trim().slice(0, 100) : '';

    if (!normalizedEmail || !cleanName) {
      return NextResponse.json(
        { error: 'Valid name and email are required' },
        { status: 400 }
      );
    }

    const assignedRole = role === 'admin' ? 'admin' : 'manager';
    const originUrl = resolveAppOriginUrl();

    await connectToDatabase();

    const existingUser = await User.findOne({ email: normalizedEmail }).select('_id').lean();
    if (existingUser) {
      return NextResponse.json(
        { error: 'A user with this email already exists' },
        { status: 409 }
      );
    }

    // Store an unguessable CSPRNG password hash until user activates via single-use invite token
    const placeholderSecret = generateSecureRandomSecret(32);
    const hashedPassword = await bcrypt.hash(placeholderSecret, 12);
    const { rawToken, tokenHash, expiresAt } = createSingleUseInviteToken(24);

    const newUser = await User.create({
      name: cleanName,
      email: normalizedEmail,
      password: hashedPassword,
      role: assignedRole,
      inviteTokenHash: tokenHash,
      inviteTokenExpiresAt: expiresAt,
    });

    const inviteUrl = `${originUrl}/reset-password?inviteToken=${encodeURIComponent(rawToken)}`;

    try {
      await sendInviteEmail({
        toEmail: normalizedEmail,
        toName: cleanName,
        role: assignedRole,
        actionUrl: inviteUrl,
      });
    } catch (emailError) {
      await User.deleteOne({ _id: newUser._id }).catch(() => {});
      console.error(
        'Failed to send invite email:',
        emailError instanceof Error ? emailError.message : String(emailError)
      );
      return NextResponse.json(
        { error: 'Failed to deliver invitation email. Check SMTP configuration.' },
        { status: 502 }
      );
    }

    return NextResponse.json(
      {
        success: true,
        message: `Single-use invitation link sent to ${normalizedEmail} (expires in 24 hours).`,
        admin: {
          id: newUser._id,
          name: newUser.name,
          email: newUser.email,
          role: newUser.role,
        },
      },
      { status: 201 }
    );
  } catch (error: unknown) {
    console.error('[POST /api/admin/invite] Error:', error instanceof Error ? error.message : String(error));
    return NextResponse.json({ error: 'Failed to create invitation' }, { status: 500 });
  }
}

// PATCH: Issue single-use password reset token email for an admin/manager
export async function PATCH(req: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || session.user.role !== 'admin') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const rate = await checkRateLimit(`invite-reset:${session.user.id}`, 'auth');
    if (!rate.success) {
      return createRateLimitResponse(rate);
    }

    const { userId } = await req.json();

    if (!isValidObjectId(userId)) {
      return NextResponse.json({ error: 'Valid User ID required' }, { status: 400 });
    }

    const originUrl = resolveAppOriginUrl();
    await connectToDatabase();

    const user = await User.findById(userId);
    if (!user || !['admin', 'manager'].includes(user.role)) {
      return NextResponse.json({ error: 'Admin user not found' }, { status: 404 });
    }

    const { rawToken, tokenHash, expiresAt } = createSingleUseInviteToken(2);
    user.inviteTokenHash = tokenHash;
    user.inviteTokenExpiresAt = expiresAt;
    await user.save();

    const resetUrl = `${originUrl}/reset-password?inviteToken=${encodeURIComponent(rawToken)}`;

    try {
      await sendPasswordResetEmail({
        toEmail: user.email,
        toName: user.name,
        actionUrl: resetUrl,
      });
    } catch (emailError) {
      user.inviteTokenHash = undefined;
      user.inviteTokenExpiresAt = undefined;
      await user.save().catch(() => {});
      console.error(
        'Failed to send password reset email:',
        emailError instanceof Error ? emailError.message : String(emailError)
      );
      return NextResponse.json(
        { error: 'Failed to send password reset email. Check SMTP configuration.' },
        { status: 502 }
      );
    }

    return NextResponse.json({
      success: true,
      message: `Password reset link sent to ${user.email} (expires in 2 hours).`,
    });
  } catch (error: unknown) {
    console.error('[PATCH /api/admin/invite] Error:', error instanceof Error ? error.message : String(error));
    return NextResponse.json({ error: 'Password reset request failed' }, { status: 500 });
  }
}

// DELETE: Remove an admin user
export async function DELETE(req: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || session.user.role !== 'admin') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const userId = searchParams.get('id');

    if (!isValidObjectId(userId)) {
      return NextResponse.json({ error: 'Valid User ID required' }, { status: 400 });
    }

    if (userId === session.user.id) {
      return NextResponse.json(
        { error: 'You cannot remove yourself' },
        { status: 400 }
      );
    }

    await connectToDatabase();
    await User.findByIdAndDelete(userId);

    return NextResponse.json({ success: true, message: 'Admin removed' });
  } catch (error: unknown) {
    console.error('[DELETE /api/admin/invite] Error:', error instanceof Error ? error.message : String(error));
    return NextResponse.json({ error: 'Failed to remove admin' }, { status: 500 });
  }
}

function escapeHtml(str: unknown): string {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function createMailTransport() {
  return nodemailer.createTransport({
    host: process.env.EMAIL_HOST,
    port: Number(process.env.EMAIL_PORT) || 465,
    secure: (Number(process.env.EMAIL_PORT) || 465) === 465,
    auth: {
      user: process.env.EMAIL_USER,
      pass: process.env.EMAIL_PASS,
    },
  });
}

async function sendInviteEmail(opts: {
  toEmail: string;
  toName: string;
  role: string;
  actionUrl: string;
}) {
  const transporter = createMailTransport();
  const fromEmail = process.env.EMAIL_FROM || process.env.EMAIL_USER;
  const safeName = escapeHtml(opts.toName);
  const safeRole = opts.role === 'admin' ? 'Full Admin' : 'Manager';
  const safeUrl = escapeHtml(opts.actionUrl);

  const html = `
    <div style="font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif; max-width: 600px; margin: 0 auto; color: #333333; line-height: 1.6;">
      <div style="padding: 32px 20px; text-align: center; background-color: #0f172a; color: #ffffff;">
        <h1 style="margin: 0; letter-spacing: 3px; font-size: 22px;">TOY HOURSE</h1>
        <p style="margin: 8px 0 0; font-size: 12px; opacity: 0.8;">ADMIN INVITATION</p>
      </div>
      <div style="padding: 32px 20px; background-color: #ffffff;">
        <h2 style="font-size: 20px; margin-bottom: 16px;">You Have Been Invited</h2>
        <p>Hi ${safeName},</p>
        <p>You have been invited to join the <strong>Toy Hourse</strong> Admin Dashboard as a <strong>${safeRole}</strong>.</p>
        <p>Click the button below to set your password and activate access. This link can only be used once and expires in 24 hours.</p>
        <div style="text-align: center; margin: 32px 0;">
          <a href="${safeUrl}" style="display: inline-block; padding: 14px 28px; background-color: #0f172a; color: #ffffff; text-decoration: none; font-weight: bold; font-size: 13px;">Set Password &amp; Activate</a>
        </div>
      </div>
    </div>
  `;

  await transporter.sendMail({
    from: fromEmail,
    to: opts.toEmail,
    subject: 'Toy Hourse Admin Dashboard Invitation',
    html,
  });
}

async function sendPasswordResetEmail(opts: {
  toEmail: string;
  toName: string;
  actionUrl: string;
}) {
  const transporter = createMailTransport();
  const fromEmail = process.env.EMAIL_FROM || process.env.EMAIL_USER;
  const safeName = escapeHtml(opts.toName);
  const safeUrl = escapeHtml(opts.actionUrl);

  const html = `
    <div style="font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif; max-width: 600px; margin: 0 auto; color: #333333; line-height: 1.6;">
      <div style="padding: 32px 20px; text-align: center; background-color: #0f172a; color: #ffffff;">
        <h1 style="margin: 0; letter-spacing: 3px; font-size: 22px;">TOY HOURSE</h1>
        <p style="margin: 8px 0 0; font-size: 12px; opacity: 0.8;">ADMIN PASSWORD RESET</p>
      </div>
      <div style="padding: 32px 20px; background-color: #ffffff;">
        <p>Hi ${safeName},</p>
        <p>An administrator initiated a password reset for your Toy Hourse dashboard account. This single-use link expires in 2 hours.</p>
        <div style="text-align: center; margin: 32px 0;">
          <a href="${safeUrl}" style="display: inline-block; padding: 14px 28px; background-color: #0f172a; color: #ffffff; text-decoration: none; font-weight: bold; font-size: 13px;">Choose New Password</a>
        </div>
      </div>
    </div>
  `;

  await transporter.sendMail({
    from: fromEmail,
    to: opts.toEmail,
    subject: 'Toy Hourse Admin Password Reset Link',
    html,
  });
}
