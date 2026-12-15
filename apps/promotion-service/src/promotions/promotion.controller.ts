import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AdminRoleGuard, InternalGatewayGuard } from '@toyhourse/service-kit';
import { PromotionService } from './promotion.service.js';

@Controller('api')
@UseGuards(InternalGatewayGuard)
export class PromotionController {
  constructor(private readonly promotions: PromotionService) {}

  @Post('store/coupons/validate')
  @HttpCode(200)
  async validateCoupon(
    @Body() body: { code?: string; subtotal?: number }
  ) {
    return this.promotions.validateCoupon(
      body?.code || '',
      Number(body?.subtotal) || 0
    );
  }

  @Get('admin/coupons')
  @UseGuards(AdminRoleGuard)
  async listAdminCoupons() {
    return this.promotions.listCoupons();
  }

  @Post('admin/coupons')
  @UseGuards(AdminRoleGuard)
  @HttpCode(201)
  async createAdminCoupon(@Body() body: Record<string, unknown>) {
    return this.promotions.createCoupon(body);
  }

  @Patch('admin/coupons')
  @UseGuards(AdminRoleGuard)
  async updateAdminCoupon(@Body() body: Record<string, unknown>) {
    return this.promotions.updateCoupon(body);
  }

  @Delete('admin/coupons')
  @UseGuards(AdminRoleGuard)
  async deleteAdminCoupon(@Query('id') id?: string) {
    return this.promotions.deleteCoupon(id || '');
  }

  @Post('promotions/internal/claim')
  @HttpCode(200)
  async claimInternal(@Body() body: { code?: string; subtotal?: number }) {
    return this.promotions.claimCouponUsage(
      body?.code || '',
      Number(body?.subtotal) || 0
    );
  }

  @Post('promotions/internal/release')
  @HttpCode(200)
  async releaseInternal(@Body() body: { code?: string }) {
    return this.promotions.releaseCouponUsage(body?.code || '');
  }
}
