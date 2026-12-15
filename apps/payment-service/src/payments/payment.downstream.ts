import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import Stripe from 'stripe';
import {
  CORRELATION_ID_HEADER,
  INTERNAL_SERVICE_TOKEN_HEADER,
  type PaymentStatus,
  type ShippingZone,
} from '@toyhourse/contracts';
import { getCorrelationId } from '@toyhourse/observability';
import {
  INTERNAL_TIMESTAMP_HEADER,
  signInternalServiceToken,
} from '@toyhourse/service-kit';
import type { PaymentEnv } from '../config/payment.env.js';

export interface InternalOrderSummary {
  _id: string;
  userId?: string;
  customerName: string;
  customerEmail?: string;
  paymentMethod: string;
  paymentStatus: PaymentStatus;
  paymentIntentId?: string;
  fulfillmentStatus: string;
  totalAmount: number;
  shippingCost: number;
  discountAmount: number;
  invoiceNumber?: string;
  items: Array<{
    productId: string;
    variantId?: string;
    title: string;
    price: number;
    quantity: number;
  }>;
}

export interface CatalogPricingProduct {
  _id: string;
  title: string;
  price: number;
  isFreeShipping?: boolean;
  variants?: Array<{
    _id?: string;
    price?: number;
  }>;
}

export interface ShippingSettingsView {
  insideDhakaRate: number;
  outsideDhakaRate: number;
  freeShippingEnabled: boolean;
  freeShippingMinOrder: number;
  freeShippingZone: 'inside_dhaka' | 'outside_dhaka' | 'all';
}

export interface PaymentDownstreamClient {
  getOrderForPayment(orderId: string): Promise<InternalOrderSummary>;
  applyOrderPaymentStatus(
    orderId: string,
    payload: {
      paymentStatus: PaymentStatus;
      paymentIntentId?: string;
      reason?: string;
    }
  ): Promise<{ success: boolean; idempotent?: boolean }>;
  fetchCatalogProducts(
    productIds: string[]
  ): Promise<Map<string, CatalogPricingProduct>>;
  getPublicShippingSettings(): Promise<ShippingSettingsView>;
  validateCoupon(
    code: string,
    subtotal: number
  ): Promise<{ valid: boolean; code: string; discountAmount: number }>;
}

export interface StripePaymentIntentView {
  id: string;
  client_secret: string | null;
  status: string;
  amount: number;
  amount_received: number;
  currency: string;
  metadata?: Record<string, string>;
  last_payment_error?: { message?: string } | null;
}

export interface StripeClientAdapter {
  createPaymentIntent(params: {
    amountCents: number;
    currency: string;
    metadata: Record<string, string>;
    idempotencyKey?: string;
  }): Promise<StripePaymentIntentView>;
  retrievePaymentIntent(paymentIntentId: string): Promise<StripePaymentIntentView>;
  constructWebhookEvent(
    rawBody: Buffer,
    signature: string,
    webhookSecret: string
  ): Stripe.Event;
  createRefund(params: {
    paymentIntentId: string;
    amountCents?: number;
    reason?: string;
  }): Promise<{ id: string; status: string | null; amount: number }>;
}

export class HttpPaymentDownstreamClient implements PaymentDownstreamClient {
  constructor(private readonly env: PaymentEnv) {}

  private async requestJson<T>(
    baseUrl: string,
    method: 'GET' | 'POST',
    path: string,
    body?: unknown
  ): Promise<T> {
    const correlationId = getCorrelationId() || `pay-${Date.now()}`;
    const { token, timestamp } = signInternalServiceToken({
      secret: this.env.INTERNAL_SERVICE_SECRET,
      method,
      path,
      correlationId,
    });

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);

    try {
      const response = await fetch(`${baseUrl.replace(/\/+$/, '')}${path}`, {
        method,
        headers: {
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          [CORRELATION_ID_HEADER]: correlationId,
          [INTERNAL_SERVICE_TOKEN_HEADER]: token,
          [INTERNAL_TIMESTAMP_HEADER]: timestamp,
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });

      const text = await response.text();
      let parsed: Record<string, unknown> = {};
      if (text) {
        try {
          parsed = JSON.parse(text) as Record<string, unknown>;
        } catch {
          parsed = { message: text };
        }
      }

      if (!response.ok) {
        const message =
          (typeof parsed.error === 'string' && parsed.error) ||
          (typeof parsed.message === 'string' && parsed.message) ||
          `Downstream error (${response.status})`;
        if (response.status === 400) throw new BadRequestException(message);
        if (response.status === 404) throw new NotFoundException(message);
        if (response.status === 409) throw new ConflictException(message);
        throw new HttpException(message, response.status);
      }

      return parsed as T;
    } catch (err) {
      if (err instanceof HttpException) throw err;
      throw new BadGatewayException(
        err instanceof Error ? err.message : 'Downstream service unavailable'
      );
    } finally {
      clearTimeout(timeout);
    }
  }

  async getOrderForPayment(orderId: string): Promise<InternalOrderSummary> {
    const data = await this.requestJson<{ order?: InternalOrderSummary }>(
      this.env.ORDER_SERVICE_URL,
      'GET',
      `/api/orders/internal/${encodeURIComponent(orderId)}`
    );
    if (!data.order) {
      throw new NotFoundException('Referenced order not found');
    }
    return data.order;
  }

