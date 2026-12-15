import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import type { Connection, Model } from 'mongoose';
import {
  DomainEventType,
  ProductSyncPayload,
  ReserveInventoryRequest,
  ReserveInventoryRequestSchema,
} from '@toyhourse/contracts';
import type { StructuredLogger } from '@toyhourse/logger';
import { getCorrelationId } from '@toyhourse/observability';
import { enqueueOutboxEvent, getOutboxModel, OutboxEventDoc } from '@toyhourse/service-kit';
import type { InventoryEnv } from '../config/inventory.env.js';
import {
  getInventoryModels,
  StockItemDoc,
  StockReservationDoc,
} from '../models/inventory.schemas.js';

export const INVENTORY_ENV = 'INVENTORY_ENV';
export const INVENTORY_LOGGER = 'INVENTORY_LOGGER';
export const INVENTORY_MONGO_CONN = 'INVENTORY_MONGO_CONN';

@Injectable()
export class InventoryService implements OnModuleInit, OnModuleDestroy {
  private readonly stockModel: Model<StockItemDoc>;
  private readonly reservationModel: Model<StockReservationDoc>;
  private readonly outboxModel: Model<OutboxEventDoc>;
  private sweepTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    @Inject(INVENTORY_ENV) private readonly env: InventoryEnv,
    @Inject(INVENTORY_LOGGER) private readonly logger: StructuredLogger,
    @Inject(INVENTORY_MONGO_CONN) mongoConn: Connection
  ) {
    const models = getInventoryModels(mongoConn);
    this.stockModel = models.StockItem;
    this.reservationModel = models.StockReservation;
    this.outboxModel = getOutboxModel(mongoConn);
  }

  onModuleInit(): void {
    if (this.env.NODE_ENV !== 'test') {
      this.sweepTimer = setInterval(() => {
        this.sweepExpiredReservations().catch((err) =>
          this.logger.warn('Reservation expiry sweep failed', {
            error: err instanceof Error ? err.message : String(err),
          })
        );
      }, 60_000);
      this.sweepTimer.unref();
    }
  }

  onModuleDestroy(): void {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
  }

  async checkAvailability(
    items: Array<{ productId: string; variantId?: string; quantity: number }>
  ) {
    const results = await Promise.all(
      items.map(async (item) => {
        const stock = await this.stockModel
          .findOne({
            productId: item.productId,
            variantId: item.variantId ?? null,
            isActive: true,
          })
          .lean();
        const availableQty = stock?.availableQty ?? 0;
        return {
          productId: item.productId,
          variantId: item.variantId ?? null,
          requestedQty: item.quantity,
          availableQty,
          inStock: availableQty >= item.quantity,
        };
      })
    );
    return {
      available: results.every((r) => r.inStock),
      items: results,
    };
  }

  /**
   * Atomically reserves stock across all items with deterministic ordering,
   * idempotency protection, and automatic rollback if any item lacks stock.
   */
  async reserveStock(rawInput: unknown) {
    const parsed = ReserveInventoryRequestSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten().fieldErrors);
    }

    const dto: ReserveInventoryRequest = parsed.data;

    // 1. Idempotency check
    const existing = await this.reservationModel
      .findOne({
        $or: [{ orderId: dto.orderId }, { idempotencyKey: dto.idempotencyKey }],
      })
      .lean();

    if (existing) {
      if (existing.status === 'RESERVED' || existing.status === 'COMMITTED') {
        return {
          success: true,
          idempotent: true,
          reservationId: existing._id.toString(),
          orderId: existing.orderId,
          status: existing.status,
          expiresAt: existing.expiresAt,
        };
      }
      throw new ConflictException(
        `Reservation for order ${dto.orderId} already exists in state ${existing.status}`
      );
    }

    // 2. Sort deterministically to eliminate cross-item lock contention
    const sortedItems = [...dto.items].sort((a, b) =>
      `${a.productId}:${a.variantId ?? ''}`.localeCompare(
        `${b.productId}:${b.variantId ?? ''}`
      )
    );

    const reserved: Array<{
      productId: string;
      variantId?: string;
      quantity: number;
      availableQty: number;
    }> = [];

    try {
      for (const item of sortedItems) {
        const updated = await this.stockModel.findOneAndUpdate(
          {
            productId: item.productId,
            variantId: item.variantId ?? null,
            isActive: true,
            availableQty: { $gte: item.quantity },
          },
          {
            $inc: {
              availableQty: -item.quantity,
              reservedQty: item.quantity,
            },
          },
          { returnDocument: 'after' }
        );

        if (!updated) {
          await this.rollbackReservedItems(reserved);
          throw new ConflictException(
            `Insufficient stock for product ${item.productId}${item.variantId ? ` (variant ${item.variantId})` : ''}`
          );
        }

        reserved.push({
          productId: item.productId,
          variantId: item.variantId,
          quantity: item.quantity,
          availableQty: updated.availableQty,
        });
      }

      const ttlSeconds = dto.ttlSeconds || this.env.RESERVATION_TTL_SECONDS;
      const expiresAt = new Date(Date.now() + ttlSeconds * 1000);

      const reservation = await this.reservationModel.create({
        orderId: dto.orderId,
        idempotencyKey: dto.idempotencyKey,
        status: 'RESERVED',
        items: sortedItems,
        expiresAt,
      });

      await enqueueOutboxEvent(this.outboxModel, {
        eventType: DomainEventType.STOCK_RESERVED,
        producer: this.env.SERVICE_NAME,
        correlationId: getCorrelationId() || randomUUID(),
        payload: {
          orderId: dto.orderId,
          reservationId: reservation._id.toString(),
          expiresAt: expiresAt.toISOString(),
          items: reserved,
        },
      });

      return {
        success: true,
        idempotent: false,
        reservationId: reservation._id.toString(),
        orderId: dto.orderId,
        status: 'RESERVED',
        expiresAt,
      };
    } catch (err) {
      if (!(err instanceof ConflictException)) {
        await this.rollbackReservedItems(reserved);
      }
      throw err;
    }
  }

  /**
   * Commits a reserved stock hold (moves reservedQty -> soldCount).
   */
  async commitReservation(orderId: string) {
    const reservation = await this.reservationModel.findOneAndUpdate(
      { orderId, status: 'RESERVED' },
      { $set: { status: 'COMMITTED' } },
      { returnDocument: 'before' }
    );

    if (!reservation) {
      const existing = await this.reservationModel.findOne({ orderId }).lean();
      if (existing?.status === 'COMMITTED') {
        return { success: true, idempotent: true, status: 'COMMITTED' };
      }
      throw new NotFoundException(`No active reservation found for order ${orderId}`);
    }

    for (const item of reservation.items) {
      await this.stockModel.updateOne(
        { productId: item.productId, variantId: item.variantId ?? null },
        {
          $inc: {
            reservedQty: -item.quantity,
            soldCount: item.quantity,
          },
        }
      );
    }

    return { success: true, idempotent: false, status: 'COMMITTED' };
  }

  /**
   * Releases a RESERVED or COMMITTED stock hold (compensation on payment failure / cancellation).
   */
  async releaseReservation(orderId: string, reason = 'order_cancelled') {
    const reservation = await this.reservationModel.findOneAndUpdate(
      { orderId, status: { $in: ['RESERVED', 'COMMITTED'] } },
      {
        $set: {
          status: reason === 'reservation_expired' ? 'EXPIRED' : 'RELEASED',
          reason,
        },
      },
      { returnDocument: 'before' }
    );

    if (!reservation) {
      return { success: true, idempotent: true, released: false };
    }

    const wasCommitted = reservation.status === 'COMMITTED';
    const releasedItems: Array<{
      productId: string;
      variantId?: string;
      quantity: number;
      availableQty: number;
    }> = [];

    for (const item of reservation.items) {
      const inc: Record<string, number> = { availableQty: item.quantity };
      if (wasCommitted) {
        inc.soldCount = -item.quantity;
      } else {
        inc.reservedQty = -item.quantity;
      }

      const updated = await this.stockModel.findOneAndUpdate(
        { productId: item.productId, variantId: item.variantId ?? null },
        { $inc: inc },
        { returnDocument: 'after' }
      );

      releasedItems.push({
        productId: item.productId,
        variantId: item.variantId,
        quantity: item.quantity,
        availableQty: updated?.availableQty ?? item.quantity,
      });
    }

    await enqueueOutboxEvent(this.outboxModel, {
      eventType: DomainEventType.STOCK_RELEASED,
      producer: this.env.SERVICE_NAME,
      correlationId: getCorrelationId() || randomUUID(),
      payload: {
        orderId,
        reservationId: reservation._id.toString(),
        reason,
        items: releasedItems,
      },
    });

    this.logger.info('Stock reservation released', { orderId, reason });
    return { success: true, idempotent: false, released: true };
  }

  async sweepExpiredReservations(): Promise<{ expiredCount: number }> {
    const expired = await this.reservationModel
      .find({ status: 'RESERVED', expiresAt: { $lte: new Date() } })
      .select('orderId')
      .limit(100)
      .lean();

    let count = 0;
    for (const res of expired) {
      const out = await this.releaseReservation(res.orderId, 'reservation_expired');
      if (out.released) count += 1;
    }
    return { expiredCount: count };
  }

  async syncFromCatalog(payload: ProductSyncPayload) {
    if (!payload.hasVariations) {
      await this.stockModel.updateOne(
        { productId: payload.productId, variantId: null },
        {
          $setOnInsert: { reservedQty: 0, soldCount: 0 },
          $set: {
            availableQty: Math.max(0, payload.inventory),
            isActive: payload.isPublished,
          },
        },
        { upsert: true }
      );
    } else {
      for (const v of payload.variants) {
        await this.stockModel.updateOne(
          { productId: payload.productId, variantId: v.variantId },
          {
            $setOnInsert: { reservedQty: 0, soldCount: 0 },
            $set: {
              sku: v.sku ?? '',
              availableQty: Math.max(0, v.stock),
              isActive: payload.isPublished && v.isActive !== false,
            },
          },
          { upsert: true }
        );
      }
    }
    return { success: true };
  }

  private async rollbackReservedItems(
    reserved: Array<{ productId: string; variantId?: string; quantity: number }>
  ): Promise<void> {
    for (const item of reserved) {
      await this.stockModel
        .updateOne(
          { productId: item.productId, variantId: item.variantId ?? null },
          {
            $inc: {
              availableQty: item.quantity,
              reservedQty: -item.quantity,
            },
          }
        )
        .catch((err) =>
          this.logger.error('Rollback failure for stock item', err, item)
        );
    }
  }
}
