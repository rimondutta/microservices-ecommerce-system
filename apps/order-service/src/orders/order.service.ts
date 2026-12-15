import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Connection } from 'mongoose';
import { Model, Types } from 'mongoose';
import {
  CreateOrderRequestSchema,
  DomainEventType,
  FulfillmentStatus,
  PaymentStatus,
  UpdateOrderStatusRequestSchema,
} from '@toyhourse/contracts';
import type { StructuredLogger } from '@toyhourse/logger';
import { getCorrelationId } from '@toyhourse/observability';
import {
  enqueueOutboxEvent,
  getOutboxModel,
  OutboxEventDoc,
} from '@toyhourse/service-kit';
import type { OrderEnv } from '../config/order.env.js';
import {
  CouponDoc,
  OrderDoc,
  OrderModels,
  SettingsDoc,
  getOrderModels,
} from '../models/order.schemas.js';
import type { OrderDownstreamGateway } from './downstream.client.js';
import {
  DEFAULT_SHIPPING_SETTINGS,
  ShippingSettingsConfig,
  calculateShippingCost,
  evaluateCouponDiscount,
  generateGuestAccessToken,
  getCourierTrackingUrl,
  getTrackingSteps,
  hashGuestAccessToken,
  maskAddress,
  maskEmail,
  maskPhone,
  resolveAuthoritativeItems,
} from './pricing.helper.js';

export const ORDER_ENV = Symbol('ORDER_ENV');
export const ORDER_LOGGER = Symbol('ORDER_LOGGER');
export const ORDER_MONGO_CONN = Symbol('ORDER_MONGO_CONN');
export const ORDER_DOWNSTREAM_GATEWAY = Symbol('ORDER_DOWNSTREAM_GATEWAY');

const VALID_TRANSITIONS: Record<FulfillmentStatus, FulfillmentStatus[]> = {
  unfulfilled: ['processing', 'shipped', 'delivered', 'cancelled'],
  processing: ['shipped', 'delivered', 'cancelled'],
  shipped: ['delivered', 'cancelled'],
  delivered: [],
  cancelled: [],
};

@Injectable()
export class OrderService {
  private readonly models: OrderModels;
  private readonly outboxModel: Model<OutboxEventDoc>;

  constructor(
    @Inject(ORDER_ENV) private readonly env: OrderEnv,
    @Inject(ORDER_LOGGER) private readonly logger: StructuredLogger,
    @Inject(ORDER_MONGO_CONN) private readonly mongoConn: Connection,
    @Inject(ORDER_DOWNSTREAM_GATEWAY)
    private readonly downstream: OrderDownstreamGateway
  ) {
    this.models = getOrderModels(this.mongoConn);
    this.outboxModel = getOutboxModel(this.mongoConn);
  }

  private async generateInvoiceNumber(): Promise<string> {
    const year = new Date().getFullYear();
    const counter = await this.models.Counter.findOneAndUpdate(
      { _id: `invoice_${year}` },
      { $inc: { seq: 1 } },
      { upsert: true, new: true }
    ).lean();
    const seq = counter?.seq ?? 1;
    return `INV-${year}-${String(seq).padStart(5, '0')}`;
  }

  private async getShippingConfig(): Promise<ShippingSettingsConfig> {
    const settings = await this.models.Settings.findOne({ key: 'global' }).lean();
    return {
      ...DEFAULT_SHIPPING_SETTINGS,
      ...(settings?.shipping ?? {}),
    };
  }

  private serializeOrder(order: OrderDoc) {
    const { guestAccessTokenHash: _redacted, ...rest } = order;
    return rest;
  }

  private assertOrderAccess(
    order: OrderDoc,
    requesterId?: string,
    requesterRole?: string,
    guestToken?: string
  ): void {
    const isAdminOrManager =
      requesterRole === 'admin' || requesterRole === 'manager';
    if (isAdminOrManager) {
      return;
    }

    if (requesterId && order.userId && String(order.userId) === requesterId) {
      return;
    }

    if (guestToken && order.guestAccessTokenHash) {
      const providedHash = hashGuestAccessToken(guestToken);
      if (providedHash === order.guestAccessTokenHash) {
        return;
      }
    }

    throw new ForbiddenException('You are not authorized to access this order');
  }

  async createStoreOrder(
    rawInput: unknown,
    options: {
      authenticatedUserId?: string;
      idempotencyKey?: string;
    } = {}
  ) {
    const parsed = CreateOrderRequestSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new BadRequestException(
        parsed.error.issues[0]?.message || 'Invalid order payload'
      );
    }

