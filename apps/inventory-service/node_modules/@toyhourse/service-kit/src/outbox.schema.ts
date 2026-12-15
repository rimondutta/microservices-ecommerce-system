import { randomUUID } from 'node:crypto';
import mongoose, { Connection, Model, Schema } from 'mongoose';
import type { DomainEventName } from '@toyhourse/contracts';

export interface OutboxEventDoc {
  _id: mongoose.Types.ObjectId;
  eventId: string;
  eventType: string;
  version: string;
  correlationId: string;
  producer: string;
  payload: Record<string, unknown>;
  status: 'pending' | 'published' | 'failed';
  attempts: number;
  lastError?: string;
  publishedAt?: Date;
  createdAt: Date;
}

const OutboxEventSchema = new Schema<OutboxEventDoc>(
  {
    eventId: { type: String, required: true, unique: true, index: true },
    eventType: { type: String, required: true, index: true },
    version: { type: String, default: '1.0' },
    correlationId: { type: String, required: true },
    producer: { type: String, required: true },
    payload: { type: Schema.Types.Mixed, required: true },
    status: {
      type: String,
      enum: ['pending', 'published', 'failed'],
      default: 'pending',
      index: true,
    },
    attempts: { type: Number, default: 0 },
    lastError: { type: String },
    publishedAt: { type: Date },
  },
  { timestamps: true }
);

OutboxEventSchema.index({ status: 1, createdAt: 1 });

export function getOutboxModel(conn: Connection): Model<OutboxEventDoc> {
  return (
    (conn.models.OutboxEvent as Model<OutboxEventDoc> | undefined) ??
    conn.model<OutboxEventDoc>('OutboxEvent', OutboxEventSchema)
  );
}

export async function enqueueOutboxEvent(
  outboxModel: Model<OutboxEventDoc>,
  params: {
    eventType: DomainEventName;
    producer: string;
    correlationId: string;
    payload: Record<string, unknown>;
  }
): Promise<OutboxEventDoc> {
  return outboxModel.create({
    eventId: randomUUID(),
    eventType: params.eventType,
    version: '1.0',
    correlationId: params.correlationId || randomUUID(),
    producer: params.producer,
    payload: params.payload,
    status: 'pending',
  });
}
