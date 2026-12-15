import { NextResponse } from 'next/server';
import { z } from 'zod';
import { isRateLimited } from '@/lib/ratelimit';
import { createStoreOrder } from '@/lib/orderService';

const OrderItemSchema = z.object({
  productId: z.string().min(1, 'Product ID is required'),
  variantId: z.string().optional(),
  quantity: z.number().int().min(1).max(99),
  title: z.string().min(1).optional(),
  image: z.string().optional(),
  variantOptions: z.record(z.string(), z.string()).optional(),
});

const OrderSchema = z.object({
  customerName: z.string().min(1, 'Name is required'),
  customerEmail: z.string().email('Invalid email address').optional(),
  items: z.array(OrderItemSchema).min(1, 'At least one item is required'),
  shippingZone: z.string().optional(),
  couponCode: z.string().optional(),
  notes: z.string().optional(),
  paymentMethod: z.enum(['cod', 'bkash', 'card']).default('cod'),
  shippingAddress: z.object({
    addressLine1: z.string().min(1, 'Address is required'),
    city: z.string().min(1, 'City is required'),
    postcode: z.string().default(''),
    country: z.string().default('Bangladesh'),
    phone: z.string().min(1, 'Phone is required'),
  }),
});

export async function POST(req: Request) {
  try {
    const forwarded = req.headers.get('x-forwarded-for');
    const ip = forwarded?.split(',')[0]?.trim() || 'unknown';

    if (await isRateLimited(ip, 'order')) {
      return NextResponse.json(
        { data: null, error: 'Too many requests. Please try again later.' },
        { status: 429 }
      );
    }

    const body = await req.json();
    const parsed = OrderSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        { data: null, error: parsed.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    const orderData = parsed.data;

    try {
      const result = await createStoreOrder({
        customerName: orderData.customerName.trim(),
        customerEmail: orderData.customerEmail,
        items: orderData.items.map((item) => ({
          productId: item.productId,
          variantId: item.variantId,
          quantity: item.quantity,
          variantOptions: item.variantOptions,
        })),
        shippingAddress: {
          name: orderData.customerName.trim(),
          email: orderData.customerEmail,
          phone: orderData.shippingAddress.phone,
          addressLine1: orderData.shippingAddress.addressLine1,
          city: orderData.shippingAddress.city,
          postcode: orderData.shippingAddress.postcode,
          country: orderData.shippingAddress.country,
        },
        paymentMethod: orderData.paymentMethod,
        shippingZone: orderData.shippingZone,
        notes: orderData.notes,
        couponCode: orderData.couponCode,
        source: 'mobile',
      });

      return NextResponse.json({
        data: {
          orderId: result.orderId,
          guestAccessToken: result.guestAccessToken,
          totalAmount: result.totalAmount,
          message: 'Order created successfully',
        },
        error: null,
      });
    } catch (orderError: unknown) {
      const msg =
        orderError instanceof Error ? orderError.message : 'Order validation failed.';
      return NextResponse.json({ data: null, error: msg }, { status: 400 });
    }
  } catch (err: unknown) {
    console.error('Order Creation error:', err);
    return NextResponse.json(
      { data: null, error: 'Failed to create order. Please try again.' },
      { status: 500 }
    );
  }
}
