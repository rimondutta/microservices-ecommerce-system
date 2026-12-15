import { Connection, Model, Schema, Types } from 'mongoose';

export interface ProcessedEventDoc {
  _id: Types.ObjectId;
  eventId: string;
  consumerGroup: string;
  eventType: string;
  processedAt: Date;
}

const ProcessedEventSchema = new Schema<ProcessedEventDoc>(
  {
    eventId: { type: String, required: true },
    consumerGroup: { type: String, required: true },
    eventType: { type: String, required: true },
    processedAt: { type: Date, default: Date.now, expires: 30 * 24 * 60 * 60 },
  },
  { collection: 'processed_events' }
);

ProcessedEventSchema.index(
  { eventId: 1, consumerGroup: 1 },
  { unique: true }
);

export function getProcessedEventModel(
  conn: Connection
): Model<ProcessedEventDoc> {
  return (
    (conn.models.ProcessedEvent as Model<ProcessedEventDoc> | undefined) ??
    conn.model<ProcessedEventDoc>('ProcessedEvent', ProcessedEventSchema)
  );
}

/**
 * Checks idempotency before or after handling a RabbitMQ event.
 * Returns `true` if this consumer group has already processed `eventId`.
 */
export async function isEventAlreadyProcessed(
  model: Model<ProcessedEventDoc>,
  eventId: string,
  consumerGroup: string
): Promise<boolean> {
  const found = await model
    .findOne({ eventId, consumerGroup })
    .select('_id')
    .lean();
  return Boolean(found);
}

export async function markEventProcessed(
  model: Model<ProcessedEventDoc>,
  params: { eventId: string; consumerGroup: string; eventType: string }
): Promise<boolean> {
  try {
    await model.create({
      eventId: params.eventId,
      consumerGroup: params.consumerGroup,
      eventType: params.eventType,
      processedAt: new Date(),
    });
    return true;
  } catch (err) {
    if ((err as { code?: number })?.code === 11000) {
      return false;
    }
    throw err;
  }
}