  async applyOrderPaymentStatus(
    orderId: string,
    payload: {
      paymentStatus: PaymentStatus;
      paymentIntentId?: string;
      reason?: string;
    }
  ) {
    return this.requestJson<{ success: boolean; idempotent?: boolean }>(
      this.env.ORDER_SERVICE_URL,
      'POST',
      `/api/orders/internal/${encodeURIComponent(orderId)}/payment-status`,
      payload
    );
  }

  async fetchCatalogProducts(
    productIds: string[]
  ): Promise<Map<string, CatalogPricingProduct>> {
    const data = await this.requestJson<{ products?: CatalogPricingProduct[] }>(
      this.env.CATALOG_SERVICE_URL,
      'POST',
      '/api/catalog/internal/products/batch',
      { productIds }
    );
    const map = new Map<string, CatalogPricingProduct>();
    for (const p of data.products ?? []) {
      map.set(String(p._id), p);
    }
    return map;
  }

  async getPublicShippingSettings(): Promise<ShippingSettingsView> {
    const data = await this.requestJson<{ shipping?: ShippingSettingsView }>(
      this.env.ORDER_SERVICE_URL,
      'GET',
      '/api/settings/shipping'
    );
    return (
      data.shipping ?? {
        insideDhakaRate: 120,
        outsideDhakaRate: 150,
        freeShippingEnabled: false,
        freeShippingMinOrder: 0,
        freeShippingZone: 'all',
      }
    );
  }

  async validateCoupon(code: string, subtotal: number) {
    return this.requestJson<{
      valid: boolean;
      code: string;
      discountAmount: number;
    }>(this.env.ORDER_SERVICE_URL, 'POST', '/api/store/coupons/validate', {
      code,
      subtotal,
    });
  }
}

export class RealStripeClientAdapter implements StripeClientAdapter {
  private stripeInstance: Stripe | null = null;

  constructor(private readonly env: PaymentEnv) {}

  private getStripe(): Stripe {
    const key = this.env.STRIPE_SECRET_KEY;
    if (!key) {
      throw new HttpException(
        'Payment gateway is not currently configured.',
        500
      );
    }
    if (!this.stripeInstance) {
      this.stripeInstance = new Stripe(key);
    }
    return this.stripeInstance;
  }

  async createPaymentIntent(params: {
    amountCents: number;
    currency: string;
    metadata: Record<string, string>;
    idempotencyKey?: string;
  }): Promise<StripePaymentIntentView> {
    const stripe = this.getStripe();
    const intent = await stripe.paymentIntents.create(
      {
        amount: params.amountCents,
        currency: params.currency,
        automatic_payment_methods: { enabled: true },
        metadata: params.metadata,
      },
      params.idempotencyKey
        ? { idempotencyKey: params.idempotencyKey }
        : undefined
    );
    return {
      id: intent.id,
      client_secret: intent.client_secret,
      status: intent.status,
      amount: intent.amount,
      amount_received: intent.amount_received,
      currency: intent.currency,
      metadata: intent.metadata,
      last_payment_error: intent.last_payment_error,
    };
  }

  async retrievePaymentIntent(
    paymentIntentId: string
  ): Promise<StripePaymentIntentView> {
    const stripe = this.getStripe();
    const intent = await stripe.paymentIntents.retrieve(paymentIntentId);
    return {
      id: intent.id,
      client_secret: intent.client_secret,
      status: intent.status,
      amount: intent.amount,
      amount_received: intent.amount_received,
      currency: intent.currency,
      metadata: intent.metadata,
      last_payment_error: intent.last_payment_error,
    };
  }

  constructWebhookEvent(
    rawBody: Buffer,
    signature: string,
    webhookSecret: string
  ): Stripe.Event {
    const stripe = this.getStripe();
    return stripe.webhooks.constructEvent(rawBody, signature, webhookSecret);
  }

  async createRefund(params: {
    paymentIntentId: string;
    amountCents?: number;
    reason?: string;
  }): Promise<{ id: string; status: string | null; amount: number }> {
    const stripe = this.getStripe();
    const refund = await stripe.refunds.create({
      payment_intent: params.paymentIntentId,
      ...(params.amountCents ? { amount: params.amountCents } : {}),
      reason:
        params.reason === 'duplicate' || params.reason === 'fraudulent'
          ? params.reason
          : 'requested_by_customer',
    });
    return {
      id: refund.id,
      status: refund.status,
      amount: refund.amount,
    };
  }
}

export function computePreOrderShippingCost(
  subtotal: number,
  shippingZone: ShippingZone,
  allItemsFreeShipping: boolean,
  cfg: ShippingSettingsView
): number {
  if (allItemsFreeShipping) return 0;
  if (cfg.freeShippingEnabled && subtotal >= (cfg.freeShippingMinOrder || 0)) {
    if (cfg.freeShippingZone === 'all' || cfg.freeShippingZone === shippingZone) {
      return 0;
    }
  }
  return shippingZone === 'inside_dhaka'
    ? Number(cfg.insideDhakaRate) || 120
    : Number(cfg.outsideDhakaRate) || 150;
}
