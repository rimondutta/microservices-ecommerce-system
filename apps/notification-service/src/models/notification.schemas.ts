import { Connection, Model, Schema, Types } from 'mongoose';

export type NotificationType =
  | 'order_processing'
  | 'order_confirmed'
  | 'order_shipped'
  | 'order_out_for_delivery'
  | 'order_delivered'
  | 'order_cancelled'
  | 'general';

export interface NotificationDoc {
  _id: Types.ObjectId;
  user: Types.ObjectId;
  order?: Types.ObjectId;
  title: string;
  body: string;
  type: NotificationType;
  read: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface NotificationDeliveryLogDoc {
  _id: Types.ObjectId;
  eventId: string;
  channel: 'email' | 'push' | 'telegram' | 'inbox';
  recipient?: string;
  status: 'sent' | 'skipped' | 'failed';
  error?: string;
  deliveredAt: Date;
}

const NotificationSchema = new Schema<NotificationDoc>(
  {
    user: { type: Schema.Types.ObjectId, required: true, index: true },
    order: { type: Schema.Types.ObjectId },
    title: { type: String, required: true },
    body: { type: String, required: true },
    type: {
      type: String,
      enum: [
        'order_processing',
        'order_confirmed',
        'order_shipped',
        'order_out_for_delivery',
        'order_delivered',
        'order_cancelled',
        'general',
      ],
      default: 'general',
    },
    read: { type: Boolean, default: false },
  },
  { timestamps: true, collection: 'notifications' }
);

NotificationSchema.index({ user: 1, createdAt: -1 });

const NotificationDeliveryLogSchema = new Schema<NotificationDeliveryLogDoc>(
  {
    eventId: { type: String, required: true },
    channel: {
      type: String,
      enum: ['email', 'push', 'telegram', 'inbox'],
      required: true,
    },
    recipient: { type: String },
    status: {
      type: String,
      enum: ['sent', 'skipped', 'failed'],
      default: 'sent',
    },
    error: { type: String },
    deliveredAt: { type: Date, default: Date.now, expires: 30 * 24 * 60 * 60 },
  },
  { collection: 'notification_delivery_logs' }
);

NotificationDeliveryLogSchema.index({ eventId: 1, channel: 1 }, { unique: true });

export interface NotificationModels {
  Notification: Model<NotificationDoc>;
  DeliveryLog: Model<NotificationDeliveryLogDoc>;
}

export function getNotificationModels(conn: Connection): NotificationModels {
  return {
    Notification:
      (conn.models.Notification as Model<NotificationDoc>) ||
      conn.model<NotificationDoc>('Notification', NotificationSchema),
    DeliveryLog:
      (conn.models.NotificationDeliveryLog as Model<NotificationDeliveryLogDoc>) ||
      conn.model<NotificationDeliveryLogDoc>(
        'NotificationDeliveryLog',
        NotificationDeliveryLogSchema
      ),
  };
}
