import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import Stripe from 'stripe';
import { createLogger } from '@toyhourse/logger';
import { loadPaymentEnv } from './config/payment.env.js';
import type {
  PaymentDownstreamClient,
  StripeClientAdapter,
  StripePaymentIntentView,
} from './payments/payment.downstream.js';
import { PaymentService } from './payments/payment.service.js';

const testEnv = loadPaymentEnv({
  NODE_ENV: 'test',
  PORT: '4006',
  MONGODB_URI: 'mongodb://localhost:27017/payments_db',
  INTERNAL_SERVICE_SECRET: 'test-internal-secret-over-32-chars-long',
  ORDER_SERVICE_URL: 'http://localhost:4005',
  CATALOG_SERVICE_URL: 'http://localhost:4003',
  STRIPE_SECRET_KEY: 'sk_test_mock_secret',
  STRIPE_WEBHOOK_SECRET: 'whsec_test_mock_secret',
});

function createInMemoryPaymentDeps(options: {
  orderTotalAmount?: number;
  initialPaymentStatus?: 'pending' | 'paid' | 'failed';
} = {}) {
  const transactions: Array<Record<string, unknown>> = [];
  const webhookEvents: Array<Record<string, unknown>> = [];
  const outbox: Array<Record<string, unknown>> = [];
  const orderState = {
    _id: '507f1f77bcf86cd799439055',
    customerName: 'Rimon Dutta',
    paymentMethod: 'card',
    paymentStatus: options.initialPaymentStatus ?? ('pending' as 'pending' | 'paid' | 'failed' | 'refunded'),
    paymentIntentId: undefined as string | undefined,
    fulfillmentStatus: 'unfulfilled',
    totalAmount: options.orderTotalAmount ?? 1500,
    shippingCost: 120,
    discountAmount: 0,
    items: [
      {
        productId: '507f1f77bcf86cd799439011',
        title: 'Wooden Train',
        price: 1380,
        quantity: 1,
      },
    ],
  };

  const statusUpdates: Array<Record<string, unknown>> = [];
  let stripeCreateCalls = 0;

  const downstream: PaymentDownstreamClient = {
    getOrderForPayment: async (orderId) => {
      assert.equal(orderId, orderState._id);
      return { ...orderState };
    },
    applyOrderPaymentStatus: async (_orderId, payload) => {
      statusUpdates.push(payload);
      orderState.paymentStatus = payload.paymentStatus;
      if (payload.paymentIntentId) {
        orderState.paymentIntentId = payload.paymentIntentId;
      }
      return { success: true };
    },
    fetchCatalogProducts: async () => new Map(),
    getPublicShippingSettings: async () => ({
      insideDhakaRate: 120,
      outsideDhakaRate: 150,
      freeShippingEnabled: false,
      freeShippingMinOrder: 0,
      freeShippingZone: 'all',
    }),
    validateCoupon: async (code) => ({ valid: true, code, discountAmount: 0 }),
  };

  const intents = new Map<string, StripePaymentIntentView>();

  const stripe: StripeClientAdapter = {
    createPaymentIntent: async (params) => {
      stripeCreateCalls += 1;
      const id = `pi_test_${stripeCreateCalls}`;
      const view: StripePaymentIntentView = {
        id,
        client_secret: `${id}_secret_abc`,
        status: 'requires_payment_method',
        amount: params.amountCents,
        amount_received: params.amountCents,
        currency: params.currency,
        metadata: params.metadata,
      };
      intents.set(id, view);
      return view;
    },
    retrievePaymentIntent: async (id) => {
      const found = intents.get(id);
      if (!found) throw new Error('Intent not found');
      return found;
    },
    constructWebhookEvent: (rawBody, signature, secret) => {
      if (signature !== 'valid_sig' || secret !== 'whsec_test_mock_secret') {
        throw new Error('No signatures found matching the expected signature');
      }
      return JSON.parse(rawBody.toString('utf8')) as Stripe.Event;
    },
    createRefund: async ({ paymentIntentId, amountCents }) => ({
      id: 're_test_1',
      status: 'succeeded',
      amount: amountCents ?? (intents.get(paymentIntentId)?.amount || 0),
    }),
  };

  const mockConn = {
    models: {
      PaymentTransaction: {
        findOne: (filter: Record<string, unknown>) => ({
          sort: () => ({
            lean: async () =>
              transactions.find(
                (t) =>
                  (filter.orderId === undefined || t.orderId === filter.orderId) &&
                  (filter.providerIntentId === undefined ||
                    t.providerIntentId === filter.providerIntentId)
              ) || null,
          }),
          lean: async () =>
            transactions.find((t) => {
              if (filter.idempotencyKey && t.idempotencyKey !== filter.idempotencyKey)
                return false;
              if (filter.orderId && t.orderId !== filter.orderId) return false;
              if (filter.status && t.status !== filter.status) return false;
              if (
                filter.providerIntentId &&
                t.providerIntentId !== filter.providerIntentId
              )
                return false;
              return true;
            }) || null,
        }),
        create: async (doc: Record<string, unknown>) => {
          const created = {
            _id: new mongoose.Types.ObjectId(),
            refundedCents: 0,
            ...doc,
          };
          transactions.push(created);
          return created;
        },
        updateOne: async (
          filter: { _id?: unknown; providerIntentId?: string },
          update: { $set?: Record<string, unknown> }
        ) => {
          const tx = transactions.find(
            (t) =>
              (filter._id && String(t._id) === String(filter._id)) ||
              (filter.providerIntentId &&
                t.providerIntentId === filter.providerIntentId)
          );
          if (tx && update.$set) Object.assign(tx, update.$set);
          return { modifiedCount: tx ? 1 : 0 };
        },
        findOneAndUpdate: (
          filter: { providerIntentId: string },
          update: { $set?: Record<string, unknown> }
        ) => ({
          lean: async () => {
            let tx = transactions.find(
              (t) => t.providerIntentId === filter.providerIntentId
            );
            if (!tx) {
              tx = {
                _id: new mongoose.Types.ObjectId(),
                providerIntentId: filter.providerIntentId,
                refundedCents: 0,
              };
              transactions.push(tx);
            }
            if (update.$set) Object.assign(tx, update.$set);
            return { ...tx };
          },
        }),
      },
      ProcessedWebhookEvent: {
        findOne: (filter: { eventId: string }) => ({
          lean: async () =>
            webhookEvents.find((e) => e.eventId === filter.eventId) || null,
        }),
        create: async (doc: Record<string, unknown>) => {
          webhookEvents.push(doc);
          return doc;
        },
      },
      OutboxEvent: {
        create: async (doc: Record<string, unknown>) => {
          outbox.push(doc);
          return doc;
        },
      },
    },
  } as unknown as mongoose.Connection;

  const logger = createLogger({ service: 'payment-service', sink: () => {} });
  const service = new PaymentService(
    testEnv,
    logger,
    mockConn,
    downstream,
    stripe
  );
  return {
    service,
    transactions,
    webhookEvents,
    outbox,
    orderState,
    statusUpdates,
    getStripeCreateCalls: () => stripeCreateCalls,
  };
}

