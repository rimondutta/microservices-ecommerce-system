import nodemailer, { type Transporter } from 'nodemailer';
import { Expo, type ExpoPushMessage } from 'expo-server-sdk';
import {
  CORRELATION_ID_HEADER,
  INTERNAL_SERVICE_TOKEN_HEADER,
} from '@toyhourse/contracts';
import type { StructuredLogger } from '@toyhourse/logger';
import { getCorrelationId } from '@toyhourse/observability';
import {
  INTERNAL_TIMESTAMP_HEADER,
  signInternalServiceToken,
} from '@toyhourse/service-kit';
import type { NotificationEnv } from '../config/notification.env.js';

export interface NotificationDispatcher {
  sendEmail(params: {
    to: string;
    subject: string;
    html: string;
    text?: string;
  }): Promise<boolean>;
  sendPush(params: {
    tokens: string[];
    title: string;
    body: string;
    data?: Record<string, unknown>;
  }): Promise<boolean>;
  sendTelegram(text: string): Promise<boolean>;
  fetchUserPushProfile(userId: string): Promise<{
    tokens: string[];
    email?: string;
    name?: string;
  }>;
}

export class ExternalNotificationDispatcher implements NotificationDispatcher {
  private readonly expo = new Expo();
  private transporter: Transporter | null = null;

  constructor(
    private readonly env: NotificationEnv,
    private readonly logger: StructuredLogger
  ) {}

  private getTransporter(): Transporter | null {
    if (!this.env.EMAIL_HOST || !this.env.EMAIL_USER || !this.env.EMAIL_PASS) {
      return null;
    }
    if (!this.transporter) {
      this.transporter = nodemailer.createTransport({
        host: this.env.EMAIL_HOST,
        port: this.env.EMAIL_PORT,
        secure: this.env.EMAIL_PORT === 465,
        auth: {
          user: this.env.EMAIL_USER,
          pass: this.env.EMAIL_PASS,
        },
      });
    }
    return this.transporter;
  }

  async sendEmail(params: {
    to: string;
    subject: string;
    html: string;
    text?: string;
  }): Promise<boolean> {
    const transporter = this.getTransporter();
    if (!transporter || !params.to) {
      return false;
    }
    await transporter.sendMail({
      from: this.env.EMAIL_FROM,
      to: params.to,
      subject: params.subject,
      html: params.html,
      text: params.text,
    });
    return true;
  }

  async sendPush(params: {
    tokens: string[];
    title: string;
    body: string;
    data?: Record<string, unknown>;
  }): Promise<boolean> {
    const valid = params.tokens.filter((t) => Expo.isExpoPushToken(t));
    if (valid.length === 0) return false;

    const messages: ExpoPushMessage[] = valid.map((to) => ({
      to,
      sound: 'default',
      title: params.title,
      body: params.body,
      data: params.data,
    }));

    const chunks = this.expo.chunkPushNotifications(messages);
    for (const chunk of chunks) {
      await this.expo.sendPushNotificationsAsync(chunk);
    }
    return true;
  }

  async sendTelegram(text: string): Promise<boolean> {
    if (!this.env.TELEGRAM_BOT_TOKEN || !this.env.TELEGRAM_CHAT_ID) {
      return false;
    }
    const url = `https://api.telegram.org/bot${this.env.TELEGRAM_BOT_TOKEN}/sendMessage`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        chat_id: this.env.TELEGRAM_CHAT_ID,
        text,
        parse_mode: 'HTML',
      }),
    });
    if (!res.ok) {
      this.logger.warn('Telegram notification request failed', {
        status: res.status,
      });
      return false;
    }
    return true;
  }

  async fetchUserPushProfile(userId: string): Promise<{
    tokens: string[];
    email?: string;
    name?: string;
  }> {
    const path = `/api/users/internal/${encodeURIComponent(userId)}/push-tokens`;
    const correlationId = getCorrelationId() || `notif-${userId}`;
    const { token, timestamp } = signInternalServiceToken({
      secret: this.env.INTERNAL_SERVICE_SECRET,
      method: 'GET',
      path,
      correlationId,
    });

    try {
      const response = await fetch(
        `${this.env.USER_SERVICE_URL.replace(/\/+$/, '')}${path}`,
        {
          method: 'GET',
          headers: {
            [CORRELATION_ID_HEADER]: correlationId,
            [INTERNAL_SERVICE_TOKEN_HEADER]: token,
            [INTERNAL_TIMESTAMP_HEADER]: timestamp,
          },
        }
      );
      if (!response.ok) return { tokens: [] };
      const data = (await response.json()) as {
        tokens?: string[];
        email?: string;
        name?: string;
      };
      return {
        tokens: Array.isArray(data.tokens) ? data.tokens : [],
        email: data.email,
        name: data.name,
      };
    } catch {
      return { tokens: [] };
    }
  }
}
