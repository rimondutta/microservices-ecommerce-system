import {
  Controller,
  Get,
  Headers,
  Options,
  Param,
  Patch,
  Query,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import {
  INTERNAL_USER_ID_HEADER,
  InternalGatewayGuard,
} from '@toyhourse/service-kit';
import { NotificationService } from './notification.service.js';

@Controller('api/notifications')
@UseGuards(InternalGatewayGuard)
export class NotificationController {
  constructor(private readonly notifications: NotificationService) {}

  private requireUser(userId?: string): string {
    if (!userId) {
      throw new UnauthorizedException('Unauthorized');
    }
    return userId;
  }

  @Get()
  async list(
    @Headers(INTERNAL_USER_ID_HEADER) userId?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string
  ) {
    return this.notifications.listUserNotifications(
      this.requireUser(userId),
      Number(page) || 1,
      Number(limit) || 20
    );
  }

  @Get('unread-count')
  async unreadCount(@Headers(INTERNAL_USER_ID_HEADER) userId?: string) {
    return this.notifications.getUnreadCount(this.requireUser(userId));
  }

  @Patch('read-all')
  async readAll(@Headers(INTERNAL_USER_ID_HEADER) userId?: string) {
    return this.notifications.markAllAsRead(this.requireUser(userId));
  }

  @Patch(':id/read')
  async markRead(
    @Param('id') id: string,
    @Headers(INTERNAL_USER_ID_HEADER) userId?: string
  ) {
    return this.notifications.markOneAsRead(id, this.requireUser(userId));
  }

  @Options()
  preflight(): void {}
}
