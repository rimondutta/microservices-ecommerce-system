import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Connection, Model } from 'mongoose';
import { Types } from 'mongoose';
import type { UserRole } from '@toyhourse/contracts';
import type { StructuredLogger } from '@toyhourse/logger';
import { getUserProfileModel, type UserProfileDoc } from '../models/user.schemas.js';

export const USER_ENV = Symbol('USER_ENV');
export const USER_LOGGER = Symbol('USER_LOGGER');
export const USER_MONGO_CONN = Symbol('USER_MONGO_CONN');

const ADDRESS_STRING_FIELDS = [
  'label',
  'fullName',
  'streetAddress',
  'city',
  'state',
  'zipCode',
  'phoneNumber',
] as const;

const EXPO_PUSH_TOKEN_REGEX = /^Expo(?:nent)?PushToken\[[A-Za-z0-9_-]+\]$/;

@Injectable()
export class UserService {
  private readonly profiles: Model<UserProfileDoc>;

  constructor(
    @Inject(USER_LOGGER) private readonly logger: StructuredLogger,
    @Inject(USER_MONGO_CONN) private readonly mongoConn: Connection
  ) {
    this.profiles = getUserProfileModel(this.mongoConn);
  }

  private assertValidUserId(userId: string): Types.ObjectId {
    if (!Types.ObjectId.isValid(userId)) {
      throw new BadRequestException('Invalid user ID');
    }
    return new Types.ObjectId(userId);
  }

  async ensureProfile(params: {
    userId: string;
    email?: string;
    role?: string;
    name?: string;
  }): Promise<UserProfileDoc | null> {
    const _id = this.assertValidUserId(params.userId);
    const existing = await this.profiles.findById(_id).lean();
    if (existing) return existing;
    if (!params.email) return null;

    const normalizedEmail = params.email.trim().toLowerCase();
    const role: UserRole =
      params.role === 'admin' || params.role === 'manager'
        ? params.role
        : 'customer';

    return this.profiles
      .findOneAndUpdate(
        { _id },
        {
          $setOnInsert: {
            _id,
            email: normalizedEmail,
            name: params.name?.trim() || normalizedEmail.split('@')[0] || 'Customer',
            role,
            addresses: [],
            expoPushTokens: [],
            wishlistProductIds: [],
            ordersCount: 0,
            totalSpent: 0,
          },
        },
        { upsert: true, new: true }
      )
      .lean();
  }

  async getProfile(
    userId: string,
    identity?: { email?: string; role?: string }
  ) {
    const user = await this.ensureProfile({
      userId,
      email: identity?.email,
      role: identity?.role,
    });
    if (!user) {
      throw new NotFoundException('User not found');
    }

    return {
      success: true,
      profile: {
        id: String(user._id),
        name: user.name || '',
        email: user.email,
        role: user.role || 'customer',
        image: user.image ?? null,
        addresses: user.addresses ?? [],
        wishlistProductIds: user.wishlistProductIds ?? [],
        createdAt: user.createdAt ?? null,
      },
    };
  }

  async updateProfile(
    userId: string,
    body: Record<string, unknown>,
    identity?: { email?: string; role?: string }
  ) {
    await this.ensureProfile({
      userId,
      email: identity?.email,
      role: identity?.role,
    });
    const _id = this.assertValidUserId(userId);
    const updates: Record<string, string> = {};

    if (typeof body.name === 'string') {
      const cleanName = body.name.trim().slice(0, 80);
      if (cleanName.length < 2) {
        throw new BadRequestException('Name must be at least 2 characters');
      }
      updates.name = cleanName;
    }

    if (typeof body.image === 'string' && body.image.trim()) {
      const img = body.image.trim();
      if (!img.startsWith('https://') && !img.startsWith('/')) {
        throw new BadRequestException('Invalid image URL');
      }
      updates.image = img;
    }

    if (Object.keys(updates).length === 0) {
      throw new BadRequestException('No valid profile fields provided');
    }

    const updated = await this.profiles
      .findByIdAndUpdate(_id, { $set: updates }, { new: true })
      .lean();
    if (!updated) {
      throw new NotFoundException('User not found');
    }

    return {
      success: true,
      profile: {
        id: String(updated._id),
        name: updated.name,
        email: updated.email,
        role: updated.role,
        image: updated.image ?? null,
        createdAt: updated.createdAt ?? null,
      },
    };
  }

