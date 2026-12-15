import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Connection } from 'mongoose';
import { Types } from 'mongoose';
import {
  DomainEventType,
  type DomainEventEnvelope,
} from '@toyhourse/contracts';
import type { StructuredLogger } from '@toyhourse/logger';
import type { NotificationEnv } from '../config/notification.env.js';
import {
  getNotificationModels,
  type NotificationModels,
  type NotificationType,
} from '../models/notification.schemas.js';
import type { NotificationDispatcher } from './notification.dispatcher.js';

export const NOTIFICATION_ENV = Symbol('NOTIFICATION_ENV');
export const NOTIFICATION_LOGGER = Symbol('NOTIFICATION_LOGGER');
export const NOTIFICATION_MONGO_CONN = Symbol('NOTIFICATION_MONGO_CONN');
export const NOTIFICATION_DISPATCHER = Symbol('NOTIFICATION_DISPATCHER');

const STATUS_TO_TYPE: Record<string, NotificationType> = {
  processing: 'order_processing',
  shipped: 'order_shipped',
  delivered: 'order_delivered',
  cancelled: 'order_cancelled',
};

@Injectable()
export class NotificationService {
  private readonly models: NotificationModels;

  constructor(
    @Inject(NOTIFICATION_ENV) private readonly env: NotificationEnv,
    @Inject(NOTIFICATION_LOGGER) private readonly logger: StructuredLogger,
    @Inject(NOTIFICATION_MONGO_CONN) private readonly mongoConn: Connection,
    @Inject(NOTIFICATION_DISPATCHER)
    private readonly dispatcher: NotificationDispatcher
  ) {
    this.models = getNotificationModels(this.mongoConn);
  }

  async listUserNotifications(userId: string, page = 1, limit = 20) {
    if (!Types.ObjectId.isValid(userId)) {
      throw new BadRequestException('Invalid user ID');
    }
    const safePage = Math.max(1, page);
    const safeLimit = Math.min(50, Math.max(1, limit));
    const skip = (safePage - 1) * safeLimit;
    const filter = { user: new Types.ObjectId(userId) };

    const [items, total] = await Promise.all([
      this.models.Notification.find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(safeLimit)
        .lean(),
      this.models.Notification.countDocuments(filter),
    ]);

    return {
      success: true,
      data: items.map((n) => ({
        _id: String(n._id),
        title: n.title,
        body: n.body,
        type: n.type,
        read: n.read,
        orderId: n.order ? String(n.order) : null,
        createdAt:
          n.createdAt instanceof Date ? n.createdAt.toISOString() : undefined,
      })),
      pagination: {
        page: safePage,
        limit: safeLimit,
        total,
        totalPages: Math.ceil(total / safeLimit),
        hasMore: skip + safeLimit < total,
      },
    };
  }

  async getUnreadCount(userId: string) {
    if (!Types.ObjectId.isValid(userId)) {
      throw new BadRequestException('Invalid user ID');
    }
    const count = await this.models.Notification.countDocuments({
      user: new Types.ObjectId(userId),
      read: false,
    });
    return { success: true, count };
  }

  async markAllAsRead(userId: string) {
    if (!Types.ObjectId.isValid(userId)) {
      throw new BadRequestException('Invalid user ID');
    }
    const result = await this.models.Notification.updateMany(
      { user: new Types.ObjectId(userId), read: false },
      { $set: { read: true } }
    );
    return { success: true, updated: result.modifiedCount ?? 0 };
  }

  async markOneAsRead(id: string, userId: string) {
    if (!Types.ObjectId.isValid(id) || !Types.ObjectId.isValid(userId)) {
      throw new BadRequestException('Invalid ID');
    }
    const updated = await this.models.Notification.findOneAndUpdate(
      { _id: new Types.ObjectId(id), user: new Types.ObjectId(userId) },
      { $set: { read: true } },
      { new: true }
    ).lean();
    if (!updated) {
      throw new NotFoundException('Notification not found.');
    }
    return {
      success: true,
      data: {
        _id: String(updated._id),
        read: updated.read,
      },
    };
  }