    const input = parsed.data;
    const effectiveUserId = options.authenticatedUserId || input.userId;
    const idempotencyKey = options.idempotencyKey?.trim();

    if (idempotencyKey) {
      const existingRecord = await this.models.IdempotencyRecord.findOne({
        key: idempotencyKey,
      }).lean();
      if (existingRecord) {
        const existingOrder = await this.models.Order.findById(
          existingRecord.orderId
        ).lean();
        if (existingOrder) {
          return {
            success: true,
            idempotent: true,
            order: this.serializeOrder(existingOrder),
            orderId: String(existingOrder._id),
            invoiceNumber: existingOrder.invoiceNumber,
          };
        }
      }
    }

    const uniqueProductIds = Array.from(
      new Set(input.items.map((item) => item.productId))
    );
    const catalogProducts = await this.downstream.fetchCatalogProducts(
      uniqueProductIds
    );

    let resolvedPricing;
    try {
      resolvedPricing = resolveAuthoritativeItems(input.items, catalogProducts);
    } catch (err) {
      throw new BadRequestException(
        err instanceof Error ? err.message : 'Unable to resolve product pricing'
      );
    }

    const shippingSettings = await this.getShippingConfig();
    const shippingCost = calculateShippingCost({
      subtotal: resolvedPricing.subtotal,
      shippingZone: input.shippingZone,
      allItemsFreeShipping: resolvedPricing.allItemsFreeShipping,
      settings: shippingSettings,
    });

    // Atomically claim coupon usage before creating order if couponCode is supplied
    let appliedCouponCode: string | undefined;
    let discountAmount = 0;

