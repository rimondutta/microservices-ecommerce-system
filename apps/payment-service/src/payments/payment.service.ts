import {
  BadRequestException,
  ConflictException,
  HttpException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Connection } from 'mongoose';
import { Model } from 'mongoose';
import type Stripe from 'stripe';
import { DomainEventType, type ShippingZone } from '@toyhourse/contracts';
import type { StructuredLogger } from '@toyhourse/logger';
import { getCorrelationId } from '@toyhourse/observability';
import {
  enqueueOutboxEvent,
  getOutboxModel,
  type OutboxEventDoc,
} from '@toyhourse/service-kit';
import type { PaymentEnv } from '../config/payment.env.js';
import {
  getPaymentModels,
  type PaymentModels,
  type PaymentTransactionDoc,
} from '../models/payment.schemas.js';
import {
  computePreOrderShippingCost,
  type PaymentDownstreamClient,
  type StripeClientAdapter,
  type StripePaymentIntentView,
} from './payment.downstream.js';

export const PAYMENT_ENV = Symbol('PAYMENT_ENV');
export const PAYMENT_LOGGER = Symbol('PAYMENT_LOGGER');
export const PAYMENT_MONGO_CONN = Symbol('PAYMENT_MONGO_CONN');
export const PAYMENT_DOWNSTREAM_CLIENT = Symbol('PAYMENT_DOWNSTREAM_CLIENT');
export const STRIPE_CLIENT_ADAPTER = Symbol('STRIPE_CLIENT_ADAPTER');

interface CreateIntentRawItem {
  productId?: string;
  product?: { _id?: string; id?: string };
  id?: string;
  variantId?: string;
  variant?: { _id?: string };
  quantity?: number | string;
}

@Injectable()
export class PaymentService {
  private readonly models: PaymentModels;
  private readonly outboxModel: Model<OutboxEventDoc>;

  constructor(
    @Inject(PAYMENT_ENV) private readonly env: PaymentEnv,
    @Inject(PAYMENT_LOGGER) private readonly logger: StructuredLogger,
    @Inject(PAYMENT_MONGO_CONN) private readonly mongoConn: Connection,
    @Inject(PAYMENT_DOWNSTREAM_CLIENT)
    private readonly downstream: PaymentDownstreamClient,
    @Inject(STRIPE_CLIENT_ADAPTER)
    private readonly stripe: StripeClientAdapter
  ) {
    this.models = getPaymentModels(this.mongoConn);
    this.outboxModel = getOutboxModel(this.mongoConn);
  }

