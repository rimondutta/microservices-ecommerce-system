import { createHash, randomBytes } from 'node:crypto';
import type { ShippingZone } from '@toyhourse/contracts';

export interface CatalogVariantView {
  _id?: string;
  attributes?: Record<string, string>;
  sku?: string;
  price?: number;
  stock?: number;
  image?: string;
}

export interface CatalogProductView {
  _id: string;
  title: string;
  slug?: string;
  price: number;
  compareAtPrice?: number;
  images?: string[];
  inventory?: number;
  isFreeShipping?: boolean;
  hasVariations?: boolean;
  variants?: CatalogVariantView[];
}

export interface ShippingSettingsConfig {
  insideDhakaRate: number;
  outsideDhakaRate: number;
  freeShippingEnabled: boolean;
  freeShippingMinOrder: number;
  freeShippingZone: 'inside_dhaka' | 'outside_dhaka' | 'all';
}

export interface CouponLike {
  code: string;
  discountType: 'percentage' | 'fixed';
  discountValue: number;
  minOrderAmount: number;
  maxUses: number;
  usedCount: number;
  isActive: boolean;
  expiresAt?: Date | string | null;
}

export const DEFAULT_SHIPPING_SETTINGS: ShippingSettingsConfig = {
  insideDhakaRate: 120,
  outsideDhakaRate: 150,
  freeShippingEnabled: false,
  freeShippingMinOrder: 0,
  freeShippingZone: 'all',
};

export function hashGuestAccessToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function generateGuestAccessToken(): { raw: string; hash: string } {
  const raw = randomBytes(24).toString('hex');
  return { raw, hash: hashGuestAccessToken(raw) };
}

export function evaluateCouponDiscount(
  coupon: CouponLike,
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

  let discount = 0;
  if (coupon.discountType === 'percentage') {
    discount = Math.round((subtotal * coupon.discountValue) / 100);
  } else {
    discount = coupon.discountValue;
  }

  return {
    valid: true,
    discountAmount: Math.max(0, Math.min(discount, subtotal)),
  };
}

export function calculateShippingCost(params: {
  subtotal: number;
  shippingZone: ShippingZone;
  allItemsFreeShipping: boolean;
  settings?: Partial<ShippingSettingsConfig>;
}): number {
  if (params.allItemsFreeShipping) {
    return 0;
  }

  const cfg: ShippingSettingsConfig = {
    ...DEFAULT_SHIPPING_SETTINGS,
    ...params.settings,
  };

  if (cfg.freeShippingEnabled && params.subtotal >= (cfg.freeShippingMinOrder || 0)) {
    if (
      cfg.freeShippingZone === 'all' ||
      cfg.freeShippingZone === params.shippingZone
    ) {
      return 0;
    }
  }

  return params.shippingZone === 'inside_dhaka'
    ? Number(cfg.insideDhakaRate) || 120
    : Number(cfg.outsideDhakaRate) || 150;
}

export interface PricedOrderItem {
  productId: string;
  variantId?: string;
  variantOptions?: Record<string, string>;
  title: string;
  price: number;
  quantity: number;
  imageUrl?: string;
  isFreeShipping: boolean;
}

export function resolveAuthoritativeItems(
  requestedItems: Array<{
    productId: string;
    variantId?: string;
    variantOptions?: Record<string, string>;
    quantity: number;
  }>,
  catalogProducts: Map<string, CatalogProductView>
): { items: PricedOrderItem[]; subtotal: number; allItemsFreeShipping: boolean } {
  const priced: PricedOrderItem[] = [];
  let subtotal = 0;
  let allItemsFreeShipping = true;

  for (const reqItem of requestedItems) {
    const product = catalogProducts.get(reqItem.productId);
    if (!product) {
      throw new Error(`Product not found: ${reqItem.productId}`);
    }

    let unitPrice = Number(product.price);
    let imageUrl = product.images?.[0];
    let resolvedVariantOptions = reqItem.variantOptions;

    if (reqItem.variantId && Array.isArray(product.variants)) {
      const variant = product.variants.find(
        (v) => String(v._id || '') === reqItem.variantId
      );
      if (!variant) {
        throw new Error(
          `Variant ${reqItem.variantId} not found for product ${product.title}`
        );
      }
      if (typeof variant.price === 'number' && variant.price >= 0) {
        unitPrice = Number(variant.price);
      }
      if (variant.image) {
        imageUrl = variant.image;
      }
      if (!resolvedVariantOptions && variant.attributes) {
        resolvedVariantOptions = variant.attributes;
      }
    }

    if (!product.isFreeShipping) {
      allItemsFreeShipping = false;
    }

    subtotal += unitPrice * reqItem.quantity;
    priced.push({
      productId: product._id,
      variantId: reqItem.variantId,
      variantOptions: resolvedVariantOptions,
      title: product.title,
      price: unitPrice,
      quantity: reqItem.quantity,
      imageUrl,
      isFreeShipping: Boolean(product.isFreeShipping),
    });
  }

  return {
    items: priced,
    subtotal,
    allItemsFreeShipping: priced.length > 0 && allItemsFreeShipping,
  };
}

