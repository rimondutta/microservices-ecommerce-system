import { Connection, Model, Schema, Types } from 'mongoose';
import type {
  FulfillmentStatus,
  OrderSource,
  PaymentMethod,
  PaymentStatus,
  ShippingZone,
} from '@toyhourse/contracts';

export interface OrderItemDoc {
  productId: Types.ObjectId;
  variantId?: Types.ObjectId;
  variantOptions?: Record<string, string>;
  title: string;
  price: number;
  quantity: number;
  imageUrl?: string;
}

export interface TimelineEntryDoc {
  status: string;
  timestamp: Date;
  note?: string;
  actor?: string;
}

export interface OrderDoc {
  _id: Types.ObjectId;
  userId?: Types.ObjectId;
  customerName: string;
  customerEmail?: string;
  shippingAddress: {
    name?: string;
    email?: string;
    phone: string;
    addressLine1: string;
    city: string;
    postcode?: string;
    country: string;
  };
  items: OrderItemDoc[];
  paymentMethod: PaymentMethod;
  paymentStatus: PaymentStatus;
  paymentIntentId?: string;
  fulfillmentStatus: FulfillmentStatus;
  courierName?: string;
  trackingId?: string;
  trackingUrl?: string;
  courierStatus?: string;
  courierConsignmentId?: string;
  shippingZone: ShippingZone;
  shippingCost: number;
  couponCode?: string;
  discountAmount: number;
  totalAmount: number;
  notes?: string;
  source: OrderSource;
  invoiceNumber?: string;
  guestAccessTokenHash?: string;
  timeline: TimelineEntryDoc[];
  createdAt: Date;
  updatedAt: Date;
}

export interface CounterDoc {
  _id: string;
  seq: number;
}

