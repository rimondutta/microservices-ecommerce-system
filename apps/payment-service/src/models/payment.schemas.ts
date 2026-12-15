import { Connection, Model, Schema, Types } from 'mongoose';

export type PaymentTxStatus =
  | 'PENDING'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'AMOUNT_MISMATCH'
  | 'REFUNDED'
  | 'PARTIALLY_REFUNDED';

export interface PaymentTransactionDoc {
  _id: Types.ObjectId;
  orderId?: string;
  userId?: string;
  provider: 'stripe';
  providerIntentId: string;
  clientSecret?: string;
  idempotencyKey?: string;
  amountBdt: number;
  amountCents: number;
  currency: string;
  status: PaymentTxStatus;
  refundedCents: number;
  failureReason?: string;
  metadata?: Record<string, string>;
  paidAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface ProcessedWebhookEventDoc {
  _id: Types.ObjectId;
  eventId: string;
  eventType: string;
  providerIntentId?: string;
  orderId?: string;
  outcome: 'processed' | 'ignored' | 'mismatch';
  processedAt: Date;
}

const PaymentTransactionSchema = new Schema<PaymentTransactionDoc>(
  {
    orderId: { type: String, index: true },
    userId: { type: String, index: true },
    provider: { type: String, enum: ['stripe'], default: 'stripe' },
    providerIntentId: { type: String, required: true, unique: true },
    clientSecret: { type: String },
    idempotencyKey: { type: String, unique: true, sparse: true },
    amountBdt: { type: Number, required: true, min: 0 },
    amountCents: { type: Number, required: true, min: 0 },
    currency: { type: String, default: 'usd' },
    status: {
      type: String,
      enum: [
        'PENDING',
        'SUCCEEDED',
        'FAILED',
        'AMOUNT_MISMATCH',
        'REFUNDED',
        'PARTIALLY_REFUNDED',
      ],
      default: 'PENDING',
    },
    refundedCents: { type: Number, default: 0, min: 0 },
    failureReason: { type: String },
    metadata: { type: Map, of: String },
    paidAt: { type: Date },
  },
  { timestamps: true, collection: 'payment_transactions' }
);

PaymentTransactionSchema.index({ orderId: 1, status: 1 });

const ProcessedWebhookEventSchema = new Schema<ProcessedWebhookEventDoc>(
  {
    eventId: { type: String, required: true, unique: true },
    eventType: { type: String, required: true },
    providerIntentId: { type: String },
    orderId: { type: String },
    outcome: {
      type: String,
      enum: ['processed', 'ignored', 'mismatch'],
      default: 'processed',
    },
    processedAt: { type: Date, default: Date.now },
  },
  { collection: 'processed_webhook_events' }
);

export interface PaymentModels {
  PaymentTransaction: Model<PaymentTransactionDoc>;
  ProcessedWebhookEvent: Model<ProcessedWebhookEventDoc>;
}

export function getPaymentModels(conn: Connection): PaymentModels {
  return {
    PaymentTransaction:
      (conn.models.PaymentTransaction as Model<PaymentTransactionDoc>) ||
      conn.model<PaymentTransactionDoc>(
        'PaymentTransaction',
        PaymentTransactionSchema
      ),
    ProcessedWebhookEvent:
      (conn.models.ProcessedWebhookEvent as Model<ProcessedWebhookEventDoc>) ||
      conn.model<ProcessedWebhookEventDoc>(
        'ProcessedWebhookEvent',
        ProcessedWebhookEventSchema
      ),
  };
}
