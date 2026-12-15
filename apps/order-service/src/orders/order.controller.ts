import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import type { PaymentStatus } from '@toyhourse/contracts';
import {
  AdminRoleGuard,
  INTERNAL_USER_ROLE_HEADER,
  INTERNAL_USER_ID_HEADER,
  InternalGatewayGuard,
} from '@toyhourse/service-kit';
import { OrderService } from './order.service.js';

@Controller('api')
@UseGuards(InternalGatewayGuard)
export class OrderController {
  constructor(private readonly orders: OrderService) {}

  @Post('store/orders')
  @HttpCode(201)
  async createStoreOrder(
    @Body() body: Record<string, unknown>,
    @Headers(INTERNAL_USER_ID_HEADER) authUserId?: string,
    @Headers('idempotency-key') idempotencyKey?: string
  ) {
    return this.orders.createStoreOrder(body, {
      authenticatedUserId: authUserId,
      idempotencyKey,
    });
  }

  @Post('v1/orders')
  @HttpCode(201)
  async createMobileOrder(
    @Body() body: Record<string, unknown>,
    @Headers(INTERNAL_USER_ID_HEADER) authUserId?: string,
    @Headers('idempotency-key') idempotencyKey?: string
  ) {
    return this.orders.createStoreOrder(
      { source: 'mobile', ...body },
      {
        authenticatedUserId: authUserId,
        idempotencyKey,
      }
    );
  }

  @Post('orders')
  @HttpCode(201)
  async createOrderLegacy(
    @Body() body: Record<string, unknown>,
    @Headers(INTERNAL_USER_ID_HEADER) authUserId?: string,
    @Headers('idempotency-key') idempotencyKey?: string
  ) {
    return this.orders.createStoreOrder(body, {
      authenticatedUserId: authUserId,
      idempotencyKey,
    });
  }

  @Get('orders')
  async listCurrentUserOrders(
    @Headers(INTERNAL_USER_ID_HEADER) authUserId?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string
  ) {
    if (!authUserId) {
      throw new UnauthorizedException('Authentication required');
    }
    return this.orders.getUserOrders(
      authUserId,
      Number(page) || 1,
      Number(limit) || 20
    );
  }

  @Get('store/orders/user')
  async getUserOrders(
    @Headers(INTERNAL_USER_ID_HEADER) authUserId?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string
  ) {
    if (!authUserId) {
      throw new UnauthorizedException('Authentication required');
    }
    return this.orders.getUserOrders(
      authUserId,
      Number(page) || 1,
      Number(limit) || 20
    );
  }

  @Get('store/orders/:id')
  async getStoreOrderById(
    @Param('id') id: string,
    @Headers(INTERNAL_USER_ID_HEADER) authUserId?: string,
    @Headers(INTERNAL_USER_ROLE_HEADER) authRole?: string,
    @Query('token') tokenQuery?: string,
    @Headers('x-guest-token') tokenHeader?: string
  ) {
    return this.orders.getOrderById(
      id,
      authUserId,
      authRole,
      tokenQuery || tokenHeader
    );
  }

  @Get('orders/track')
  async trackOrderGet(
    @Query('orderId') orderId?: string,
    @Query('phone') phone?: string
  ) {
    return this.orders.trackOrder({ orderId, phone });
  }

  @Post('orders/track')
  @HttpCode(200)
  async trackOrderPost(@Body() body: { orderId?: string; phone?: string }) {
    return this.orders.trackOrder({
      orderId: body?.orderId,
      phone: body?.phone,
    });
  }

  @Get('orders/:id/invoice')
  async getOrderInvoice(
    @Param('id') id: string,
    @Headers(INTERNAL_USER_ID_HEADER) authUserId?: string,
    @Headers(INTERNAL_USER_ROLE_HEADER) authRole?: string,
    @Query('token') tokenQuery?: string,
    @Headers('x-guest-token') tokenHeader?: string
  ) {
    return this.orders.getInvoicePayload(
      id,
      authUserId,
      authRole,
      tokenQuery || tokenHeader
    );
  }

  @Post('store/coupons/validate')
  @HttpCode(200)
  async validateCoupon(
    @Body() body: { code?: string; subtotal?: number }
  ) {
    return this.orders.validateCoupon(
      body?.code || '',
      Number(body?.subtotal) || 0
    );
  }

  @Get('settings/shipping')
  async getPublicShippingSettings() {
    return this.orders.getPublicShippingSettings();
  }