    if (input.couponCode && input.couponCode.trim().length > 0) {
      const normalizedCode = input.couponCode.trim().toUpperCase();
      const candidate = await this.models.Coupon.findOne({
        code: normalizedCode,
      }).lean();
      if (!candidate) {
        throw new BadRequestException('Invalid coupon code');
      }

      const evaluation = evaluateCouponDiscount(
        candidate,
        resolvedPricing.subtotal
      );
      if (!evaluation.valid) {
        throw new BadRequestException(evaluation.reason);
      }

      const claimed = await this.models.Coupon.findOneAndUpdate(
        {
          _id: candidate._id,
          isActive: true,
          $and: [
            {
              $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }],
            },
            {
              $or: [
                { maxUses: 0 },
                { $expr: { $lt: ['$usedCount', '$maxUses'] } },
              ],
            },
          ],
        },
        { $inc: { usedCount: 1 } },
        { new: true }
      ).lean();

      if (!claimed) {
        throw new BadRequestException(
          'Coupon usage limit reached or expired'
        );
      }

      appliedCouponCode = claimed.code;
      discountAmount = evaluation.discountAmount;
    }

    const releaseCouponIfClaimed = async () => {
      if (appliedCouponCode) {
        await this.models.Coupon.updateOne(
          { code: appliedCouponCode, usedCount: { $gt: 0 } },
          { $inc: { usedCount: -1 } }
        ).catch(() => {});
      }
    };

    const orderObjectId = new Types.ObjectId();
    const orderIdStr = String(orderObjectId);
    const reservationKey = idempotencyKey
      ? `res_${idempotencyKey}`
      : `res_${orderIdStr}`;

    try {
      await this.downstream.reserveInventory({
        orderId: orderIdStr,
        idempotencyKey: reservationKey,
        ttlSeconds: this.env.RESERVATION_TTL_SECONDS,
        items: input.items.map((item) => ({
          productId: item.productId,
          variantId: item.variantId,
          quantity: item.quantity,
        })),
      });
    } catch (err) {
      await releaseCouponIfClaimed();
      throw err;
    }

    const totalAmount = Math.max(
      0,
      resolvedPricing.subtotal - discountAmount + shippingCost
    );
    const { raw: guestAccessToken, hash: guestAccessTokenHash } =
      generateGuestAccessToken();
    const correlationId = getCorrelationId() || `ord-${orderIdStr}`;

    let createdOrder: OrderDoc;
    try {
      const invoiceNumber = await this.generateInvoiceNumber();
      const doc = await this.models.Order.create({
        _id: orderObjectId,
        userId: effectiveUserId ? new Types.ObjectId(effectiveUserId) : undefined,
        customerName: input.customerName,
        customerEmail: input.customerEmail,
        shippingAddress: {
          name: input.shippingAddress.name || input.customerName,
          email: input.shippingAddress.email || input.customerEmail,
          phone: input.shippingAddress.phone,
          addressLine1: input.shippingAddress.addressLine1,
          city: input.shippingAddress.city,
          postcode: input.shippingAddress.postcode || '',
          country: input.shippingAddress.country || 'Bangladesh',
        },
        items: resolvedPricing.items.map((item) => ({
          productId: new Types.ObjectId(item.productId),
          variantId: item.variantId
            ? new Types.ObjectId(item.variantId)
            : undefined,
          variantOptions: item.variantOptions,
          title: item.title,
          price: item.price,
          quantity: item.quantity,
          imageUrl: item.imageUrl,
        })),
        paymentMethod: input.paymentMethod,
        paymentStatus: 'pending',
        fulfillmentStatus: 'unfulfilled',
        shippingZone: input.shippingZone,
        shippingCost,
        couponCode: appliedCouponCode,
        discountAmount,
        totalAmount,
        notes: input.notes,
        source: input.source,
        invoiceNumber,
        guestAccessTokenHash,
        timeline: [
          {
            status: 'unfulfilled',
            timestamp: new Date(),
            note: `Order placed via ${input.source}`,
            actor: effectiveUserId || 'guest',
          },
        ],
      });

      createdOrder = doc.toObject() as OrderDoc;

      if (idempotencyKey) {
        await this.models.IdempotencyRecord.create({
          key: idempotencyKey,
          orderId: orderObjectId,
        }).catch(() => {});
      }

      if (input.paymentMethod === 'cod') {
        await this.downstream.commitInventory(orderIdStr);
      }

      await enqueueOutboxEvent(this.outboxModel, {
        eventType: DomainEventType.ORDER_CREATED,
        producer: this.env.SERVICE_NAME,
        correlationId,
        payload: {
          orderId: orderIdStr,
          userId: effectiveUserId,
          customerName: createdOrder.customerName,
          customerEmail: createdOrder.customerEmail,
          paymentMethod: createdOrder.paymentMethod,
          totalAmount: createdOrder.totalAmount,
          shippingCost: createdOrder.shippingCost,
          couponCode: createdOrder.couponCode,
          items: resolvedPricing.items.map((item) => ({
            productId: item.productId,
            variantId: item.variantId,
            title: item.title,
            quantity: item.quantity,
            price: item.price,
          })),
        },
      });

      if (input.paymentMethod !== 'cod') {
        await enqueueOutboxEvent(this.outboxModel, {
          eventType: DomainEventType.PAYMENT_REQUESTED,
          producer: this.env.SERVICE_NAME,
          correlationId,
          payload: {
            orderId: orderIdStr,
            amountBdt: totalAmount,
            paymentMethod: input.paymentMethod,
            userId: effectiveUserId,
          },
        });
      }
    } catch (err) {
      await releaseCouponIfClaimed();
      await this.downstream
        .releaseInventory(orderIdStr, 'order_creation_failed')
        .catch(() => {});
      await this.models.Order.deleteOne({ _id: orderObjectId }).catch(() => {});
      throw err;
    }

    this.logger.info('Order created', {
      orderId: orderIdStr,
      invoiceNumber: createdOrder.invoiceNumber,
      paymentMethod: createdOrder.paymentMethod,
      totalAmount: createdOrder.totalAmount,
    });

    return {
      success: true,
      idempotent: false,
      order: this.serializeOrder(createdOrder),
      orderId: orderIdStr,
      invoiceNumber: createdOrder.invoiceNumber,
      guestAccessToken,
    };
  }

  async getUserOrders(userId: string, page = 1, limit = 20) {
    if (!Types.ObjectId.isValid(userId)) {
      throw new BadRequestException('Invalid userId');
    }
    const safePage = Math.max(1, page);
    const safeLimit = Math.min(100, Math.max(1, limit));
    const skip = (safePage - 1) * safeLimit;

    const filter = { userId: new Types.ObjectId(userId) };
    const [orders, total] = await Promise.all([
      this.models.Order.find(filter)
        .select('-guestAccessTokenHash')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(safeLimit)
        .lean(),
      this.models.Order.countDocuments(filter),
    ]);

    return {
      orders,
      pagination: {
        page: safePage,
        limit: safeLimit,
        total,
        totalPages: Math.ceil(total / safeLimit),
      },
    };
  }

  async getOrderById(
    orderId: string,
    requesterId?: string,
    requesterRole?: string,
    guestToken?: string
  ) {
    if (!Types.ObjectId.isValid(orderId)) {
      throw new BadRequestException('Invalid order id');
    }
    const order = await this.models.Order.findById(orderId).lean();
    if (!order) {
      throw new NotFoundException('Order not found');
    }

    this.assertOrderAccess(order, requesterId, requesterRole, guestToken);
    return { order: this.serializeOrder(order) };
  }

  async trackOrder(params: { orderId?: string; phone?: string }) {
    const orderIdInput = params.orderId?.trim() || '';
    const phoneInput = params.phone?.trim() || '';

    if (!orderIdInput || !phoneInput) {
      throw new BadRequestException('Order ID and phone number are required');
    }

    let order: OrderDoc | null = null;
    if (Types.ObjectId.isValid(orderIdInput)) {
      order = await this.models.Order.findById(orderIdInput).lean();
    }
    if (!order && orderIdInput.toUpperCase().startsWith('INV-')) {
      order = await this.models.Order.findOne({
        invoiceNumber: orderIdInput.toUpperCase(),
      }).lean();
    }
    if (!order && /^[0-9a-f]{6,12}$/i.test(orderIdInput)) {
      const candidates = await this.models.Order.find({
        'shippingAddress.phone': {
          $regex: `${phoneInput.slice(-6)}$`,
        },
      })
        .sort({ createdAt: -1 })
        .limit(20)
        .lean();
      order =
        candidates.find((c) =>
          String(c._id).toLowerCase().endsWith(orderIdInput.toLowerCase())
        ) ?? null;
    }

    if (!order) {
      throw new NotFoundException('Order not found');
    }

    const storedDigits = (order.shippingAddress?.phone || '').replace(/\D/g, '');
    const suppliedDigits = phoneInput.replace(/\D/g, '');
    if (
      suppliedDigits.length < 4 ||
      !storedDigits.endsWith(suppliedDigits.slice(-6))
    ) {
      throw new NotFoundException('Order not found for provided phone number');
    }

    return {
      order: {
        _id: String(order._id),
        invoiceNumber: order.invoiceNumber,
        customerName: order.customerName,
        customerEmail: maskEmail(order.customerEmail),
        shippingAddress: {
          phone: maskPhone(order.shippingAddress?.phone),
          addressLine1: maskAddress(order.shippingAddress?.addressLine1),
          city: order.shippingAddress?.city,
          country: order.shippingAddress?.country,
        },
        items: order.items,
        paymentMethod: order.paymentMethod,
        paymentStatus: order.paymentStatus,
        fulfillmentStatus: order.fulfillmentStatus,
        courierName: order.courierName,
        trackingId: order.trackingId,
        trackingUrl:
          order.trackingUrl ||
          getCourierTrackingUrl(order.courierName, order.trackingId),
        courierStatus: order.courierStatus,
        shippingZone: order.shippingZone,
        shippingCost: order.shippingCost,
        discountAmount: order.discountAmount,
        totalAmount: order.totalAmount,
        createdAt: order.createdAt,
        updatedAt: order.updatedAt,
        trackingSteps: getTrackingSteps(
          order.fulfillmentStatus,
          order.courierStatus,
          order.createdAt,
          order.updatedAt
        ),
        timeline: order.timeline,
      },
    };
  }

  async getInvoicePayload(
    orderId: string,
    requesterId?: string,
    requesterRole?: string,
    guestToken?: string
  ) {
    if (!Types.ObjectId.isValid(orderId)) {
      throw new BadRequestException('Invalid order id');
    }
    const order = await this.models.Order.findById(orderId).lean();
    if (!order) {
      throw new NotFoundException('Order not found');
    }

    this.assertOrderAccess(order, requesterId, requesterRole, guestToken);

    let invoiceNumber = order.invoiceNumber;
    if (!invoiceNumber) {
      invoiceNumber = await this.generateInvoiceNumber();
      await this.models.Order.updateOne(
        { _id: order._id },
        { $set: { invoiceNumber } }
      );
    }

    return {
      invoiceNumber,
      issuedAt: order.createdAt,
      company: {
        name: this.env.COMPANY_NAME,
        phone: this.env.COMPANY_PHONE,
        email: this.env.COMPANY_EMAIL,
        address: this.env.COMPANY_ADDRESS,
      },
      order: {
        ...this.serializeOrder(order),
        invoiceNumber,
      },
    };
  }

  async regenerateInvoiceNumber(orderId: string) {
    if (!Types.ObjectId.isValid(orderId)) {
      throw new BadRequestException('Invalid order id');
    }
    const order = await this.models.Order.findById(orderId).lean();
    if (!order) {
      throw new NotFoundException('Order not found');
    }

    const invoiceNumber = await this.generateInvoiceNumber();
    const updated = await this.models.Order.findByIdAndUpdate(
      orderId,
      { $set: { invoiceNumber } },
      { new: true }
    )
      .select('-guestAccessTokenHash')
      .lean();

    return { invoiceNumber, order: updated };
  }

  async listAdminOrders(params: {
    page?: number;
    limit?: number;
    status?: string;
    search?: string;
  }) {
    const page = Math.max(1, Number(params.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(params.limit) || 20));
    const skip = (page - 1) * limit;

    const filter: Record<string, unknown> = {};
    if (params.status && params.status !== 'all') {
      filter.fulfillmentStatus = params.status;
    }

    if (params.search && params.search.trim().length > 0) {
      const q = params.search.trim();
      const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const orConditions: Record<string, unknown>[] = [
        { customerName: { $regex: escaped, $options: 'i' } },
        { customerEmail: { $regex: escaped, $options: 'i' } },
        { invoiceNumber: { $regex: escaped, $options: 'i' } },
        { 'shippingAddress.phone': { $regex: escaped, $options: 'i' } },
      ];
      if (Types.ObjectId.isValid(q)) {
        orConditions.push({ _id: new Types.ObjectId(q) });
      }
      filter.$or = orConditions;
    }

    const [orders, total] = await Promise.all([
      this.models.Order.find(filter)
        .select('-guestAccessTokenHash')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      this.models.Order.countDocuments(filter),
    ]);

    return {
      orders,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async getAdminOrderById(orderId: string) {
    if (!Types.ObjectId.isValid(orderId)) {
      throw new BadRequestException('Invalid order id');
    }
    const order = await this.models.Order.findById(orderId)
      .select('-guestAccessTokenHash')
      .lean();
    if (!order) {
      throw new NotFoundException('Order not found');
    }
    return { order };
  }

  async updateAdminOrder(orderId: string, rawBody: unknown, actorId?: string) {
    if (!Types.ObjectId.isValid(orderId)) {
      throw new BadRequestException('Invalid order id');
    }
    const parsed = UpdateOrderStatusRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new BadRequestException(
        parsed.error.issues[0]?.message || 'Invalid status update payload'
      );
    }

    const existing = await this.models.Order.findById(orderId).lean();
    if (!existing) {
      throw new NotFoundException('Order not found');
    }

    const data = parsed.data;
    const setPatch: Record<string, unknown> = {};
    const timelineAdditions: Array<{
      status: string;
      timestamp: Date;
      note?: string;
      actor?: string;
    }> = [];

    if (
      data.fulfillmentStatus &&
      data.fulfillmentStatus !== existing.fulfillmentStatus
    ) {
      const allowed = VALID_TRANSITIONS[existing.fulfillmentStatus] || [];
      if (!allowed.includes(data.fulfillmentStatus)) {
        throw new ConflictException(
          `Cannot transition order from ${existing.fulfillmentStatus} to ${data.fulfillmentStatus}`
        );
      }
      setPatch.fulfillmentStatus = data.fulfillmentStatus;
      timelineAdditions.push({
        status: data.fulfillmentStatus,
        timestamp: new Date(),
        note:
          data.timelineNote ||
          `Status changed to ${data.fulfillmentStatus}`,
        actor: actorId || 'admin',
      });
    }

    if (data.courierName !== undefined) setPatch.courierName = data.courierName;
    if (data.trackingId !== undefined) setPatch.trackingId = data.trackingId;

    const effectiveCourier = data.courierName ?? existing.courierName;
    const effectiveTracking = data.trackingId ?? existing.trackingId;
    const computedTrackingUrl = getCourierTrackingUrl(
      effectiveCourier,
      effectiveTracking
    );
    if (computedTrackingUrl) {
      setPatch.trackingUrl = computedTrackingUrl;
    }

    const updateQuery: Record<string, unknown> = {};
    if (Object.keys(setPatch).length > 0) {
      updateQuery.$set = setPatch;
    }
    if (timelineAdditions.length > 0) {
      updateQuery.$push = { timeline: { $each: timelineAdditions } };
    }

    const updated =
      Object.keys(updateQuery).length > 0
        ? await this.models.Order.findByIdAndUpdate(orderId, updateQuery, {
            new: true,
          })
            .select('-guestAccessTokenHash')
            .lean()
        : this.serializeOrder(existing);

    const correlationId = getCorrelationId() || `ord-${orderId}`;
    if (
      data.fulfillmentStatus === 'cancelled' &&
      existing.fulfillmentStatus !== 'cancelled'
    ) {
      await this.downstream
        .releaseInventory(orderId, 'admin_cancelled')
        .catch((err) => {
          this.logger.warn('Failed to release inventory on cancellation', {
            orderId,
            error: err instanceof Error ? err.message : String(err),
          });
        });

      await enqueueOutboxEvent(this.outboxModel, {
        eventType: DomainEventType.ORDER_CANCELLED,
        producer: this.env.SERVICE_NAME,
        correlationId,
        payload: {
          orderId,
          reason: data.timelineNote || 'admin_cancelled',
          couponCode: existing.couponCode,
          items: existing.items.map((item) => ({
            productId: String(item.productId),
            variantId: item.variantId ? String(item.variantId) : undefined,
            quantity: item.quantity,
          })),
        },
      });
    } else if (data.fulfillmentStatus) {
      await enqueueOutboxEvent(this.outboxModel, {
        eventType: DomainEventType.ORDER_STATUS_UPDATED,
        producer: this.env.SERVICE_NAME,
        correlationId,
        payload: {
          orderId,
          fulfillmentStatus: data.fulfillmentStatus,
          courierName: effectiveCourier,
          trackingId: effectiveTracking,
        },
      });
    }

    return { order: updated };
  }

  async deleteAdminOrder(orderId: string) {
    if (!Types.ObjectId.isValid(orderId)) {
      throw new BadRequestException('Invalid order id');
    }
    const existing = await this.models.Order.findById(orderId).lean();
    if (!existing) {
      throw new NotFoundException('Order not found');
    }

    if (
      existing.fulfillmentStatus !== 'cancelled' &&
      existing.fulfillmentStatus !== 'delivered'
    ) {
      await this.downstream
        .releaseInventory(orderId, 'admin_deleted')
        .catch(() => {});
      await enqueueOutboxEvent(this.outboxModel, {
        eventType: DomainEventType.ORDER_CANCELLED,
        producer: this.env.SERVICE_NAME,
        correlationId: getCorrelationId() || `ord-${orderId}`,
        payload: {
          orderId,
          reason: 'admin_deleted',
          couponCode: existing.couponCode,
          items: existing.items.map((item) => ({
            productId: String(item.productId),
            variantId: item.variantId ? String(item.variantId) : undefined,
            quantity: item.quantity,
          })),
        },
      });
    }

    await this.models.Order.deleteOne({ _id: orderId });
    return { success: true };
  }

  async getInternalOrderForPayment(orderId: string) {
    if (!Types.ObjectId.isValid(orderId)) {
      throw new BadRequestException('Invalid order id');
    }
    const order = await this.models.Order.findById(orderId).lean();
    if (!order) {
      throw new NotFoundException('Order not found');
    }
    return {
      order: {
        _id: String(order._id),
        userId: order.userId ? String(order.userId) : undefined,
        customerName: order.customerName,
        customerEmail: order.customerEmail,
        paymentMethod: order.paymentMethod,
        paymentStatus: order.paymentStatus,
        paymentIntentId: order.paymentIntentId,
        fulfillmentStatus: order.fulfillmentStatus,
        totalAmount: order.totalAmount,
        shippingCost: order.shippingCost,
        discountAmount: order.discountAmount,
        invoiceNumber: order.invoiceNumber,
        guestAccessTokenHash: order.guestAccessTokenHash,
        items: order.items.map((i) => ({
          productId: String(i.productId),
          variantId: i.variantId ? String(i.variantId) : undefined,
          title: i.title,
          price: i.price,
          quantity: i.quantity,
        })),
      },
    };
  }

  async applyInternalPaymentStatus(
    orderId: string,
    payload: {
      paymentStatus: PaymentStatus;
      paymentIntentId?: string;
      reason?: string;
    }
  ) {
    if (!Types.ObjectId.isValid(orderId)) {
      throw new BadRequestException('Invalid order id');
    }

    const order = await this.models.Order.findById(orderId).lean();
    if (!order) {
      throw new NotFoundException('Order not found');
    }

    if (order.paymentStatus === payload.paymentStatus) {
      if (
        payload.paymentStatus === 'pending' &&
        payload.paymentIntentId &&
        order.paymentIntentId !== payload.paymentIntentId
      ) {
        const linked = await this.models.Order.findByIdAndUpdate(
          orderId,
          { $set: { paymentIntentId: payload.paymentIntentId } },
          { new: true }
        )
          .select('-guestAccessTokenHash')
          .lean();
        return { success: true, idempotent: true, order: linked };
      }
      return { success: true, idempotent: true, order: this.serializeOrder(order) };
    }

    const correlationId = getCorrelationId() || `pay-${orderId}`;
    const nextFulfillment =
      payload.paymentStatus === 'paid' &&
      (order.fulfillmentStatus === 'unfulfilled' || order.fulfillmentStatus === 'processing')
        ? 'processing'
        : payload.paymentStatus === 'failed' && order.fulfillmentStatus === 'unfulfilled'
          ? 'cancelled'
          : order.fulfillmentStatus;

    const updated = await this.models.Order.findByIdAndUpdate(
      orderId,
      {
        $set: {
          paymentStatus: payload.paymentStatus,
          ...(payload.paymentIntentId
            ? { paymentIntentId: payload.paymentIntentId }
            : {}),
          fulfillmentStatus: nextFulfillment,
        },
        $push: {
          timeline: {
            status:
              payload.paymentStatus === 'paid'
                ? 'processing'
                : payload.paymentStatus,
            timestamp: new Date(),
            note:
              payload.reason ||
              `Payment status updated to ${payload.paymentStatus}`,
            actor: 'payment-service',
          },
        },
      },
      { new: true }
    )
      .select('-guestAccessTokenHash')
      .lean();

    if (payload.paymentStatus === 'paid') {
      await this.downstream.commitInventory(orderId);
      await enqueueOutboxEvent(this.outboxModel, {
        eventType: DomainEventType.ORDER_CONFIRMED,
        producer: this.env.SERVICE_NAME,
        correlationId,
        payload: {
          orderId,
          invoiceNumber: order.invoiceNumber,
          userId: order.userId ? String(order.userId) : undefined,
          customerEmail: order.customerEmail,
          totalAmount: order.totalAmount,
          couponCode: order.couponCode,
        },
      });
    } else if (payload.paymentStatus === 'failed') {
      await this.downstream
        .releaseInventory(orderId, payload.reason || 'payment_failed')
        .catch(() => {});
      await enqueueOutboxEvent(this.outboxModel, {
        eventType: DomainEventType.ORDER_CANCELLED,
        producer: this.env.SERVICE_NAME,
        correlationId,
        payload: {
          orderId,
          reason: payload.reason || 'payment_failed',
          couponCode: order.couponCode,
          items: order.items.map((item) => ({
            productId: String(item.productId),
            variantId: item.variantId ? String(item.variantId) : undefined,
            quantity: item.quantity,
          })),
        },
      });
    }

    return { success: true, idempotent: false, order: updated };
  }

  async validateCoupon(rawCode: string, subtotal: number) {
    if (!rawCode || !rawCode.trim()) {
      throw new BadRequestException('Coupon code is required');
    }
    const coupon = await this.models.Coupon.findOne({
      code: rawCode.trim().toUpperCase(),
    }).lean();

    if (!coupon) {
      throw new NotFoundException('Invalid or inactive coupon code');
    }

    const evaluation = evaluateCouponDiscount(coupon, Number(subtotal) || 0);
    if (!evaluation.valid) {
      throw new BadRequestException(evaluation.reason);
    }

    return {
      valid: true,
      code: coupon.code,
      discountType: coupon.discountType,
      discountValue: coupon.discountValue,
      discountAmount: evaluation.discountAmount,
    };
  }

  async listCoupons(): Promise<CouponDoc[]> {
    return this.models.Coupon.find().sort({ createdAt: -1 }).lean();
  }

  async createCoupon(body: {
    code?: string;
    discountType?: 'percentage' | 'fixed';
    discountValue?: number;
    minOrderAmount?: number;
    maxUses?: number;
    isActive?: boolean;
    expiresAt?: string | null;
  }) {
    if (!body.code || typeof body.discountValue !== 'number') {
      throw new BadRequestException('code and discountValue are required');
    }
    const normalized = body.code.trim().toUpperCase();
    const existing = await this.models.Coupon.findOne({ code: normalized }).lean();
    if (existing) {
      throw new BadRequestException('Coupon code already exists');
    }
    return this.models.Coupon.create({
      code: normalized,
      discountType: body.discountType || 'percentage',
      discountValue: body.discountValue,
      minOrderAmount: body.minOrderAmount || 0,
      maxUses: body.maxUses || 0,
      isActive: body.isActive !== false,
      expiresAt: body.expiresAt || null,
    });
  }

  async updateCoupon(body: Record<string, unknown>) {
    const id = typeof body.id === 'string' ? body.id : '';
    if (!id) throw new BadRequestException('ID required');
    const { id: _id, ...updates } = body;
    const updated = await this.models.Coupon.findByIdAndUpdate(id, updates, {
      new: true,
    }).lean();
    if (!updated) throw new NotFoundException('Coupon not found');
    return updated;
  }

  async deleteCoupon(id: string) {
    if (!id) throw new BadRequestException('ID required');
    await this.models.Coupon.findByIdAndDelete(id);
    return { success: true };
  }

  async getPublicShippingSettings() {
    const cfg = await this.getShippingConfig();
    return { shipping: cfg };
  }

  async updateShippingSettings(body: Record<string, unknown>) {
    const settings = await this.models.Settings.findOneAndUpdate(
      { key: 'global' },
      {
        $set: {
          'shipping.insideDhakaRate': Number(body.insideDhakaRate) || 120,
          'shipping.outsideDhakaRate': Number(body.outsideDhakaRate) || 150,
          'shipping.freeShippingEnabled': Boolean(body.freeShippingEnabled),
          'shipping.freeShippingMinOrder':
            Number(body.freeShippingMinOrder) || 0,
          'shipping.freeShippingZone':
            (body.freeShippingZone as SettingsDoc['shipping']['freeShippingZone']) ||
            'all',
        },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    ).lean();
    return { shipping: settings.shipping };
  }

  async listCouriers() {
    const settings = await this.models.Settings.findOneAndUpdate(
      { key: 'global' },
      { $setOnInsert: { key: 'global' } },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    ).lean();
    return { couriers: settings.couriers ?? [] };
  }

  async createCourier(body: Record<string, unknown>) {
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const code = typeof body.code === 'string' ? body.code.trim() : '';
    if (!name || !code) {
      throw new BadRequestException('name and code are required');
    }
    const existing = await this.models.Settings.findOne({
      key: 'global',
      'couriers.code': code,
    }).lean();
    if (existing) {
      throw new ConflictException(
        `A courier with code "${code}" already exists`
      );
    }
    const settings = await this.models.Settings.findOneAndUpdate(
      { key: 'global' },
      {
        $push: {
          couriers: {
            name,
            code,
            apiKey: String(body.apiKey || ''),
            apiSecret: String(body.apiSecret || ''),
            webhookSecret: String(body.webhookSecret || ''),
            trackingUrlPattern: String(body.trackingUrlPattern || ''),
            enabled: Boolean(body.enabled),
            notes: String(body.notes || ''),
          },
        },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    ).lean();
    return { couriers: settings.couriers };
  }

  async updateCourier(body: Record<string, unknown>) {
    const code = typeof body.code === 'string' ? body.code.trim() : '';
    if (!code) {
      throw new BadRequestException('code is required to identify the courier');
    }
    const update: Record<string, string | boolean> = {};
    if (body.name !== undefined) update['couriers.$.name'] = String(body.name);
    if (body.apiKey !== undefined)
      update['couriers.$.apiKey'] = String(body.apiKey);
    if (body.apiSecret !== undefined)
      update['couriers.$.apiSecret'] = String(body.apiSecret);
    if (body.webhookSecret !== undefined)
      update['couriers.$.webhookSecret'] = String(body.webhookSecret);
    if (body.trackingUrlPattern !== undefined)
      update['couriers.$.trackingUrlPattern'] = String(body.trackingUrlPattern);
    if (body.enabled !== undefined)
      update['couriers.$.enabled'] = Boolean(body.enabled);
    if (body.notes !== undefined)
      update['couriers.$.notes'] = String(body.notes);

    const settings = await this.models.Settings.findOneAndUpdate(
      { key: 'global', 'couriers.code': code },
      { $set: update },
      { new: true }
    ).lean();

    if (!settings) {
      throw new NotFoundException('Courier not found');
    }
    return { couriers: settings.couriers };
  }

  async deleteCourier(code: string) {
    if (!code) {
      throw new BadRequestException('code query param required');
    }
    const settings = await this.models.Settings.findOneAndUpdate(
      { key: 'global' },
      { $pull: { couriers: { code } } },
      { new: true }
    ).lean();
    return { couriers: settings?.couriers ?? [] };
  }
}
