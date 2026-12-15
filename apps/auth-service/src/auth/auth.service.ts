import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { SignJWT, jwtVerify } from 'jose';
import type { Connection, Model } from 'mongoose';
import { DomainEventType } from '@toyhourse/contracts';
import type { StructuredLogger } from '@toyhourse/logger';
import { getCorrelationId } from '@toyhourse/observability';
import { enqueueOutboxEvent, getOutboxModel, OutboxEventDoc } from '@toyhourse/service-kit';
import { normalizeAndValidateEmail } from '@toyhourse/validation';
import type { AuthEnv } from '../config/auth.env.js';
import { AuthUserDoc, getAuthUserModel } from '../models/auth-user.schema.js';

export const AUTH_ENV = 'AUTH_ENV';
export const AUTH_LOGGER = 'AUTH_LOGGER';
export const AUTH_MONGO_CONN = 'AUTH_MONGO_CONN';

const MAX_OTP_ATTEMPTS = 5;

@Injectable()
export class AuthService {
  private readonly userModel: Model<AuthUserDoc>;
  private readonly outboxModel: Model<OutboxEventDoc>;
  private readonly jwtSecretBytes: Uint8Array;

  constructor(
    @Inject(AUTH_ENV) private readonly env: AuthEnv,
    @Inject(AUTH_LOGGER) private readonly logger: StructuredLogger,
    @Inject(AUTH_MONGO_CONN) mongoConn: Connection
  ) {
    this.userModel = getAuthUserModel(mongoConn);
    this.outboxModel = getOutboxModel(mongoConn);
    this.jwtSecretBytes = new TextEncoder().encode(env.JWT_SECRET);
  }

