import { z } from 'zod';
import type { SuggestedProduct } from '@/lib/ai/suggestions';

export type OrderAgentStep =
  | 'phone'
  | 'name'
  | 'variation'
  | 'quantity'
  | 'address'
  | 'review'
  | 'done'
  | 'cancelled';

export interface OrderSummaryData {
  title: string;
  image?: string;
  variationLabel?: string;
  quantity: number;
  unitPrice: number;
  subtotal: number;
  shippingCost: number;
  totalAmount: number;
  discountAmount?: number;
  couponCode?: string;
  shippingZone: 'inside_dhaka' | 'outside_dhaka';
  shippingAddress: string;
  customerName: string;
  customerPhone: string;
  paymentMethod: string;
}

export const OrderAgentActionSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('select_variant'),
    variationId: z.string().min(1),
    variationLabel: z.string().optional(),
  }),
  z.object({
    type: z.literal('set_quantity'),
    quantity: z.number().int().min(1).max(10),
  }),
  z.object({
    type: z.literal('set_shipping_zone'),
    shippingZone: z.enum(['inside_dhaka', 'outside_dhaka']),
  }),
  z.object({
    type: z.literal('submit_address'),
    address: z.string().trim().min(5).max(300),
    shippingZone: z.enum(['inside_dhaka', 'outside_dhaka']).optional(),
  }),
  z.object({
    type: z.literal('apply_coupon'),
    couponCode: z.string().trim().min(2).max(40),
  }),
  z.object({
    type: z.literal('remove_coupon'),
  }),
  z.object({
    type: z.literal('edit_field'),
    field: z.enum(['phone', 'name', 'variation', 'quantity', 'address']),
  }),
  z.object({
    type: z.literal('confirm_order'),
  }),
  z.object({
    type: z.literal('cancel_order'),
  }),
  z.object({
    type: z.literal('restart_order'),
  }),
]);

export type OrderAgentAction = z.infer<typeof OrderAgentActionSchema>;

export interface VariantSelectorOption {
  id: string;
  label: string;
  price: number;
  stock: number;
  image?: string;
  isAvailable: boolean;
}

export type GenerativeUiBlock =
  | {
      type: 'variant_selector';
      productTitle: string;
      selectedVariationId?: string | null;
      variants: VariantSelectorOption[];
    }
  | {
      type: 'quantity_picker';
      currentQuantity: number;
      maxQuantity: number;
      unitPrice: number;
      variationLabel?: string | null;
    }
  | {
      type: 'delivery_zone_coupon';
      selectedZone: 'inside_dhaka' | 'outside_dhaka';
      insideDhakaFee: number;
      outsideDhakaFee: number;
      appliedCoupon?: string | null;
      discountAmount?: number;
      couponFeedback?: { status: 'valid' | 'invalid'; message: string } | null;
    }
  | {
      type: 'address_quick_form';
      currentAddress?: string | null;
      selectedZone: 'inside_dhaka' | 'outside_dhaka';
    }
  | {
      type: 'order_review_card';
      summary: OrderSummaryData;
      canEditVariants: boolean;
    }
  | {
      type: 'order_confirmed_receipt';
      orderId: string;
      shortOrderId: string;
      summary: OrderSummaryData;
      estimatedDelivery: string;
      invoiceUrl: string;
      trackUrl: string;
    }
  | {
      type: 'product_suggestions';
      suggestions: SuggestedProduct[];
    };

export interface OrderAgentCollectedSnapshot {
  phone?: string | null;
  name?: string | null;
  variationId?: string | null;
  variationLabel?: string | null;
  quantity: number;
  address?: string | null;
  shippingZone: 'inside_dhaka' | 'outside_dhaka';
  couponCode?: string | null;
}

export interface OrderAgentResponse {
  sessionId: string;
  reply: string;
  step: OrderAgentStep;
  quickReplies: string[];
  summary?: OrderSummaryData | null;
  orderId?: string | null;
  suggestions?: SuggestedProduct[];
  isCompleted?: boolean;
  uiBlocks?: GenerativeUiBlock[];
  collectedState?: OrderAgentCollectedSnapshot;
  engine?: {
    framework: 'langchain';
    provider: string;
    fallbackUsed: boolean;
  };
}