export function getCourierTrackingUrl(
  courierName?: string,
  trackingId?: string
): string | null {
  if (!trackingId) return null;
  const courier = (courierName || '').toLowerCase();
  const id = encodeURIComponent(trackingId.trim());

  if (courier.includes('steadfast')) {
    return `https://steadfast.com.bd/t/${id}`;
  }
  if (courier.includes('pathao')) {
    return `https://merchant.pathao.com/tracking?consignment_id=${id}`;
  }
  if (courier.includes('redx')) {
    return `https://redx.com.bd/track-global-parcel/?trackingId=${id}`;
  }
  if (courier.includes('paperfly')) {
    return `https://paperfly.com.bd/tracking/?id=${id}`;
  }
  if (courier.includes('ecourier')) {
    return `https://ecourier.com.bd/tracking/?tracking_no=${id}`;
  }
  if (courier.includes('dhl')) {
    return `https://www.dhl.com/en/express/tracking.html?AWB=${id}`;
  }
  if (courier.includes('fedex')) {
    return `https://www.fedex.com/fedextrack/?trknbr=${id}`;
  }
  return null;
}

export interface TrackingStep {
  key: string;
  label: string;
  description: string;
  completed: boolean;
  current: boolean;
  timestamp: string | null;
}

const STEP_RANK: Record<string, number> = {
  unfulfilled: 0,
  pending: 0,
  processing: 1,
  shipped: 2,
  in_transit: 2,
  out_for_delivery: 3,
  delivered: 4,
};

export function getTrackingSteps(
  fulfillmentStatus: string,
  courierStatus?: string,
  createdAt?: Date,
  updatedAt?: Date
): TrackingStep[] {
  const rank = STEP_RANK[fulfillmentStatus] ?? 0;

  return [
    {
      key: 'placed',
      label: 'Order Placed',
      description: 'Your order has been received',
      completed: true,
      current: rank === 0,
      timestamp: createdAt ? createdAt.toISOString() : null,
    },
    {
      key: 'processing',
      label: 'Processing & Packed',
      description: 'Order is being prepared at warehouse',
      completed: rank >= 1,
      current: rank === 1,
      timestamp: rank >= 1 && updatedAt ? updatedAt.toISOString() : null,
    },
    {
      key: 'shipped',
      label: 'Shipped via Courier',
      description: courierStatus || 'Handed over to delivery partner',
      completed: rank >= 2,
      current: rank === 2,
      timestamp: rank >= 2 && updatedAt ? updatedAt.toISOString() : null,
    },
    {
      key: 'out_for_delivery',
      label: 'Out for Delivery',
      description: 'Courier rider is heading to your address',
      completed: rank >= 3,
      current: rank === 3,
      timestamp: null,
    },
    {
      key: 'delivered',
      label: 'Delivered',
      description: 'Package delivered successfully',
      completed: rank >= 4,
      current: rank === 4,
      timestamp: rank >= 4 && updatedAt ? updatedAt.toISOString() : null,
    },
  ];
}

export function maskEmail(email?: string): string {
  if (!email) return '';
  const parts = email.split('@');
  const user = parts[0] ?? '';
  const domain = parts[1];
  if (!domain) return '***';
  const visible = user.slice(0, 2);
  return `${visible}${'*'.repeat(Math.max(user.length - 2, 2))}@${domain}`;
}

export function maskPhone(phone?: string): string {
  if (!phone) return '';
  if (phone.length <= 4) return '****';
  return `${phone.slice(0, 3)}${'*'.repeat(Math.max(phone.length - 6, 3))}${phone.slice(-3)}`;
}

export function maskAddress(line?: string): string {
  if (!line) return '';
  if (line.length <= 8) return `${line.slice(0, 2)}***`;
  return `${line.slice(0, 6)}***`;
}
