import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  AdminRoleGuard,
  INTERNAL_USER_ID_HEADER,
  InternalGatewayGuard,
} from '@toyhourse/service-kit';
import { AuthService } from './auth.service.js';

@Controller('api')
@UseGuards(InternalGatewayGuard)
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Post('auth/register')
  async register(@Body() body: { name?: unknown; email?: unknown; password?: unknown }) {
    return this.authService.register(body || {});
  }

  @Post('auth/mobile/login')
  @HttpCode(200)
  async mobileLogin(@Body() body: { email?: unknown; password?: unknown }) {
    return this.authService.mobileLogin(body || {});
  }

  @Post('auth/mobile/google')
  @HttpCode(200)
  async googleLogin(@Body() body: { accessToken?: string }) {
    return this.authService.googleMobileLogin(body?.accessToken || '');
  }

  @Post('auth/forgot-password')
  @HttpCode(200)
  async forgotPassword(@Body() body: { email?: unknown }) {
    return this.authService.forgotPassword(body?.email);
  }

  @Post('auth/verify-reset-otp')
  @HttpCode(200)
  async verifyResetOtp(@Body() body: { email?: unknown; otp?: unknown }) {
    return this.authService.verifyResetOtp(body?.email, body?.otp);
  }

  @Post('auth/reset-password')
  @HttpCode(200)
  async resetPassword(@Body() body: { resetToken?: string; newPassword?: string }) {
    return this.authService.resetPassword(
      body?.resetToken || '',
      body?.newPassword || ''
    );
  }

  @Post('auth/internal/verify-credentials')
  @HttpCode(200)
  async internalVerifyCredentials(
    @Body() body: { email?: unknown; password?: unknown }
  ) {
    return { success: true, user: await this.authService.verifyCredentials(body || {}) };
  }

  @Post('auth/internal/oauth-upsert')
  @HttpCode(200)
  async internalOauthUpsert(
    @Body() body: { email?: string; name?: string; image?: string }
  ) {
    return {
      success: true,
      user: await this.authService.oauthUpsert({
        email: body?.email || '',
        name: body?.name || 'Customer',
        image: body?.image,
      }),
    };
  }

  @Get('admin/invite')
  @UseGuards(AdminRoleGuard)
  async listAdmins() {
    return this.authService.listAdmins();
  }

  @Post('admin/invite')
  @UseGuards(AdminRoleGuard)
  async inviteAdmin(@Body() body: { email?: unknown; name?: unknown; role?: unknown }) {
    return this.authService.inviteAdmin(body || {});
  }

  @Patch('admin/invite')
  @UseGuards(AdminRoleGuard)
  async resetAdminPassword(@Body() body: { userId?: string }) {
    return this.authService.resetAdminPassword(body?.userId || '');
  }

  @Delete('admin/invite')
  @UseGuards(AdminRoleGuard)
  async deleteAdmin(
    @Query('id') id: string,
    @Headers(INTERNAL_USER_ID_HEADER) requestingUserId?: string
  ) {
    return this.authService.deleteAdmin(id, requestingUserId);
  }
}