export interface CouponDoc {
  _id: Types.ObjectId;
  code: string;
  discountType: 'percentage' | 'fixed';
  discountValue: number;
  minOrderAmount: number;
  maxUses: number;
  usedCount: number;
  isActive: boolean;
  expiresAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CourierConfigDoc {
  name: string;
  code: string;
  apiKey?: string;
  apiSecret?: string;
  webhookSecret?: string;
  trackingUrlPattern?: string;
  enabled: boolean;
  notes?: string;
}

export interface SettingsDoc {
  key: string;
  shipping: {
    insideDhakaRate: number;
    outsideDhakaRate: number;
    freeShippingEnabled: boolean;
    freeShippingMinOrder: number;
    freeShippingZone: 'inside_dhaka' | 'outside_dhaka' | 'all';
  };
  couriers: CourierConfigDoc[];
}

export interface IdempotencyRecordDoc {
  key: string;
  orderId: Types.ObjectId;
  createdAt: Date;
}

const OrderItemSchema = new Schema<OrderItemDoc>(
  {
    productId: { type: Schema.Types.ObjectId, required: true },
    variantId: { type: Schema.Types.ObjectId },
    variantOptions: { type: Map, of: String },
    title: { type: String, required: true },
    price: { type: Number, required: true, min: 0 },
    quantity: { type: Number, required: true, min: 1 },
    imageUrl: { type: String },
  },
  { _id: false }
);

const OrderSchema = new Schema<OrderDoc>(
  {
    userId: { type: Schema.Types.ObjectId },
    customerName: { type: String, required: true, trim: true },
    customerEmail: { type: String, trim: true, lowercase: true },
    shippingAddress: {
      name: { type: String },
      email: { type: String },
      phone: { type: String, required: true },
      addressLine1: { type: String, required: true },
      city: { type: String, required: true },
      postcode: { type: String },
      country: { type: String, required: true, default: 'Bangladesh' },
    },
    items: { type: [OrderItemSchema], required: true },
    paymentMethod: {
      type: String,
      enum: ['cod', 'card', 'bkash'],
      default: 'cod',
    },
    paymentStatus: {
      type: String,
      enum: ['pending', 'paid', 'failed', 'refunded'],
      default: 'pending',
    },
    paymentIntentId: { type: String },
    fulfillmentStatus: {
      type: String,
      enum: ['unfulfilled', 'processing', 'shipped', 'delivered', 'cancelled'],
      default: 'unfulfilled',
    },
    courierName: { type: String },
    trackingId: { type: String },
    trackingUrl: { type: String },
    courierStatus: { type: String },
    courierConsignmentId: { type: String },
    shippingZone: {
      type: String,
      enum: ['inside_dhaka', 'outside_dhaka'],
      default: 'inside_dhaka',
    },
    shippingCost: { type: Number, default: 0, min: 0 },
    couponCode: { type: String },
    discountAmount: { type: Number, default: 0, min: 0 },
    totalAmount: { type: Number, required: true, min: 0 },
    notes: { type: String },
    source: {
      type: String,
      enum: ['web', 'ai_agent', 'mobile'],
      default: 'web',
    },
    invoiceNumber: { type: String, unique: true, sparse: true },
    guestAccessTokenHash: { type: String, index: true },
    timeline: [
      {
        status: { type: String, required: true },
        timestamp: { type: Date, default: Date.now },
        note: { type: String },
        actor: { type: String },
      },
    ],
  },
  { timestamps: true }
);

OrderSchema.index({ createdAt: -1 });
OrderSchema.index({ fulfillmentStatus: 1, createdAt: -1 });
OrderSchema.index({ paymentStatus: 1, createdAt: -1 });
OrderSchema.index({ userId: 1, createdAt: -1 });
OrderSchema.index({ 'shippingAddress.phone': 1 });

const CounterSchema = new Schema<CounterDoc>({
  _id: { type: String, required: true },
  seq: { type: Number, default: 0 },
});

const CouponSchema = new Schema<CouponDoc>(
  {
    code: { type: String, required: true, unique: true, uppercase: true, trim: true },
    discountType: { type: String, enum: ['percentage', 'fixed'], default: 'percentage' },
    discountValue: { type: Number, required: true, min: 0 },
    minOrderAmount: { type: Number, default: 0, min: 0 },
    maxUses: { type: Number, default: 0, min: 0 },
    usedCount: { type: Number, default: 0, min: 0 },
    isActive: { type: Boolean, default: true },
    expiresAt: { type: Date, default: null },
  },
  { timestamps: true }
);

const SettingsSchema = new Schema<SettingsDoc>(
  {
    key: { type: String, default: 'global', unique: true },
    shipping: {
      insideDhakaRate: { type: Number, default: 120 },
      outsideDhakaRate: { type: Number, default: 150 },
      freeShippingEnabled: { type: Boolean, default: false },
      freeShippingMinOrder: { type: Number, default: 0 },
      freeShippingZone: {
        type: String,
        enum: ['inside_dhaka', 'outside_dhaka', 'all'],
        default: 'all',
      },
    },
    couriers: [
      {
        name: { type: String, required: true },
        code: { type: String, required: true },
        apiKey: { type: String, default: '' },
        apiSecret: { type: String, default: '' },
        webhookSecret: { type: String, default: '' },
        trackingUrlPattern: { type: String, default: '' },
        enabled: { type: Boolean, default: false },
        notes: { type: String, default: '' },
      },
    ],
  },
  { timestamps: true, collection: 'settings' }
);

const IdempotencyRecordSchema = new Schema<IdempotencyRecordDoc>({
  key: { type: String, required: true, unique: true },
  orderId: { type: Schema.Types.ObjectId, required: true },
  createdAt: { type: Date, default: Date.now, expires: 86400 },
});

export interface OrderModels {
  Order: Model<OrderDoc>;
  Counter: Model<CounterDoc>;
  Coupon: Model<CouponDoc>;
  Settings: Model<SettingsDoc>;
  IdempotencyRecord: Model<IdempotencyRecordDoc>;
}

export function getOrderModels(conn: Connection): OrderModels {
  return {
    Order: (conn.models.Order as Model<OrderDoc>) || conn.model<OrderDoc>('Order', OrderSchema),
    Counter:
      (conn.models.Counter as Model<CounterDoc>) ||
      conn.model<CounterDoc>('Counter', CounterSchema),
    Coupon:
      (conn.models.Coupon as Model<CouponDoc>) || conn.model<CouponDoc>('Coupon', CouponSchema),
    Settings:
      (conn.models.Settings as Model<SettingsDoc>) ||
      conn.model<SettingsDoc>('Settings', SettingsSchema),
    IdempotencyRecord:
      (conn.models.IdempotencyRecord as Model<IdempotencyRecordDoc>) ||
      conn.model<IdempotencyRecordDoc>('IdempotencyRecord', IdempotencyRecordSchema),
  };
}