  async listAddresses(userId: string) {
    const _id = this.assertValidUserId(userId);
    const user = await this.profiles.findById(_id).select('addresses').lean();
    if (!user) {
      throw new NotFoundException('User not found');
    }
    return {
      success: true,
      data: user.addresses ?? [],
      addresses: user.addresses ?? [],
    };
  }

  async addAddress(
    userId: string,
    body: Record<string, unknown>,
    identity?: { email?: string; role?: string }
  ) {
    await this.ensureProfile({
      userId,
      email: identity?.email,
      role: identity?.role,
    });
    const _id = this.assertValidUserId(userId);

    const label =
      typeof body.label === 'string' && body.label.trim()
        ? body.label.trim().slice(0, 30)
        : 'Home';
    const fullName =
      typeof body.fullName === 'string' ? body.fullName.trim().slice(0, 100) : '';
    const streetAddress =
      typeof body.streetAddress === 'string'
        ? body.streetAddress.trim().slice(0, 250)
        : '';
    const city =
      typeof body.city === 'string' ? body.city.trim().slice(0, 80) : '';

    if (!fullName || !streetAddress || !city) {
      throw new BadRequestException(
        'Full name, street address, and city are required'
      );
    }

    const isDefault = Boolean(body.isDefault);
    if (isDefault) {
      await this.profiles.updateOne(
        { _id },
        { $set: { 'addresses.$[].isDefault': false } }
      );
    }

    const newAddress = {
      _id: new Types.ObjectId(),
      label,
      fullName,
      streetAddress,
      city,
      state: typeof body.state === 'string' ? body.state.trim().slice(0, 80) : '',
      zipCode:
        typeof body.zipCode === 'string' ? body.zipCode.trim().slice(0, 20) : '',
      phoneNumber:
        typeof body.phoneNumber === 'string'
          ? body.phoneNumber.trim().slice(0, 30)
          : '',
      isDefault,
    };

    const user = await this.profiles
      .findByIdAndUpdate(
        _id,
        { $push: { addresses: newAddress } },
        { new: true }
      )
      .select('addresses')
      .lean();

    return {
      success: true,
      data: user?.addresses ?? [],
      addresses: user?.addresses ?? [],
    };
  }

  async updateAddress(
    userId: string,
    addressId: string,
    body: Record<string, unknown>
  ) {
    const _id = this.assertValidUserId(userId);
    if (!Types.ObjectId.isValid(addressId)) {
      throw new BadRequestException('Invalid address ID');
    }

    const updateFields: Record<string, unknown> = {};
    for (const key of ADDRESS_STRING_FIELDS) {
      if (typeof body[key] === 'string') {
        updateFields[`addresses.$.${key}`] = String(body[key]).trim();
      }
    }

    if (typeof body.isDefault === 'boolean') {
      if (body.isDefault) {
        await this.profiles.updateOne(
          { _id },
          { $set: { 'addresses.$[].isDefault': false } }
        );
      }
      updateFields['addresses.$.isDefault'] = body.isDefault;
    }

    if (Object.keys(updateFields).length === 0) {
      throw new BadRequestException('No valid fields to update');
    }

    const user = await this.profiles
      .findOneAndUpdate(
        { _id, 'addresses._id': new Types.ObjectId(addressId) },
        { $set: updateFields },
        { new: true }
      )
      .select('addresses')
      .lean();

    if (!user) {
      throw new NotFoundException('Address not found');
    }

    return {
      success: true,
      data: user.addresses ?? [],
      addresses: user.addresses ?? [],
    };
  }

  async deleteAddress(userId: string, addressId: string) {
    const _id = this.assertValidUserId(userId);
    if (!Types.ObjectId.isValid(addressId)) {
      throw new BadRequestException('Invalid address ID');
    }

    const user = await this.profiles
      .findByIdAndUpdate(
        _id,
        { $pull: { addresses: { _id: new Types.ObjectId(addressId) } } },
        { new: true }
      )
      .select('addresses')
      .lean();

    if (!user) {
      throw new NotFoundException('User not found');
    }

    return {
      success: true,
      data: user.addresses ?? [],
      addresses: user.addresses ?? [],
    };
  }

  async registerPushToken(userId: string, rawToken: string) {
    const _id = this.assertValidUserId(userId);
    const pushToken = rawToken.trim();
    if (!pushToken) {
      throw new BadRequestException('pushToken is required.');
    }
    if (!EXPO_PUSH_TOKEN_REGEX.test(pushToken)) {
      throw new BadRequestException('Invalid Expo push token format.');
    }

    await this.profiles.updateOne(
      { _id },
      {
        $addToSet: { expoPushTokens: pushToken },
        $set: { pushToken },
      }
    );

    return { success: true, message: 'Push token registered.' };
  }

