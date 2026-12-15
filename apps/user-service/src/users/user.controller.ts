import {
  Body,
  Controller,
  Delete,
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
import {
  AdminRoleGuard,
  INTERNAL_USER_EMAIL_HEADER,
  INTERNAL_USER_ID_HEADER,
  INTERNAL_USER_ROLE_HEADER,
  InternalGatewayGuard,
} from '@toyhourse/service-kit';
import { UserService } from './user.service.js';

@Controller('api')
@UseGuards(InternalGatewayGuard)
export class UserController {
  constructor(private readonly users: UserService) {}

  private requireAuthUser(userId?: string): string {
    if (!userId) {
      throw new UnauthorizedException('Authentication required');
    }
    return userId;
  }

  @Get('users/profile')
  async getProfile(
    @Headers(INTERNAL_USER_ID_HEADER) userId?: string,
    @Headers(INTERNAL_USER_EMAIL_HEADER) email?: string,
    @Headers(INTERNAL_USER_ROLE_HEADER) role?: string
  ) {
    return this.users.getProfile(this.requireAuthUser(userId), { email, role });
  }

  @Put('users/profile')
  async updateProfile(
    @Body() body: Record<string, unknown>,
    @Headers(INTERNAL_USER_ID_HEADER) userId?: string,
    @Headers(INTERNAL_USER_EMAIL_HEADER) email?: string,
    @Headers(INTERNAL_USER_ROLE_HEADER) role?: string
  ) {
    return this.users.updateProfile(this.requireAuthUser(userId), body, {
      email,
      role,
    });
  }

  @Get('auth/mobile/me')
  async getMobileMe(
    @Headers(INTERNAL_USER_ID_HEADER) userId?: string,
    @Headers(INTERNAL_USER_EMAIL_HEADER) email?: string,
    @Headers(INTERNAL_USER_ROLE_HEADER) role?: string
  ) {
    return this.users.getProfile(this.requireAuthUser(userId), { email, role });
  }

  @Put('auth/mobile/update-profile')
  async updateMobileProfilePut(
    @Body() body: Record<string, unknown>,
    @Headers(INTERNAL_USER_ID_HEADER) userId?: string,
    @Headers(INTERNAL_USER_EMAIL_HEADER) email?: string,
    @Headers(INTERNAL_USER_ROLE_HEADER) role?: string
  ) {
    return this.users.updateProfile(this.requireAuthUser(userId), body, {
      email,
      role,
    });
  }

  @Patch('auth/mobile/update-profile')
  async updateMobileProfilePatch(
    @Body() body: Record<string, unknown>,
    @Headers(INTERNAL_USER_ID_HEADER) userId?: string,
    @Headers(INTERNAL_USER_EMAIL_HEADER) email?: string,
    @Headers(INTERNAL_USER_ROLE_HEADER) role?: string
  ) {
    return this.users.updateProfile(this.requireAuthUser(userId), body, {
      email,
      role,
    });
  }

  @Get('users/addresses')
  async listAddresses(@Headers(INTERNAL_USER_ID_HEADER) userId?: string) {
    return this.users.listAddresses(this.requireAuthUser(userId));
  }

  @Post('users/addresses')
  @HttpCode(201)
  async addAddress(
    @Body() body: Record<string, unknown>,
    @Headers(INTERNAL_USER_ID_HEADER) userId?: string,
    @Headers(INTERNAL_USER_EMAIL_HEADER) email?: string,
    @Headers(INTERNAL_USER_ROLE_HEADER) role?: string
  ) {
    return this.users.addAddress(this.requireAuthUser(userId), body, {
      email,
      role,
    });
  }

  @Put('users/addresses/:addressId')
  async updateAddress(
    @Param('addressId') addressId: string,
    @Body() body: Record<string, unknown>,
    @Headers(INTERNAL_USER_ID_HEADER) userId?: string
  ) {
    return this.users.updateAddress(
      this.requireAuthUser(userId),
      addressId,
      body
    );
  }

  @Delete('users/addresses/:addressId')
  async deleteAddress(
    @Param('addressId') addressId: string,
    @Headers(INTERNAL_USER_ID_HEADER) userId?: string
  ) {
    return this.users.deleteAddress(this.requireAuthUser(userId), addressId);
  }

  @Patch('mobile/push-token')
  async registerPushToken(
    @Body() body: { pushToken?: string; token?: string },
    @Headers(INTERNAL_USER_ID_HEADER) userId?: string
  ) {
    return this.users.registerPushToken(
      this.requireAuthUser(userId),
      String(body?.pushToken ?? body?.token ?? '')
    );
  }

  @Get('users/wishlist')
  async getWishlist(@Headers(INTERNAL_USER_ID_HEADER) userId?: string) {
    return this.users.getWishlist(this.requireAuthUser(userId));
  }

  @Post('users/wishlist')
  @HttpCode(200)
  async addToWishlist(
    @Body() body: { productId?: string },
    @Headers(INTERNAL_USER_ID_HEADER) userId?: string
  ) {
    return this.users.addToWishlist(
      this.requireAuthUser(userId),
      String(body?.productId || '')
    );
  }

  @Delete('users/wishlist/:productId')
  async removeFromWishlist(
    @Param('productId') productId: string,
    @Headers(INTERNAL_USER_ID_HEADER) userId?: string
  ) {
    return this.users.removeFromWishlist(
      this.requireAuthUser(userId),
      productId
    );
  }

  @Get('admin/customers')
  @UseGuards(AdminRoleGuard)
  async listCustomers(
    @Headers(INTERNAL_USER_ROLE_HEADER) role?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string
  ) {
    return this.users.listAdminCustomers(role || 'admin', { page, limit });
  }

  @Delete('admin/customers')
  @UseGuards(AdminRoleGuard)
  async deleteCustomer(
    @Query('id') id?: string,
    @Headers(INTERNAL_USER_ROLE_HEADER) role?: string
  ) {
    return this.users.deleteCustomer(id || '', role || 'manager');
  }

  @Get('admin/users')
  @UseGuards(AdminRoleGuard)
  async listStaffUsers() {
    return this.users.listStaffUsers();
  }

  @Get('admin/profile')
  @UseGuards(AdminRoleGuard)
  async getAdminProfile(
    @Headers(INTERNAL_USER_ID_HEADER) userId?: string,
    @Headers(INTERNAL_USER_EMAIL_HEADER) email?: string,
    @Headers(INTERNAL_USER_ROLE_HEADER) role?: string
  ) {
    return this.users.getProfile(this.requireAuthUser(userId), { email, role });
  }

  @Put('admin/profile')
  @UseGuards(AdminRoleGuard)
  async updateAdminProfile(
    @Body() body: Record<string, unknown>,
    @Headers(INTERNAL_USER_ID_HEADER) userId?: string,
    @Headers(INTERNAL_USER_EMAIL_HEADER) email?: string,
    @Headers(INTERNAL_USER_ROLE_HEADER) role?: string
  ) {
    return this.users.updateProfile(this.requireAuthUser(userId), body, {
      email,
      role,
    });
  }

  @Get('users/internal/:id/push-tokens')
  async getInternalPushTokens(@Param('id') id: string) {
    return this.users.getInternalPushTokens(id);
  }
}
