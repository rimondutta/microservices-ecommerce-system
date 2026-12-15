import { Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import type { ProductSyncPayload } from '@toyhourse/contracts';
import { AdminRoleGuard, InternalGatewayGuard } from '@toyhourse/service-kit';
import { InventoryService } from './inventory.service.js';

@Controller('api/inventory')
@UseGuards(InternalGatewayGuard)
export class InventoryController {
  constructor(private readonly inventory: InventoryService) {}

  @Post('internal/check')
  @HttpCode(200)
  async check(
    @Body()
    body: {
      items?: Array<{ productId: string; variantId?: string; quantity: number }>;
    }
  ) {
    return this.inventory.checkAvailability(Array.isArray(body?.items) ? body.items : []);
  }

  @Post('internal/reserve')
  @HttpCode(200)
  async reserve(@Body() body: unknown) {
    return this.inventory.reserveStock(body);
  }

  @Post('internal/commit')
  @HttpCode(200)
  async commit(@Body() body: { orderId?: string }) {
    return this.inventory.commitReservation(body?.orderId || '');
  }

  @Post('internal/release')
  @HttpCode(200)
  async release(@Body() body: { orderId?: string; reason?: string }) {
    return this.inventory.releaseReservation(
      body?.orderId || '',
      body?.reason || 'order_cancelled'
    );
  }

  @Post('internal/sync-product')
  @HttpCode(200)
  async syncProduct(@Body() body: ProductSyncPayload) {
    return this.inventory.syncFromCatalog(body);
  }

  @Post('internal/sweep-expired')
  @UseGuards(AdminRoleGuard)
  @HttpCode(200)
  async sweepExpired() {
    return this.inventory.sweepExpiredReservations();
  }
}