  async createPaymentIntent(
    body: Record<string, unknown>,
    options: {
      authenticatedUserId?: string;
      idempotencyKey?: string;
    } = {}
  ) {
    const orderId =
      typeof body.orderId === 'string' && body.orderId.trim()
        ? body.orderId.trim()
        : undefined;
    const idempotencyKey = options.idempotencyKey?.trim() || undefined;

    if (idempotencyKey) {
      const existingByKey = await this.models.PaymentTransaction.findOne({
        idempotencyKey,
      }).lean();
      if (existingByKey && existingByKey.clientSecret) {
        return {
          success: true,
          idempotent: true,
          clientSecret: existingByKey.clientSecret,
          paymentIntentId: existingByKey.providerIntentId,
          totalAmount: existingByKey.amountBdt,
        };
      }
    }

    let targetTotalAmount = 0;
    let metadata: Record<string, string> = {
      orderId: orderId || '',
      shippingCity:
        typeof (body.shippingAddress as { city?: string } | undefined)?.city ===
        'string'
          ? String((body.shippingAddress as { city?: string }).city)
          : '',
    };

    if (orderId) {
      const order = await this.downstream.getOrderForPayment(orderId);
      if (order.paymentStatus === 'paid') {
        throw new ConflictException('Order has already been paid');
      }

      // Duplicate payment protection: reuse existing active PENDING intent if amount matches
      const existingPendingTx = await this.models.PaymentTransaction.findOne({
        orderId: order._id,
        status: 'PENDING',
      }).lean();
      if (
        existingPendingTx &&
        existingPendingTx.clientSecret &&
        existingPendingTx.amountBdt === order.totalAmount
      ) {
        return {
          success: true,
          idempotent: true,
          clientSecret: existingPendingTx.clientSecret,
          paymentIntentId: existingPendingTx.providerIntentId,
          totalAmount: existingPendingTx.amountBdt,
        };
      }

      targetTotalAmount = order.totalAmount;
      metadata = {
        ...metadata,
        orderId: order._id,
        itemCount: String(order.items?.length || 0),
        invoiceNumber: order.invoiceNumber || '',
      };
    } else {
      const rawItems = (
        Array.isArray(body.cartItems)
          ? body.cartItems
          : Array.isArray(body.items)
            ? body.items
            : []
      ) as CreateIntentRawItem[];

      if (rawItems.length === 0) {
        throw new BadRequestException('Cart is empty');
      }

      const normalized = rawItems.map((item) => ({
        productId: String(
          item.productId || item.product?._id || item.product?.id || item.id || ''
        ),
        variantId: item.variantId || item.variant?._id,
        quantity: Math.max(1, Math.min(99, Number(item.quantity) || 1)),
      }));

      const productIds = Array.from(
        new Set(normalized.map((i) => i.productId).filter(Boolean))
      );
      if (productIds.length !== normalized.length && productIds.length === 0) {
        throw new BadRequestException('Invalid cart items');
      }

      const products = await this.downstream.fetchCatalogProducts(productIds);
      let subtotal = 0;
      let allItemsFreeShipping = true;

      for (const item of normalized) {
        const prod = products.get(item.productId);
        if (!prod) {
          throw new BadRequestException(`Product not found: ${item.productId}`);
        }
        let unitPrice = Number(prod.price);
        if (item.variantId && Array.isArray(prod.variants)) {
          const variant = prod.variants.find(
            (v) => String(v._id || '') === item.variantId
          );
          if (variant && typeof variant.price === 'number') {
            unitPrice = Number(variant.price);
          }
        }
        if (!prod.isFreeShipping) {
          allItemsFreeShipping = false;
        }
        subtotal += unitPrice * item.quantity;
      }

      const shippingZone: ShippingZone =
        body.shippingZone === 'outside_dhaka'
          ? 'outside_dhaka'
          : 'inside_dhaka';
      const shippingCfg = await this.downstream.getPublicShippingSettings();
      const shippingCost = computePreOrderShippingCost(
        subtotal,
        shippingZone,
        allItemsFreeShipping,
        shippingCfg
      );

      let discountAmount = 0;
      let couponCode = '';
      if (typeof body.couponCode === 'string' && body.couponCode.trim()) {
        const validation = await this.downstream.validateCoupon(
          body.couponCode.trim(),
          subtotal
        );
        if (validation.valid) {
          discountAmount = validation.discountAmount;
          couponCode = validation.code;
        }
      }

      targetTotalAmount = Math.max(0, subtotal - discountAmount + shippingCost);
      metadata = {
        ...metadata,
        itemCount: String(normalized.length),
        subtotal: String(subtotal),
        shippingCost: String(shippingCost),
        discountAmount: String(discountAmount),
        couponCode,
      };
    }

    const totalCents = Math.round(targetTotalAmount * 100);
    if (totalCents < 50) {
      throw new BadRequestException(
        'Order total must be at least ৳0.50 to process payment'
      );
    }

    const intent = await this.stripe.createPaymentIntent({
      amountCents: totalCents,
      currency: 'usd',
      metadata,
      idempotencyKey,
    });

    await this.models.PaymentTransaction.create({
      orderId,
      userId: options.authenticatedUserId,
      provider: 'stripe',
      providerIntentId: intent.id,
      clientSecret: intent.client_secret ?? undefined,
      idempotencyKey,
      amountBdt: targetTotalAmount,
      amountCents: totalCents,
      currency: 'usd',
      status: 'PENDING',
      metadata,
    });

    if (orderId) {
      await this.downstream
        .applyOrderPaymentStatus(orderId, {
          paymentStatus: 'pending',
          paymentIntentId: intent.id,
        })
        .catch((err) => {
          this.logger.warn('Failed to link paymentIntentId onto order-service', {
            orderId,
            error: err instanceof Error ? err.message : String(err),
          });
        });
    }

    this.logger.info('Stripe PaymentIntent created', {
      paymentIntentId: intent.id,
      amountCents: totalCents,
      orderId,
    });

    return {
      success: true,
      idempotent: false,
      clientSecret: intent.client_secret,
      paymentIntentId: intent.id,
      totalAmount: targetTotalAmount,
    };
  }