test('PaymentService creates authoritative intent, prevents duplicate intents, and confirms Saga on verified webhook', async () => {
  const {
    service,
    transactions,
    outbox,
    orderState,
    getStripeCreateCalls,
  } = createInMemoryPaymentDeps({ orderTotalAmount: 1500 });

  const intent1 = await service.createPaymentIntent(
    { orderId: orderState._id },
    { idempotencyKey: 'pay-idem-123' }
  );
  assert.equal(intent1.success, true);
  assert.equal(intent1.totalAmount, 1500);
  assert.equal(intent1.idempotent, false);

  // Duplicate call reuses active pending intent instead of charging Stripe twice
  const intent2 = await service.createPaymentIntent({ orderId: orderState._id });
  assert.equal(intent2.idempotent, true);
  assert.equal(intent2.paymentIntentId, intent1.paymentIntentId);
  assert.equal(getStripeCreateCalls(), 1);

  // Invalid webhook signature must be rejected
  await assert.rejects(
    () =>
      service.handleStripeWebhook(
        Buffer.from('{}'),
        'bad_sig'
      ),
    /Invalid webhook signature/
  );

  // Verified webhook confirms payment and queues PAYMENT_SUCCESS outbox event
  const rawSuccessEvent = Buffer.from(
    JSON.stringify({
      id: 'evt_success_1',
      type: 'payment_intent.succeeded',
      data: {
        object: {
          id: intent1.paymentIntentId,
          status: 'succeeded',
          amount: 150000,
          amount_received: 150000,
          currency: 'usd',
          metadata: { orderId: orderState._id },
        },
      },
    })
  );

  const wh1 = await service.handleStripeWebhook(rawSuccessEvent, 'valid_sig');
  assert.equal(wh1.received, true);
  assert.equal(orderState.paymentStatus, 'paid');
  assert.equal(transactions[0]?.status, 'SUCCEEDED');
  assert.equal(outbox[0]?.eventType, 'PAYMENT_SUCCESS');

  // Replaying same Stripe event ID is idempotent
  const whReplay = await service.handleStripeWebhook(rawSuccessEvent, 'valid_sig');
  assert.equal(whReplay.received, true);
  assert.equal('note' in whReplay, true);
  if ('note' in whReplay) {
    assert.match(String(whReplay.note), /Duplicate webhook/i);
  }
});

test('PaymentService rejects amount mismatch and triggers Saga failure cancellation on payment_failed', async () => {
  const { service, transactions, outbox, orderState } =
    createInMemoryPaymentDeps({ orderTotalAmount: 2000 });

  const intent = await service.createPaymentIntent({ orderId: orderState._id });

  // Tampered/mismatched received amount must fail closed
  const mismatchedEvent = Buffer.from(
    JSON.stringify({
      id: 'evt_mismatch_1',
      type: 'payment_intent.succeeded',
      data: {
        object: {
          id: intent.paymentIntentId,
          status: 'succeeded',
          amount: 10000,
          amount_received: 10000, // 100 vs 2000 expected
          currency: 'usd',
          metadata: { orderId: orderState._id },
        },
      },
    })
  );

  await assert.rejects(
    () => service.handleStripeWebhook(mismatchedEvent, 'valid_sig'),
    /Payment amount mismatch/
  );
  assert.equal(orderState.paymentStatus, 'pending');
  assert.equal(transactions[0]?.status, 'AMOUNT_MISMATCH');

  // Failed payment webhook releases reservation via order-service & queues PAYMENT_FAILED
  const failedEvent = Buffer.from(
    JSON.stringify({
      id: 'evt_failed_1',
      type: 'payment_intent.payment_failed',
      data: {
        object: {
          id: intent.paymentIntentId,
          status: 'requires_payment_method',
          amount: 200000,
          amount_received: 0,
          currency: 'usd',
          metadata: { orderId: orderState._id },
          last_payment_error: { message: 'Card declined' },
        },
      },
    })
  );

  const whFail = await service.handleStripeWebhook(failedEvent, 'valid_sig');
  assert.equal(whFail.received, true);
  assert.equal(orderState.paymentStatus, 'failed');
  assert.equal(transactions[0]?.status, 'FAILED');
  assert.equal(outbox[outbox.length - 1]?.eventType, 'PAYMENT_FAILED');
});