  private async runChannelOnce(
    eventId: string,
    channel: 'email' | 'push' | 'telegram' | 'inbox',
    recipient: string | undefined,
    fn: () => Promise<boolean>
  ): Promise<void> {
    const existing = await this.models.DeliveryLog.findOne({
      eventId,
      channel,
    }).lean();
    if (existing) return;

    try {
      const sent = await fn();
      await this.models.DeliveryLog.create({
        eventId,
        channel,
        recipient,
        status: sent ? 'sent' : 'skipped',
        deliveredAt: new Date(),
      }).catch(() => {});
    } catch (err) {
      this.logger.warn(`Channel "${channel}" delivery failed`, {
        eventId,
        error: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  }

  async handleDomainEvent(
    envelope: DomainEventEnvelope<Record<string, unknown>>
  ): Promise<void> {
    const payload = envelope.payload || {};

    if (envelope.eventType === DomainEventType.NOTIFICATION_REQUESTED) {
      const template = String(payload.template || '');
      const recipient =
        typeof payload.recipient === 'string' ? payload.recipient : '';
      const data = (payload.data as Record<string, unknown> | undefined) || {};

      if (payload.channel === 'email' && recipient) {
        const subject =
          template === 'password_reset_otp'
            ? 'Your Password Reset Verification Code'
            : template === 'admin_invite'
              ? 'Admin Invitation - Toy Hourse'
              : 'Notification from Toy Hourse';
        const html =
          template === 'password_reset_otp'
            ? `<p>Hello ${String(data.name || 'Customer')},</p><p>Your verification code is: <strong>${String(data.otp || '')}</strong> (valid for ${String(data.expiresInMinutes || 10)} minutes).</p>`
            : `<p>${JSON.stringify(data)}</p>`;

        await this.runChannelOnce(envelope.eventId, 'email', recipient, () =>
          this.dispatcher.sendEmail({ to: recipient, subject, html })
        );
      }
      return;
    }

    const orderId =
      typeof payload.orderId === 'string' ? payload.orderId : undefined;
    const userId =
      typeof payload.userId === 'string' && Types.ObjectId.isValid(payload.userId)
        ? payload.userId
        : undefined;
    const customerEmail =
      typeof payload.customerEmail === 'string'
        ? payload.customerEmail
        : undefined;
    const invoiceNumber =
      typeof payload.invoiceNumber === 'string' ? payload.invoiceNumber : '';

    let title = '';
    let body = '';
    let notifType: NotificationType = 'general';

    if (envelope.eventType === DomainEventType.ORDER_CREATED) {
      title = 'Order Placed Successfully';
      body = `Your order ${invoiceNumber || orderId || ''} totaling ৳${String(payload.totalAmount ?? '')} has been received.`;
      notifType = 'order_processing';

      await this.runChannelOnce(
        envelope.eventId,
        'telegram',
        this.env.TELEGRAM_CHAT_ID || 'telegram',
        () =>
          this.dispatcher.sendTelegram(
            `<b>New Order</b> ${invoiceNumber || orderId || ''}\nCustomer: ${String(payload.customerName || 'Guest')}\nTotal: ৳${String(payload.totalAmount ?? '')}`
          )
      );
    } else if (envelope.eventType === DomainEventType.ORDER_CONFIRMED) {
      title = 'Order Confirmed';
      body = `Payment verified! Your order ${invoiceNumber || orderId || ''} is confirmed and being prepared.`;
      notifType = 'order_confirmed';
    } else if (envelope.eventType === DomainEventType.ORDER_STATUS_UPDATED) {
      const status = String(payload.fulfillmentStatus || '');
      title = `Order ${status.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())}`;
      body = `Your order ${orderId || ''} status has been updated to ${status}.`;
      notifType = STATUS_TO_TYPE[status] ?? 'general';
    } else if (envelope.eventType === DomainEventType.ORDER_CANCELLED) {
      title = 'Order Cancelled';
      body = `Your order ${orderId || ''} was cancelled (${String(payload.reason || 'cancelled')}).`;
      notifType = 'order_cancelled';
    } else {
      return;
    }

    if (userId) {
      await this.runChannelOnce(envelope.eventId, 'inbox', userId, async () => {
        await this.models.Notification.create({
          user: new Types.ObjectId(userId),
          order:
            orderId && Types.ObjectId.isValid(orderId)
              ? new Types.ObjectId(orderId)
              : undefined,
          title,
          body,
          type: notifType,
          read: false,
        });
        return true;
      });

      await this.runChannelOnce(envelope.eventId, 'push', userId, async () => {
        const profile = await this.dispatcher.fetchUserPushProfile(userId);
        return this.dispatcher.sendPush({
          tokens: profile.tokens,
          title,
          body,
          data: { orderId, type: notifType },
        });
      });
    }

    if (customerEmail) {
      await this.runChannelOnce(
        envelope.eventId,
        'email',
        customerEmail,
        () =>
          this.dispatcher.sendEmail({
            to: customerEmail,
            subject: `${title} - Toy Hourse`,
            html: `<p>${body}</p>`,
          })
      );
    }
  }
}
