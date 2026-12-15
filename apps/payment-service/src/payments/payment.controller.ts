import {
  BadRequestException,
  Body,
  Controller,
  Headers,
  HttpCode,
  Options,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import {
  AdminRoleGuard,
  INTERNAL_USER_ID_HEADER,
  InternalGatewayGuard,
} from '@toyhourse/service-kit';
import { PaymentService } from './payment.service.js';

interface RequestWithRawBody extends FastifyRequest {
  rawBody?: Buffer;
}

@Controller('api')
export class PaymentController {
  constructor(private readonly payments: PaymentService) {}

  @Post('payment/create-intent')
  @UseGuards(InternalGatewayGuard)
  @HttpCode(200)
  async createIntent(
    @Body() body: Record<string, unknown>,
    @Headers(INTERNAL_USER_ID_HEADER) authUserId?: string,
    @Headers('idempotency-key') idempotencyKey?: string
  ) {
    return this.payments.createPaymentIntent(body || {}, {
      authenticatedUserId: authUserId,
      idempotencyKey,
    });
  }

  @Options('payment/create-intent')
  @HttpCode(204)
  createIntentPreflight(): void {}

  @Post('payment/webhook')
  @HttpCode(200)
  async stripeWebhook(
    @Req() req: RequestWithRawBody,
    @Headers('stripe-signature') signature?: string
  ) {
    if (!req.rawBody) {
      throw new BadRequestException('Raw request payload missing for webhook verification');
    }
    return this.payments.handleStripeWebhook(req.rawBody, signature);
  }

  @Post('admin/payment/reconcile/:orderId')
  @UseGuards(InternalGatewayGuard, AdminRoleGuard)
  @HttpCode(200)
  async reconcileOrder(@Param('orderId') orderId: string) {
    return this.payments.reconcileOrderPayment(orderId);
  }

  @Post('admin/payment/refund/:orderId')
  @UseGuards(InternalGatewayGuard, AdminRoleGuard)
  @HttpCode(200)
  async refundOrder(
    @Param('orderId') orderId: string,
    @Body() body: { amountBdt?: number; reason?: string }
  ) {
    return this.payments.refundOrderPayment(
      orderId,
      body?.amountBdt,
      body?.reason
    );
  }
}
