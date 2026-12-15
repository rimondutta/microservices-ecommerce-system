import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Connection, Model } from 'mongoose';
import type { StructuredLogger } from '@toyhourse/logger';
import { getCouponModel, type CouponDoc } from '../models/promotion.schemas.js';

export const PROMOTION_ENV = Symbol('PROMOTION_ENV');
export const PROMOTION_LOGGER = Symbol('PROMOTION_LOGGER');
export const PROMOTION_MONGO_CONN = Symbol('PROMOTION_MONGO_CONN');

export function evaluateCoupon(
  coupon: Pick<
    CouponDoc,
    | 'isActive'
    | 'expiresAt'
    | 'maxUses'
    | 'usedCount'
    | 'minOrderAmount'
    | 'discountType'
    | 'discountValue'
  >,
  subtotal: number,
  now: Date = new Date()
): { valid: true; discountAmount: number } | { valid: false; reason: string } {
  if (!coupon.isActive) {
    return { valid: false, reason: 'Coupon is inactive' };
  }
  if (coupon.expiresAt && new Date(coupon.expiresAt).getTime() < now.getTime()) {
    return { valid: false, reason: 'This coupon has expired' };
  }
  if (coupon.maxUses > 0 && coupon.usedCount >= coupon.maxUses) {
    return { valid: false, reason: 'Coupon usage limit reached' };
  }
  if (coupon.minOrderAmount > 0 && subtotal < coupon.minOrderAmount) {
    return {
      valid: false,
      reason: `Minimum order of ৳${coupon.minOrderAmount} required`,
    };
  }

  const discount =
    coupon.discountType === 'percentage'
      ? Math.round((subtotal * coupon.discountValue) / 100)
      : coupon.discountValue;

  return {
    valid: true,
    discountAmount: Math.max(0, Math.min(discount, subtotal)),
  };
}

@Injectable()
export class PromotionService {
  private readonly coupons: Model<CouponDoc>;

  constructor(
    @Inject(PROMOTION_LOGGER) private readonly logger: StructuredLogger,
    @Inject(PROMOTION_MONGO_CONN) private readonly mongoConn: Connection
  ) {
    this.coupons = getCouponModel(this.mongoConn);
  }

  async validateCoupon(rawCode: string, subtotal: number) {
    if (!rawCode || !rawCode.trim()) {
      throw new BadRequestException('Coupon code is required');
    }
    const coupon = await this.coupons
      .findOne({ code: rawCode.trim().toUpperCase() })
      .lean();
    if (!coupon) {
      throw new NotFoundException('Invalid or inactive coupon code');
    }

    const evaluation = evaluateCoupon(coupon, Number(subtotal) || 0);
    if (!evaluation.valid) {
      throw new BadRequestException(evaluation.reason);
    }

    return {
      valid: true,
      code: coupon.code,
      discountType: coupon.discountType,
      discountValue: coupon.discountValue,
      discountAmount: evaluation.discountAmount,
    };
  }

  async claimCouponUsage(rawCode: string, subtotal: number) {
    const normalized = rawCode.trim().toUpperCase();
    const candidate = await this.coupons.findOne({ code: normalized }).lean();
    if (!candidate) {
      throw new BadRequestException('Invalid coupon code');
    }

    const evaluation = evaluateCoupon(candidate, Number(subtotal) || 0);
    if (!evaluation.valid) {
      throw new BadRequestException(evaluation.reason);
    }

    const claimed = await this.coupons
      .findOneAndUpdate(
        {
          _id: candidate._id,
          isActive: true,
          $and: [
            {
              $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }],
            },
            {
              $or: [
                { maxUses: 0 },
                { $expr: { $lt: ['$usedCount', '$maxUses'] } },
              ],
            },
          ],
        },
        { $inc: { usedCount: 1 } },
        { new: true }
      )
      .lean();

    if (!claimed) {
      throw new BadRequestException('Coupon usage limit reached or expired');
    }

    return {
      claimed: true,
      code: claimed.code,
      discountAmount: evaluation.discountAmount,
    };
  }

  async releaseCouponUsage(rawCode: string) {
    const normalized = rawCode.trim().toUpperCase();
    if (!normalized) return { released: false };
    const res = await this.coupons.updateOne(
      { code: normalized, usedCount: { $gt: 0 } },
      { $inc: { usedCount: -1 } }
    );
    this.logger.info('Released coupon usage', {
      code: normalized,
      modifiedCount: res.modifiedCount,
    });
    return { released: (res.modifiedCount ?? 0) > 0 };
  }

  async listCoupons(): Promise<CouponDoc[]> {
    return this.coupons.find().sort({ createdAt: -1 }).lean();
  }

  async createCoupon(body: {
    code?: string;
    discountType?: 'percentage' | 'fixed';
    discountValue?: number;
    minOrderAmount?: number;
    maxUses?: number;
    isActive?: boolean;
    expiresAt?: string | null;
  }) {
    if (!body.code || typeof body.discountValue !== 'number') {
      throw new BadRequestException('code and discountValue are required');
    }
    const normalized = body.code.trim().toUpperCase();
    const existing = await this.coupons.findOne({ code: normalized }).lean();
    if (existing) {
      throw new BadRequestException('Coupon code already exists');
    }
    return this.coupons.create({
      code: normalized,
      discountType: body.discountType || 'percentage',
      discountValue: body.discountValue,
      minOrderAmount: body.minOrderAmount || 0,
      maxUses: body.maxUses || 0,
      isActive: body.isActive !== false,
      expiresAt: body.expiresAt ? new Date(body.expiresAt) : null,
    });
  }

  async updateCoupon(body: Record<string, unknown>) {
    const id = typeof body.id === 'string' ? body.id : '';
    if (!id) throw new BadRequestException('ID required');
    const { id: _id, ...updates } = body;
    const updated = await this.coupons
      .findByIdAndUpdate(id, updates, { new: true })
      .lean();
    if (!updated) throw new NotFoundException('Coupon not found');
    return updated;
  }

  async deleteCoupon(id: string) {
    if (!id) throw new BadRequestException('ID required');
    await this.coupons.findByIdAndDelete(id);
    return { success: true };
  }
}