  async getInternalPushTokens(userId: string) {
    const _id = this.assertValidUserId(userId);
    const user = await this.profiles
      .findById(_id)
      .select('expoPushTokens pushToken email name')
      .lean();
    if (!user) {
      return { tokens: [] as string[], email: undefined, name: undefined };
    }
    const tokens = Array.from(
      new Set([
        ...(user.expoPushTokens ?? []),
        ...(user.pushToken ? [user.pushToken] : []),
      ])
    ).filter(Boolean);
    return { tokens, email: user.email, name: user.name };
  }

  async getWishlist(userId: string) {
    const _id = this.assertValidUserId(userId);
    const user = await this.profiles
      .findById(_id)
      .select('wishlistProductIds')
      .lean();
    return { productIds: user?.wishlistProductIds ?? [] };
  }

  async addToWishlist(userId: string, productId: string) {
    const _id = this.assertValidUserId(userId);
    if (!Types.ObjectId.isValid(productId)) {
      throw new BadRequestException('Invalid productId');
    }
    const user = await this.profiles
      .findByIdAndUpdate(
        _id,
        { $addToSet: { wishlistProductIds: productId } },
        { new: true }
      )
      .select('wishlistProductIds')
      .lean();
    return { productIds: user?.wishlistProductIds ?? [] };
  }

  async removeFromWishlist(userId: string, productId: string) {
    const _id = this.assertValidUserId(userId);
    const user = await this.profiles
      .findByIdAndUpdate(
        _id,
        { $pull: { wishlistProductIds: productId } },
        { new: true }
      )
      .select('wishlistProductIds')
      .lean();
    return { productIds: user?.wishlistProductIds ?? [] };
  }

  async listAdminCustomers(
    currentUserRole: string,
    pagination?: { page?: unknown; limit?: unknown }
  ) {
    const page = Math.max(1, Number.parseInt(String(pagination?.page ?? '1'), 10) || 1);
    const limit = Math.min(
      100,
      Math.max(1, Number.parseInt(String(pagination?.limit ?? '50'), 10) || 50)
    );
    const skip = (page - 1) * limit;

    const [customers, total] = await Promise.all([
      this.profiles
        .find({ role: 'customer' })
        .select('name email createdAt ordersCount totalSpent lastOrderDate')
        .sort({ createdAt: -1, _id: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      this.profiles.countDocuments({ role: 'customer' }),
    ]);

    return {
      customers,
      currentUserRole,
      meta: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    };
  }

  async deleteCustomer(customerId: string, requesterRole: string) {
    if (requesterRole !== 'admin') {
      throw new ForbiddenException(
        'Permission denied: Managers are not allowed to remove customers.'
      );
    }
    if (!customerId || !Types.ObjectId.isValid(customerId)) {
      throw new BadRequestException('Customer ID required');
    }
    const customer = await this.profiles.findById(customerId).lean();
    if (!customer) {
      return { success: true, message: 'Customer already removed' };
    }
    if (customer.role !== 'customer') {
      throw new BadRequestException(
        'Cannot delete staff or administrator accounts from the customers list.'
      );
    }
    await this.profiles.deleteOne({ _id: customerId });
    return {
      success: true,
      message: `Customer ${customer.name || customer.email} deleted successfully.`,
    };
  }

  async listStaffUsers() {
    const users = await this.profiles
      .find({ role: { $in: ['admin', 'manager'] } })
      .select('name email role image createdAt')
      .sort({ createdAt: -1 })
      .lean();
    return { users };
  }

  /**
   * Projects order counts and spend from RabbitMQ order lifecycle events into users_db
   * so /api/admin/customers never queries orders_db across service boundaries.
   */
  async projectOrderStatsFromEvent(params: {
    userId?: string;
    totalAmount?: number;
    occurredAt?: string;
  }) {
    if (!params.userId || !Types.ObjectId.isValid(params.userId)) {
      return;
    }
    const orderDate = params.occurredAt ? new Date(params.occurredAt) : new Date();
    await this.profiles.updateOne(
      { _id: new Types.ObjectId(params.userId) },
      {
        $inc: {
          ordersCount: 1,
          totalSpent: Math.max(0, Number(params.totalAmount) || 0),
        },
        $max: { lastOrderDate: orderDate },
      }
    );
    this.logger.debug('Projected customer order summary stats', {
      userId: params.userId,
    });
  }
}