  async signAccessToken(user: {
    id: string;
    email: string;
    role: string;
    name: string;
  }): Promise<string> {
    return new SignJWT({
      id: user.id,
      email: user.email,
      role: user.role,
      name: user.name,
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt()
      .setExpirationTime('30d')
      .sign(this.jwtSecretBytes);
  }

  async register(input: { name?: unknown; email?: unknown; password?: unknown }) {
    const cleanName = typeof input.name === 'string' ? input.name.trim() : '';
    const cleanEmail = normalizeAndValidateEmail(input.email);
    const password = typeof input.password === 'string' ? input.password : '';

    if (!cleanName || !cleanEmail || !password) {
      throw new BadRequestException('Name, email, and password are required');
    }
    if (password.length < 6) {
      throw new BadRequestException('Password must be at least 6 characters');
    }

    const existing = await this.userModel.findOne({ email: cleanEmail }).lean();
    if (existing) {
      throw new BadRequestException('An account with this email already exists');
    }

    const hashedPassword = await bcrypt.hash(password, 12);
    const created = await this.userModel.create({
      name: cleanName,
      email: cleanEmail,
      password: hashedPassword,
      role: 'customer',
    });

    this.logger.info('New customer account registered', {
      userId: created._id.toString(),
      email: cleanEmail,
    });

    return {
      success: true,
      data: {
        userId: created._id.toString(),
        name: created.name,
        email: created.email,
      },
    };
  }

  async verifyCredentials(input: { email?: unknown; password?: unknown }) {
    const cleanEmail = normalizeAndValidateEmail(input.email);
    const password = typeof input.password === 'string' ? input.password : '';

    if (!cleanEmail || !password) {
      throw new BadRequestException('Email and password required');
    }

    const user = await this.userModel.findOne({ email: cleanEmail }).select('+password');
    if (!user) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      this.logger.security('Failed password attempt', { email: cleanEmail });
      throw new UnauthorizedException('Invalid credentials');
    }

    return {
      id: user._id.toString(),
      name: user.name,
      email: user.email,
      role: user.role,
      image: user.image,
    };
  }

  async mobileLogin(input: { email?: unknown; password?: unknown }) {
    const user = await this.verifyCredentials(input);
    const token = await this.signAccessToken(user);

    return {
      success: true,
      data: {
        token,
        user: {
          id: user.id,
          name: user.name,
          email: user.email,
          role: user.role,
        },
      },
    };
  }

  async googleMobileLogin(accessToken: string) {
    if (!accessToken) {
      throw new BadRequestException('Google access token is required');
    }

    const googleRes = await fetch(
      `https://www.googleapis.com/oauth2/v3/userinfo?access_token=${encodeURIComponent(accessToken)}`,
      { signal: AbortSignal.timeout(8000) }
    );

    if (!googleRes.ok) {
      throw new UnauthorizedException('Invalid or expired Google token');
    }

    const googleUser = (await googleRes.json()) as {
      email?: string;
      name?: string;
      picture?: string;
      email_verified?: boolean;
    };

    const cleanEmail = normalizeAndValidateEmail(googleUser.email);
    if (!cleanEmail || !googleUser.email_verified) {
      throw new BadRequestException('Google account email is not verified');
    }

    const user = await this.oauthUpsert({
      email: cleanEmail,
      name: googleUser.name || 'Customer',
      image: googleUser.picture,
    });

    const token = await this.signAccessToken(user);
    return {
      success: true,
      data: {
        token,
        user: {
          id: user.id,
          name: user.name,
          email: user.email,
          role: user.role,
          image: user.image,
        },
      },
    };
  }

  async oauthUpsert(input: { email: string; name: string; image?: string }) {
    const cleanEmail = normalizeAndValidateEmail(input.email);
    if (!cleanEmail) {
      throw new BadRequestException('Valid email is required');
    }
    const placeholderPasswordHash = await bcrypt.hash(randomUUID(), 10);
    const dbUser = await this.userModel.findOneAndUpdate(
      { email: cleanEmail },
      {
        $setOnInsert: {
          name: input.name.trim() || 'Customer',
          email: cleanEmail,
          password: placeholderPasswordHash,
          role: 'customer',
        },
        ...(input.image ? { $set: { image: input.image } } : {}),
      },
      { upsert: true, returnDocument: 'after' }
    );

    return {
      id: dbUser._id.toString(),
      name: dbUser.name,
      email: dbUser.email,
      role: dbUser.role,
      image: dbUser.image,
    };
  }

  async forgotPassword(rawEmail: unknown) {
    const email = normalizeAndValidateEmail(rawEmail);
    if (!email) {
      throw new BadRequestException('A valid email address is required.');
    }

    const genericOk = {
      success: true,
      message: 'If this email is registered, a reset code has been sent.',
    };

    const user = await this.userModel
      .findOne({ email })
      .select('+resetOtpHash +resetOtpExpiresAt +resetOtpAttempts +resetOtpRequestedAt');

    // Never reveal whether an email exists
    if (!user) {
      return genericOk;
    }

    if (user.resetOtpRequestedAt) {
      const secondsSinceLast =
        (Date.now() - new Date(user.resetOtpRequestedAt).getTime()) / 1000;
      if (secondsSinceLast < 60) {
        const retryAfterSeconds = Math.ceil(60 - secondsSinceLast);
        throw new HttpException(
          {
            success: false,
            error: `Please wait ${retryAfterSeconds} seconds before requesting a new code.`,
            retryAfterSeconds,
          },
          HttpStatus.TOO_MANY_REQUESTS
        );
      }
    }

    const otp = String(randomInt(100000, 999999));
    user.resetOtpHash = createHash('sha256').update(otp).digest('hex');
    user.resetOtpExpiresAt = new Date(Date.now() + 10 * 60 * 1000);
    user.resetOtpAttempts = 0;
    user.resetOtpRequestedAt = new Date();
    await user.save();

    await enqueueOutboxEvent(this.outboxModel, {
      eventType: DomainEventType.NOTIFICATION_REQUESTED,
      producer: this.env.SERVICE_NAME,
      correlationId: getCorrelationId() || randomUUID(),
      payload: {
        channel: 'email',
        template: 'password_reset_otp',
        recipient: user.email,
        userId: user._id.toString(),
        data: { name: user.name, otp },
      },
    });

    return genericOk;
  }

  async verifyResetOtp(rawEmail: unknown, rawOtp: unknown) {
    const email = normalizeAndValidateEmail(rawEmail);
    const otp = typeof rawOtp === 'string' || typeof rawOtp === 'number' ? String(rawOtp).trim() : '';

    if (!email || otp.length !== 6) {
      throw new BadRequestException('Email and a 6-digit code are required.');
    }

    const user = await this.userModel
      .findOne({ email })
      .select('+resetOtpHash +resetOtpExpiresAt +resetOtpAttempts +resetOtpRequestedAt');

    if (!user || !user.resetOtpHash || !user.resetOtpExpiresAt) {
      throw new BadRequestException('Invalid or expired code. Please request a new one.');
    }

    if ((user.resetOtpAttempts ?? 0) >= MAX_OTP_ATTEMPTS) {
      throw new HttpException(
        {
          success: false,
          error: 'Too many failed attempts. Please request a new code.',
          locked: true,
        },
        HttpStatus.TOO_MANY_REQUESTS
      );
    }

    if (new Date() > new Date(user.resetOtpExpiresAt)) {
      throw new BadRequestException('Code has expired. Please request a new one.');
    }

    const submittedHash = createHash('sha256').update(otp).digest('hex');
    if (submittedHash !== user.resetOtpHash) {
      user.resetOtpAttempts = (user.resetOtpAttempts ?? 0) + 1;
      await user.save();
      const remaining = MAX_OTP_ATTEMPTS - user.resetOtpAttempts;
      throw new BadRequestException({
        success: false,
        error: `Incorrect code. ${remaining > 0 ? `${remaining} attempt${remaining !== 1 ? 's' : ''} remaining.` : 'Please request a new code.'}`,
        attemptsRemaining: remaining,
      });
    }

    user.resetOtpAttempts = 0;
    await user.save();

    const resetToken = await new SignJWT({
      id: user._id.toString(),
      email: user.email,
      purpose: 'password_reset',
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt()
      .setExpirationTime('10m')
      .sign(this.jwtSecretBytes);

    return { success: true, resetToken };
  }

  async resetPassword(resetToken: string, newPassword: string) {
    if (!resetToken || !newPassword) {
      throw new BadRequestException('Reset token and new password are required.');
    }
    if (newPassword.length < 8) {
      throw new BadRequestException('Password must be at least 8 characters.');
    }

    let userId = '';
    try {
      const { payload } = await jwtVerify(resetToken, this.jwtSecretBytes);
      if (payload.purpose !== 'password_reset' || typeof payload.id !== 'string') {
        throw new Error('Invalid purpose');
      }
      userId = payload.id;
    } catch {
      throw new UnauthorizedException(
        'Reset link has expired or is invalid. Please request a new one.'
      );
    }

    const user = await this.userModel
      .findById(userId)
      .select('+resetOtpHash +resetOtpExpiresAt +resetOtpAttempts +resetOtpRequestedAt');

    if (!user) {
      throw new NotFoundException('User not found.');
    }

    user.password = await bcrypt.hash(newPassword, 12);
    user.resetOtpHash = undefined;
    user.resetOtpExpiresAt = undefined;
    user.resetOtpAttempts = 0;
    user.resetOtpRequestedAt = undefined;
    await user.save();

    return {
      success: true,
      message: 'Password updated successfully. You can now log in.',
    };
  }

  async listAdmins() {
    const admins = await this.userModel
      .find({ role: { $in: ['admin', 'manager'] } })
      .select('name email role createdAt')
      .sort({ createdAt: -1 })
      .lean();
    return { admins };
  }

  async inviteAdmin(input: { email?: unknown; name?: unknown; role?: unknown }) {
    const cleanEmail = normalizeAndValidateEmail(input.email);
    const cleanName = typeof input.name === 'string' ? input.name.trim() : '';
    if (!cleanEmail || !cleanName) {
      throw new BadRequestException('Name and email are required');
    }

    const assignedRole = input.role === 'admin' ? 'admin' : 'manager';
    const existing = await this.userModel.findOne({ email: cleanEmail }).lean();
    if (existing) {
      throw new ConflictException('A user with this email already exists');
    }

    const tempPassword = generateTempPassword();
    const hashedPassword = await bcrypt.hash(tempPassword, 12);
    const newUser = await this.userModel.create({
      name: cleanName,
      email: cleanEmail,
      password: hashedPassword,
      role: assignedRole,
    });

    await enqueueOutboxEvent(this.outboxModel, {
      eventType: DomainEventType.NOTIFICATION_REQUESTED,
      producer: this.env.SERVICE_NAME,
      correlationId: getCorrelationId() || randomUUID(),
      payload: {
        channel: 'email',
        template: 'admin_invite',
        recipient: cleanEmail,
        userId: newUser._id.toString(),
        data: { name: cleanName, role: assignedRole, tempPassword },
      },
    });

    return {
      success: true,
      message: `Invitation queued for ${cleanEmail}`,
      admin: {
        id: newUser._id,
        name: newUser.name,
        email: newUser.email,
        role: newUser.role,
      },
    };
  }

  async resetAdminPassword(userId: string) {
    if (!userId) {
      throw new BadRequestException('User ID required');
    }
    const user = await this.userModel.findById(userId);
    if (!user) {
      throw new NotFoundException('User not found');
    }

    const tempPassword = generateTempPassword();
    user.password = await bcrypt.hash(tempPassword, 12);
    await user.save();

    await enqueueOutboxEvent(this.outboxModel, {
      eventType: DomainEventType.NOTIFICATION_REQUESTED,
      producer: this.env.SERVICE_NAME,
      correlationId: getCorrelationId() || randomUUID(),
      payload: {
        channel: 'email',
        template: 'admin_password_reset',
        recipient: user.email,
        userId: user._id.toString(),
        data: { name: user.name, tempPassword },
      },
    });

    return { success: true, message: `Password reset queued for ${user.email}` };
  }

  async deleteAdmin(userId: string, requestingUserId?: string) {
    if (!userId) {
      throw new BadRequestException('User ID required');
    }
    if (requestingUserId && userId === requestingUserId) {
      throw new BadRequestException('You cannot remove yourself');
    }
    await this.userModel.findByIdAndDelete(userId);
    return { success: true, message: 'Admin removed' };
  }
}

function generateTempPassword(): string {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  const bytes = randomBytes(12);
  let out = '';
  for (let i = 0; i < 12; i++) {
    out += alphabet[bytes[i]! % alphabet.length];
  }
  return out;
}