  async handleStripeWebhook(rawBody: Buffer, signature?: string) {
    if (!this.env.STRIPE_WEBHOOK_SECRET || !this.env.STRIPE_SECRET_KEY) {
      this.logger.error('Stripe webhook secrets not configured');
      throw new HttpException('Webhook configuration error', 500);
    }

    if (!signature) {
      this.logger.security('Stripe webhook request missing stripe-signature header');
      throw new BadRequestException('Missing stripe-signature header');
    }

    let event: Stripe.Event;
    try {
      event = this.stripe.constructWebhookEvent(
        rawBody,
        signature,
        this.env.STRIPE_WEBHOOK_SECRET
      );
    } catch (err) {
      this.logger.security('Stripe webhook signature verification failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      throw new BadRequestException('Invalid webhook signature');
    }

    const alreadyProcessed = await this.models.ProcessedWebhookEvent.findOne({
      eventId: event.id,
    }).lean();
    if (alreadyProcessed) {
      return { received: true, note: 'Duplicate webhook event ignored' };
    }

    try {
      if (event.type === 'payment_intent.succeeded') {
        const pi = event.data.object as Stripe.PaymentIntent;
        return await this.processSucceededIntent(event.id, {
          id: pi.id,
          client_secret: pi.client_secret,
          status: pi.status,
          amount: pi.amount,
          amount_received: pi.amount_received,
          currency: pi.currency,
          metadata: pi.metadata,
        });
      }

      if (
        event.type === 'payment_intent.payment_failed' ||
        event.type === 'payment_intent.canceled'
      ) {
        const pi = event.data.object as Stripe.PaymentIntent;
        return await this.processFailedIntent(
          event.id,
          event.type,
          {
            id: pi.id,
            client_secret: pi.client_secret,
            status: pi.status,
            amount: pi.amount,
            amount_received: pi.amount_received,
            currency: pi.currency,
            metadata: pi.metadata,
            last_payment_error: pi.last_payment_error,
          }
        );
      }

      if (event.type === 'charge.refunded') {
        const charge = event.data.object as Stripe.Charge;
        const piId =
          typeof charge.payment_intent === 'string'
            ? charge.payment_intent
            : charge.payment_intent?.id;
        if (piId) {
          const tx = await this.models.PaymentTransaction.findOne({
            providerIntentId: piId,
          }).lean();
          if (tx) {
            const fullyRefunded = charge.amount_refunded >= tx.amountCents;
            await this.models.PaymentTransaction.updateOne(
              { _id: tx._id },
              {
                $set: {
                  refundedCents: charge.amount_refunded,
                  status: fullyRefunded ? 'REFUNDED' : 'PARTIALLY_REFUNDED',
                },
              }
            );
            if (fullyRefunded && tx.orderId) {
              await this.downstream
                .applyOrderPaymentStatus(tx.orderId, {
                  paymentStatus: 'refunded',
                  paymentIntentId: piId,
                  reason: 'stripe_charge_refunded',
                })
                .catch(() => {});
            }
          }
        }
      }

      await this.recordWebhookEvent(event.id, event.type, undefined, undefined, 'ignored');
      return { received: true };
    } catch (err) {
      if (err instanceof HttpException) {
        throw err;
      }
      this.logger.error('Error processing Stripe webhook event', err, {
        eventId: event.id,
        eventType: event.type,
      });
      throw new HttpException('Webhook processing exception', 500);
    }
  }

  private async recordWebhookEvent(
    eventId: string,
    eventType: string,
    providerIntentId?: string,
    orderId?: string,
    outcome: 'processed' | 'ignored' | 'mismatch' = 'processed'
  ) {
    await this.models.ProcessedWebhookEvent.create({
      eventId,
      eventType,
      providerIntentId,
      orderId,
      outcome,
      processedAt: new Date(),
    }).catch((err: { code?: number }) => {
      if (err?.code !== 11000) throw err;
    });
  }

  private async resolveOrderIdForIntent(
    intent: StripePaymentIntentView
  ): Promise<string | undefined> {
    if (intent.metadata?.orderId) {
      return intent.metadata.orderId;
    }
    const tx = await this.models.PaymentTransaction.findOne({
      providerIntentId: intent.id,
    }).lean();
    return tx?.orderId;
  }

  private async processSucceededIntent(
    eventId: string,
    intent: StripePaymentIntentView
  ) {
    const orderId = await this.resolveOrderIdForIntent(intent);
    if (!orderId) {
      this.logger.warn('Order not found for succeeded PaymentIntent', {
        paymentIntentId: intent.id,
      });
      await this.recordWebhookEvent(
        eventId,
        'payment_intent.succeeded',
        intent.id,
        undefined,
        'ignored'
      );
      return { received: true, note: 'Order not found' };
    }

    const order = await this.downstream.getOrderForPayment(orderId);
    if (order.paymentStatus === 'paid') {
      await this.recordWebhookEvent(
        eventId,
        'payment_intent.succeeded',
        intent.id,
        orderId,
        'processed'
      );
      return { received: true, note: 'Already processed' };
    }

    const expectedCents = Math.round(order.totalAmount * 100);
    const actualCents = intent.amount_received || intent.amount;

    if (expectedCents !== actualCents) {
      this.logger.security('CRITICAL: Payment amount mismatch detected!', {
        orderId,
        expectedCents,
        actualCents,
        paymentIntentId: intent.id,
      });

      await this.models.PaymentTransaction.updateOne(
        { providerIntentId: intent.id },
        {
          $set: {
            status: 'AMOUNT_MISMATCH',
            failureReason: `Expected ${expectedCents} cents, received ${actualCents}`,
          },
        }
      );

      await this.recordWebhookEvent(
        eventId,
        'payment_intent.succeeded',
        intent.id,
        orderId,
        'mismatch'
      );
      throw new BadRequestException('Payment amount mismatch');
    }

    const now = new Date();
    const updatedTx = await this.models.PaymentTransaction.findOneAndUpdate(
      { providerIntentId: intent.id },
      {
        $set: {
          orderId,
          status: 'SUCCEEDED',
          paidAt: now,
          amountBdt: order.totalAmount,
          amountCents: actualCents,
          currency: intent.currency || 'usd',
        },
      },
      { upsert: true, new: true }
    ).lean();

    await this.downstream.applyOrderPaymentStatus(orderId, {
      paymentStatus: 'paid',
      paymentIntentId: intent.id,
      reason: 'stripe_webhook_succeeded',
    });

    const correlationId = getCorrelationId() || `pay-${orderId}`;
    await enqueueOutboxEvent(this.outboxModel, {
      eventType: DomainEventType.PAYMENT_SUCCESS,
      producer: this.env.SERVICE_NAME,
      correlationId,
      payload: {
        orderId,
        paymentTransactionId: String(updatedTx?._id || intent.id),
        providerIntentId: intent.id,
        amount: order.totalAmount,
        currency: intent.currency || 'usd',
        paidAt: now.toISOString(),
      },
    });

    await this.recordWebhookEvent(
      eventId,
      'payment_intent.succeeded',
      intent.id,
      orderId,
      'processed'
    );

    this.logger.info('Order confirmed PAID via Stripe Saga', {
      orderId,
      paymentIntentId: intent.id,
    });

    return { received: true };
  }

  private async processFailedIntent(
    eventId: string,
    eventType: string,
    intent: StripePaymentIntentView
  ) {
    const orderId = await this.resolveOrderIdForIntent(intent);
    const reason =
      intent.last_payment_error?.message ||
      (eventType === 'payment_intent.canceled'
        ? 'payment_canceled'
        : 'payment_failed');

    const tx = await this.models.PaymentTransaction.findOneAndUpdate(
      { providerIntentId: intent.id },
      {
        $set: {
          ...(orderId ? { orderId } : {}),
          status: 'FAILED',
          failureReason: reason,
        },
      },
      { new: true }
    ).lean();

    if (orderId) {
      const order = await this.downstream
        .getOrderForPayment(orderId)
        .catch(() => null);
      if (order && order.paymentStatus !== 'paid') {
        await this.downstream.applyOrderPaymentStatus(orderId, {
          paymentStatus: 'failed',
          paymentIntentId: intent.id,
          reason,
        });

        await enqueueOutboxEvent(this.outboxModel, {
          eventType: DomainEventType.PAYMENT_FAILED,
          producer: this.env.SERVICE_NAME,
          correlationId: getCorrelationId() || `pay-${orderId}`,
          payload: {
            orderId,
            paymentTransactionId: String(tx?._id || intent.id),
            providerIntentId: intent.id,
            reason,
          },
        });
      }
    }

    await this.recordWebhookEvent(
      eventId,
      eventType,
      intent.id,
      orderId,
      'processed'
    );

    return { received: true };
  }

  async reconcileOrderPayment(orderId: string) {
    const order = await this.downstream.getOrderForPayment(orderId);
    const tx: PaymentTransactionDoc | null =
      await this.models.PaymentTransaction.findOne({ orderId })
        .sort({ createdAt: -1 })
        .lean();

    const intentId = tx?.providerIntentId || order.paymentIntentId;
    if (!intentId) {
      throw new NotFoundException('No payment intent found for this order');
    }

    const intent = await this.stripe.retrievePaymentIntent(intentId);
    if (intent.status === 'succeeded') {
      await this.processSucceededIntent(`reconcile_${intent.id}_${Date.now()}`, intent);
      return { reconciled: true, status: 'paid', paymentIntentId: intent.id };
    }
    if (intent.status === 'canceled') {
      await this.processFailedIntent(
        `reconcile_${intent.id}_${Date.now()}`,
        'payment_intent.canceled',
        intent
      );
      return { reconciled: true, status: 'failed', paymentIntentId: intent.id };
    }
    return {
      reconciled: false,
      stripeStatus: intent.status,
      orderPaymentStatus: order.paymentStatus,
    };
  }

  async refundOrderPayment(
    orderId: string,
    amountBdt?: number,
    reason?: string
  ) {
    const tx = await this.models.PaymentTransaction.findOne({
      orderId,
      status: { $in: ['SUCCEEDED', 'PARTIALLY_REFUNDED'] },
    }).lean();
    if (!tx) {
      throw new NotFoundException('No refundable payment transaction found');
    }

    const amountCents =
      typeof amountBdt === 'number' && amountBdt > 0
        ? Math.round(amountBdt * 100)
        : undefined;

    const refund = await this.stripe.createRefund({
      paymentIntentId: tx.providerIntentId,
      amountCents,
      reason,
    });

    const newRefundedTotal = tx.refundedCents + refund.amount;
    const fullyRefunded = newRefundedTotal >= tx.amountCents;

    await this.models.PaymentTransaction.updateOne(
      { _id: tx._id },
      {
        $set: {
          refundedCents: newRefundedTotal,
          status: fullyRefunded ? 'REFUNDED' : 'PARTIALLY_REFUNDED',
        },
      }
    );

    if (fullyRefunded) {
      await this.downstream.applyOrderPaymentStatus(orderId, {
        paymentStatus: 'refunded',
        paymentIntentId: tx.providerIntentId,
        reason: reason || 'admin_refund',
      });
    }

    return {
      success: true,
      refundId: refund.id,
      refundedCents: newRefundedTotal,
      status: fullyRefunded ? 'REFUNDED' : 'PARTIALLY_REFUNDED',
    };
  }
}