  // ---------- Admin endpoints ----------

  @Get('admin/orders')
  @UseGuards(AdminRoleGuard)
  async listAdminOrders(
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('status') status?: string,
    @Query('search') search?: string
  ) {
    return this.orders.listAdminOrders({
      page: Number(page) || 1,
      limit: Number(limit) || 20,
      status,
      search,
    });
  }

  @Get('admin/orders/:id')
  @UseGuards(AdminRoleGuard)
  async getAdminOrder(@Param('id') id: string) {
    return this.orders.getAdminOrderById(id);
  }

  @Put('admin/orders/:id')
  @UseGuards(AdminRoleGuard)
  async updateAdminOrder(
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers(INTERNAL_USER_ID_HEADER) actorId?: string
  ) {
    return this.orders.updateAdminOrder(id, body, actorId);
  }

  @Delete('admin/orders/:id')
  @UseGuards(AdminRoleGuard)
  async deleteAdminOrder(@Param('id') id: string) {
    return this.orders.deleteAdminOrder(id);
  }

  @Post('admin/orders/:id/invoice/regenerate')
  @UseGuards(AdminRoleGuard)
  @HttpCode(200)
  async regenerateInvoice(@Param('id') id: string) {
    return this.orders.regenerateInvoiceNumber(id);
  }

  @Get('admin/coupons')
  @UseGuards(AdminRoleGuard)
  async listAdminCoupons() {
    return this.orders.listCoupons();
  }

  @Post('admin/coupons')
  @UseGuards(AdminRoleGuard)
  @HttpCode(201)
  async createAdminCoupon(@Body() body: Record<string, unknown>) {
    return this.orders.createCoupon(body);
  }

  @Patch('admin/coupons')
  @UseGuards(AdminRoleGuard)
  async updateAdminCoupon(@Body() body: Record<string, unknown>) {
    return this.orders.updateCoupon(body);
  }

  @Delete('admin/coupons')
  @UseGuards(AdminRoleGuard)
  async deleteAdminCoupon(@Query('id') id?: string) {
    return this.orders.deleteCoupon(id || '');
  }

  @Get('admin/settings/shipping')
  @UseGuards(AdminRoleGuard)
  async getAdminShippingSettings() {
    return this.orders.getPublicShippingSettings();
  }

  @Put('admin/settings/shipping')
  @UseGuards(AdminRoleGuard)
  async updateAdminShippingSettings(@Body() body: Record<string, unknown>) {
    return this.orders.updateShippingSettings(body);
  }

  @Get('admin/settings/couriers')
  @UseGuards(AdminRoleGuard)
  async getAdminCouriers() {
    return this.orders.listCouriers();
  }

  @Post('admin/settings/couriers')
  @UseGuards(AdminRoleGuard)
  @HttpCode(201)
  async createAdminCourier(@Body() body: Record<string, unknown>) {
    return this.orders.createCourier(body);
  }

  @Put('admin/settings/couriers')
  @UseGuards(AdminRoleGuard)
  async updateAdminCourier(@Body() body: Record<string, unknown>) {
    return this.orders.updateCourier(body);
  }

  @Delete('admin/settings/couriers')
  @UseGuards(AdminRoleGuard)
  async deleteAdminCourier(
    @Query('code') code?: string,
    @Headers(INTERNAL_USER_ROLE_HEADER) authRole?: string
  ) {
    if (authRole !== 'admin') {
      throw new ForbiddenException('Admin role required to delete courier');
    }
    return this.orders.deleteCourier(code || '');
  }

  // ---------- Internal service-to-service endpoints (Phase 6 Payment Saga) ----------

  @Get('orders/internal/:id')
  async getInternalOrder(@Param('id') id: string) {
    return this.orders.getInternalOrderForPayment(id);
  }

  @Post('orders/internal/:id/payment-status')
  @HttpCode(200)
  async applyInternalPaymentStatus(
    @Param('id') id: string,
    @Body()
    body: {
      paymentStatus?: PaymentStatus;
      paymentIntentId?: string;
      reason?: string;
    }
  ) {
    if (!body?.paymentStatus) {
      throw new BadRequestException('paymentStatus is required');
    }
    return this.orders.applyInternalPaymentStatus(id, {
      paymentStatus: body.paymentStatus,
      paymentIntentId: body.paymentIntentId,
      reason: body.reason,
    });
  }
}
