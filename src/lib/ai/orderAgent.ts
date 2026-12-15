import crypto from 'crypto';
import mongoose from 'mongoose';
import connectToDatabase from '@/lib/db';
import Product from '@/models/Product';
import Coupon from '@/models/Coupon';
import Settings from '@/models/Settings';
import AiSettings, { IAiSettings } from '@/models/AiSettings';
import AiOrderSession, { IAiOrderSession, IAiCollectedFields } from '@/models/AiOrderSession';
import {
  buildSystemPrompt,
  normalizeBangladeshiPhone,
  normalizeBanglaDigits,
  detectShippingZone,
  ProductContextInfo,
} from '@/lib/ai/prompts';
import { runLangChainOrderTurn } from '@/lib/ai/langchainOrderPipeline';
import {
  GenerativeUiBlock,
  OrderAgentAction,
  OrderAgentCollectedSnapshot,
  OrderAgentResponse,
  OrderAgentStep,
  OrderSummaryData,
} from '@/lib/ai/orderAgentTypes';
import { calculateOrderPricing } from '@/lib/pricing';
import { createStoreOrder } from '@/lib/orderService';
import { getProductSuggestions, SuggestedProduct } from '@/lib/ai/suggestions';

export type {
  GenerativeUiBlock,
  OrderAgentAction,
  OrderAgentCollectedSnapshot,
  OrderAgentResponse,
  OrderAgentStep,
  OrderSummaryData,
} from '@/lib/ai/orderAgentTypes';

interface ProductVariantLean {
  _id?: { toString(): string };
  combinationLabel?: string;
  price: number;
  stock: number;
  isActive?: boolean;
  images?: string[];
}

interface ProductDocLean {
  _id: { toString(): string };
  title: string;
  price: number;
  inventory?: number;
  hasVariations?: boolean;
  variants?: ProductVariantLean[];
  description?: string;
  ageRange?: string;
  images?: Array<{ url?: string }>;
}

interface ShippingRatePair {
  insideDhakaFee: number;
  outsideDhakaFee: number;
}

function isGreetingMessage(text: string): boolean {
  if (!text) return false;
  const t = text.toLowerCase().trim();
  return /^(hello|hi|hey|hy|hola|salam|assalam|slm|halo|হ্যালো|হাই|হে|সালাম|আসসালামু|কেমন আছেন|কেমন আছো|kemon acho|kemon achen)/i.test(
    t
  );
}

async function getShippingRatePair(): Promise<ShippingRatePair> {
  const settings = (await Settings.findOne({ key: 'global' })
    .select('shipping')
    .lean()) as { shipping?: { insideDhakaRate?: number; outsideDhakaRate?: number } } | null;

  return {
    insideDhakaFee: Number(settings?.shipping?.insideDhakaRate ?? 120),
    outsideDhakaFee: Number(settings?.shipping?.outsideDhakaRate ?? 150),
  };
}

function createEmptyCollectedFields(): IAiCollectedFields {
  return {
    phone: undefined,
    name: undefined,
    variationId: undefined,
    variationLabel: undefined,
    quantity: 1,
    address: undefined,
    city: undefined,
    shippingZone: 'inside_dhaka',
    couponCode: undefined,
  };
}

function buildCollectedSnapshot(collected: IAiCollectedFields): OrderAgentCollectedSnapshot {
  return {
    phone: collected.phone || null,
    name: collected.name || null,
    variationId: collected.variationId || null,
    variationLabel: collected.variationLabel || null,
    quantity: collected.quantity && collected.quantity > 0 ? collected.quantity : 1,
    address: collected.address || null,
    shippingZone: collected.shippingZone || 'inside_dhaka',
    couponCode: collected.couponCode || null,
  };
}

/**
 * Computes authoritative server pricing & customer summary card data.
 */
async function computeServerSummary(
  product: ProductDocLean,
  collected: IAiCollectedFields
): Promise<OrderSummaryData | null> {
  try {
    const qty = collected.quantity && collected.quantity > 0 ? collected.quantity : 1;
    const pricing = await calculateOrderPricing({
      items: [
        {
          productId: product._id.toString(),
          variantId: collected.variationId || undefined,
          quantity: qty,
        },
      ],
      shippingZone: collected.shippingZone || 'inside_dhaka',
      couponCode: collected.couponCode || undefined,
    });

    const item = pricing.items[0];
    const image = item?.image || product.images?.[0]?.url || '';

    return {
      title: product.title,
      image,
      variationLabel: collected.variationLabel || undefined,
      quantity: qty,
      unitPrice: item?.price || product.price,
      subtotal: pricing.subtotal,
      shippingCost: pricing.shippingCost,
      discountAmount: pricing.discountAmount,
      couponCode: pricing.couponCode,
      totalAmount: pricing.totalAmount,
      shippingZone: pricing.shippingZone,
      shippingAddress: collected.address || '',
      customerName: collected.name || '',
      customerPhone: collected.phone || '',
      paymentMethod: 'ক্যাশ অন ডেলিভারি (COD)',
    };
  } catch (err) {
    console.error('[orderAgent] computeServerSummary error:', err);
    return null;
  }
}

/**
 * Generates typed Generative UI component payloads driven by the current conversational state.
 */
export function buildStepGenerativeUiBlocks(params: {
  step: OrderAgentStep;
  product: ProductDocLean;
  hasActiveVariations: boolean;
  collected: IAiCollectedFields;
  shippingRates: ShippingRatePair;
  summary?: OrderSummaryData | null;
  couponFeedback?: { status: 'valid' | 'invalid'; message: string } | null;
  orderId?: string | null;
  suggestions?: SuggestedProduct[];
}): GenerativeUiBlock[] {
  const {
    step,
    product,
    hasActiveVariations,
    collected,
    shippingRates,
    summary,
    couponFeedback,
    orderId,
    suggestions,
  } = params;

  const blocks: GenerativeUiBlock[] = [];

  if (step === 'done' && orderId && summary) {
    blocks.push({
      type: 'order_confirmed_receipt',
      orderId,
      shortOrderId: `#${orderId.slice(-8).toUpperCase()}`,
      summary,
      estimatedDelivery: '২–৪ কার্যদিবস',
      invoiceUrl: `/invoice/${orderId}`,
      trackUrl: '/track-order',
    });
    if (suggestions && suggestions.length > 0) {
      blocks.push({
        type: 'product_suggestions',
        suggestions,
      });
    }
    return blocks;
  }

  if (step === 'variation' && hasActiveVariations) {
    blocks.push({
      type: 'variant_selector',
      productTitle: product.title,
      selectedVariationId: collected.variationId || null,
      variants: (product.variants || []).map((v) => ({
        id: v._id ? v._id.toString() : '',
        label: v.combinationLabel || 'ডিফল্ট ভ্যারিয়েশন',
        price: Number(v.price || product.price),
        stock: Number(v.stock || 0),
        image: v.images?.[0] || product.images?.[0]?.url || undefined,
        isAvailable: v.isActive !== false && Number(v.stock || 0) > 0,
      })),
    });
    return blocks;
  }

  if (step === 'quantity') {
    const chosenVariant = (product.variants || []).find(
      (v) => v._id && v._id.toString() === collected.variationId
    );
    const availableStock = chosenVariant
      ? Number(chosenVariant.stock || 0)
      : Number(product.inventory ?? 10);
    const unitPrice = chosenVariant ? Number(chosenVariant.price || product.price) : product.price;
    blocks.push({
      type: 'quantity_picker',
      currentQuantity: collected.quantity && collected.quantity > 0 ? collected.quantity : 1,
      maxQuantity: Math.max(1, Math.min(10, availableStock || 10)),
      unitPrice,
      variationLabel: collected.variationLabel || null,
    });
    return blocks;
  }

  if (step === 'address') {
    blocks.push({
      type: 'address_quick_form',
      currentAddress: collected.address || null,
      selectedZone: collected.shippingZone || 'inside_dhaka',
    });
    blocks.push({
      type: 'delivery_zone_coupon',
      selectedZone: collected.shippingZone || 'inside_dhaka',
      insideDhakaFee: shippingRates.insideDhakaFee,
      outsideDhakaFee: shippingRates.outsideDhakaFee,
      appliedCoupon: collected.couponCode || null,
      discountAmount: summary?.discountAmount || 0,
      couponFeedback: couponFeedback || null,
    });
    return blocks;
  }

  if (step === 'review' && summary) {
    blocks.push({
      type: 'delivery_zone_coupon',
      selectedZone: collected.shippingZone || 'inside_dhaka',
      insideDhakaFee: shippingRates.insideDhakaFee,
      outsideDhakaFee: shippingRates.outsideDhakaFee,
      appliedCoupon: summary.couponCode || collected.couponCode || null,
      discountAmount: summary.discountAmount || 0,
      couponFeedback: couponFeedback || null,
    });
    blocks.push({
      type: 'order_review_card',
      summary,
      canEditVariants: hasActiveVariations,
    });
  }

  return blocks;
}

function resolveNextStep(
  collected: IAiCollectedFields,
  hasActiveVariations: boolean,
  activeVariants: ProductVariantLean[]
): { nextStep: OrderAgentStep; quickReplies: string[] } {
  if (!collected.phone) {
    return { nextStep: 'phone', quickReplies: [] };
  }
  if (!collected.name) {
    return { nextStep: 'name', quickReplies: [] };
  }
  if (hasActiveVariations && !collected.variationId) {
    return {
      nextStep: 'variation',
      quickReplies: activeVariants.map((v) => v.combinationLabel || 'ডিফল্ট'),
    };
  }
  if (!collected.quantity || collected.quantity < 1) {
    return { nextStep: 'quantity', quickReplies: ['১ টি', '২ টি', '৩ টি', '৫ টি'] };
  }
  if (!collected.address || collected.address.length < 5) {
    return { nextStep: 'address', quickReplies: ['ঢাকা সিটি', 'ঢাকার বাইরে'] };
  }
  return {
    nextStep: 'review',
    quickReplies: ['হ্যাঁ, কনফার্ম করুন', 'পরিবর্তন করুন', 'বাতিল'],
  };
}

function buildDefaultStepReply(
  step: OrderAgentStep,
  activeVariants: ProductVariantLean[]
): string {
  if (step === 'phone') {
    return 'আপনার ১১ ডিজিটের মোবাইল নম্বরটি দিন (যেমন: 017XXXXXXXX)।';
  }
  if (step === 'name') {
    return 'ধন্যবাদ! অনুগ্রহ করে আপনার পুরো নামটি লিখুন (অর্ডার ইনভয়েসে ব্যবহার হবে)।';
  }
  if (step === 'variation') {
    return `পছন্দের ভ্যারিয়েশনটি নিচের কার্ড থেকে নির্বাচন করুন অথবা নাম লিখুন:\n${activeVariants
      .map((v) => `• ${v.combinationLabel} — ৳${v.price}`)
      .join('\n')}`;
  }
  if (step === 'quantity') {
    return 'কত পিস অর্ডার করতে চান? নিচের কাউন্টার থেকে বেছে নিন অথবা সংখ্যা লিখুন।';
  }
  if (step === 'address') {
    return 'আপনার সম্পূর্ণ ডেলিভারি ঠিকানা লিখুন (বাসা/রোড নম্বর, এলাকা এবং জেলা) এবং ডেলিভারি জোন নির্বাচন করুন।';
  }
  return 'আপনার অর্ডার সামারি প্রস্তুত! নিচে সব তথ্য দেখে নিশ্চিত করুন বা প্রয়োজনে পরিবর্তন করুন।';
}

async function executeAuthoritativeOrderConfirmation(params: {
  session: mongoose.Document & IAiOrderSession;
  sessionId: string;
  product: ProductDocLean;
  hasActiveVariations: boolean;
  shippingRates: ShippingRatePair;
  engineMeta: { framework: 'langchain'; provider: string; fallbackUsed: boolean };
}): Promise<OrderAgentResponse> {
  const { session, sessionId, product, hasActiveVariations, shippingRates, engineMeta } = params;

  try {
    const orderResult = await createStoreOrder({
      customerName: session.collected.name || 'সম্মানিত গ্রাহক',
      items: [
        {
          productId: product._id.toString(),
          variantId: session.collected.variationId || undefined,
          quantity: session.collected.quantity || 1,
        },
      ],
      shippingAddress: {
        name: session.collected.name || undefined,
        phone: session.collected.phone || '',
        addressLine1: session.collected.address || 'ঠিকানা প্রদান করা হয়েছে',
        city: session.collected.shippingZone === 'inside_dhaka' ? 'Dhaka' : 'Outside Dhaka',
        country: 'Bangladesh',
      },
      paymentMethod: 'cod',
      shippingZone: session.collected.shippingZone || 'inside_dhaka',
      couponCode: session.collected.couponCode || undefined,
      source: 'ai_agent',
    });

    session.orderId = new mongoose.Types.ObjectId(orderResult.orderId);
    session.status = 'completed';
    session.step = 'done';

    const finalSuccessText = `ধন্যবাদ${session.collected.name ? `, ${session.collected.name}` : ''}! আপনার অর্ডারটি সফলভাবে নিশ্চিত করা হয়েছে।\n\nঅর্ডার নম্বর: #${orderResult.orderId.slice(-8).toUpperCase()}\nমোট পরিশোধ: ৳${orderResult.totalAmount.toLocaleString()} (Cash on Delivery)\nডেলিভারি সময়: ২–৪ কার্যদিবস\n\nশীঘ্রই আমাদের টিম আপনার নম্বরে যোগাযোগ করবে।`;

    session.messages.push({
      role: 'assistant',
      content: finalSuccessText,
      timestamp: new Date(),
    });
    await session.save();

    const summary = await computeServerSummary(product, session.collected);
    const suggestions = await getProductSuggestions(product._id.toString());

    return {
      sessionId,
      reply: finalSuccessText,
      step: 'done',
      quickReplies: ['নতুন অর্ডার করুন'],
      summary,
      orderId: orderResult.orderId,
      suggestions,
      isCompleted: true,
      collectedState: buildCollectedSnapshot(session.collected),
      engine: engineMeta,
      uiBlocks: buildStepGenerativeUiBlocks({
        step: 'done',
        product,
        hasActiveVariations,
        collected: session.collected,
        shippingRates,
        summary,
        orderId: orderResult.orderId,
        suggestions,
      }),
    };
  } catch (orderErr: unknown) {
    console.error('[orderAgent] Order placement error:', orderErr);
    const errorMsg =
      orderErr instanceof Error ? orderErr.message : 'অর্ডার সম্পন্ন করতে সমস্যা হয়েছে।';
    const failText = `দুঃখিত, ${errorMsg} অনুগ্রহ করে তথ্যগুলো আবার যাচাই করুন।`;
    session.messages.push({ role: 'assistant', content: failText, timestamp: new Date() });
    await session.save();
    const summary = await computeServerSummary(product, session.collected);

    return {
      sessionId,
      reply: failText,
      step: 'review',
      quickReplies: ['হ্যাঁ, কনফার্ম করুন', 'পরিবর্তন করুন', 'বাতিল'],
      summary,
      collectedState: buildCollectedSnapshot(session.collected),
      engine: engineMeta,
      uiBlocks: buildStepGenerativeUiBlocks({
        step: 'review',
        product,
        hasActiveVariations,
        collected: session.collected,
        shippingRates,
        summary,
      }),
    };
  }
}

/**
 * Processes an order agent turn (conversational text via LangChain or structured Generative UI action).
 */
export async function processOrderAgentTurn(params: {
  sessionId?: string;
  productId: string;
  userMessage?: string;
  action?: OrderAgentAction;
}): Promise<OrderAgentResponse> {
  const { sessionId: rawSessionId, productId, userMessage = '', action } = params;

  await connectToDatabase();

  if (!productId || !mongoose.Types.ObjectId.isValid(productId)) {
    throw new Error('সঠিক পণ্য নির্বাচন করা হয়নি।');
  }

  const [product, aiSettings, shippingRates] = await Promise.all([
    Product.findById(productId).lean() as Promise<ProductDocLean | null>,
    AiSettings.findOne({ key: 'global' }).lean() as Promise<IAiSettings | null>,
    getShippingRatePair(),
  ]);

  if (!product) {
    throw new Error('পণ্যটি খুঁজে পাওয়া যায়নি বা বর্তমানে উপলব্ধ নেই।');
  }

  const storeName = aiSettings?.storeName || 'Toy Hourse';
  const extraInstructions = aiSettings?.systemPromptExtra || '';

  const activeVariants = (product.variants || []).filter(
    (v) => v.isActive !== false && v.stock > 0
  );
  const hasActiveVariations = Boolean(product.hasVariations && activeVariants.length > 0);

  const productContext: ProductContextInfo = {
    title: product.title,
    price: product.price,
    inventory: product.inventory ?? 0,
    hasVariations: hasActiveVariations,
    variants: (product.variants || []).map((v) => ({
      id: v._id ? v._id.toString() : '',
      label: v.combinationLabel || 'ডিফল্ট ভ্যারিয়েশন',
      price: v.price || product.price,
      stock: v.stock || 0,
    })),
    description: product.description,
    ageRange: product.ageRange,
  };

  let session: (mongoose.Document & IAiOrderSession) | null = null;
  let sessionId = (rawSessionId || '').trim();
  if (sessionId) {
    const found = await AiOrderSession.findOne({ sessionId });
    if (found && found.productId?.toString() === productId) {
      session = found;
    } else if (found) {
      sessionId = crypto.randomUUID();
    }
  }

  const isInitialGreeting = !action && (!session || !userMessage.trim());

  if (!session) {
    sessionId = sessionId || crypto.randomUUID();
    session = new AiOrderSession({
      sessionId,
      productId: new mongoose.Types.ObjectId(productId),
      step: 'phone',
      collected: createEmptyCollectedFields(),
      messages: [],
      status: 'active',
    }) as mongoose.Document & IAiOrderSession;
  } else {
    sessionId = session.sessionId || sessionId;
  }

  const defaultEngine = {
    framework: 'langchain' as const,
    provider: aiSettings?.activeProvider || 'gemini',
    fallbackUsed: false,
  };

  if (
    session.status === 'completed' &&
    session.orderId &&
    action?.type !== 'restart_order'
  ) {
    const summary = await computeServerSummary(product, session.collected);
    const completedOrderId = session.orderId.toString();
    return {
      sessionId,
      reply: `আপনার অর্ডারটি আগেই গ্রহণ করা হয়েছে (অর্ডার নং: #${completedOrderId.slice(-8).toUpperCase()})। নতুন অর্ডার করতে চাইলে "নতুন অর্ডার করুন" চাপুন।`,
      step: 'done',
      quickReplies: ['নতুন অর্ডার করুন'],
      summary,
      orderId: completedOrderId,
      isCompleted: true,
      collectedState: buildCollectedSnapshot(session.collected),
      engine: defaultEngine,
      uiBlocks: buildStepGenerativeUiBlocks({
        step: 'done',
        product,
        hasActiveVariations,
        collected: session.collected,
        shippingRates,
        summary,
        orderId: completedOrderId,
      }),
    };
  }

  if (isInitialGreeting) {
    const greetingText = `আসসালামু আলাইকুম! "${storeName}"-এ আপনাকে স্বাগতম।\n\n"${product.title}" অর্ডার করতে নিচে আপনার ১১ ডিজিটের মোবাইল নম্বরটি দিন (যেমন: 017XXXXXXXX)।`;
    session.messages.push({ role: 'assistant', content: greetingText, timestamp: new Date() });
    session.step = 'phone';
    await session.save();

    return {
      sessionId,
      reply: greetingText,
      step: 'phone',
      quickReplies: [],
      collectedState: buildCollectedSnapshot(session.collected),
      engine: defaultEngine,
      uiBlocks: [],
    };
  }

  // ── Handle Structured Generative UI Actions Directly (Fast Deterministic Execution) ──
  if (action) {
    let reply = '';
    let couponFeedback: { status: 'valid' | 'invalid'; message: string } | null = null;
    let overrideStep: OrderAgentStep | null = null;

    switch (action.type) {
      case 'restart_order': {
        session.step = 'phone';
        session.status = 'active';
        session.orderId = undefined;
        session.collected = createEmptyCollectedFields();
        reply = 'ঠিক আছে, নতুন অর্ডার শুরু করছি। আপনার ১১ ডিজিটের মোবাইল নম্বরটি লিখুন (যেমন: 017XXXXXXXX)।';
        overrideStep = 'phone';
        break;
      }

      case 'cancel_order': {
        session.status = 'cancelled';
        session.step = 'cancelled';
        reply = 'ঠিক আছে, বর্তমান অর্ডার প্রক্রিয়া বাতিল করা হয়েছে। প্রয়োজনে আবার নতুন করে শুরু করতে পারেন।';
        session.messages.push({ role: 'assistant', content: reply, timestamp: new Date() });
        await session.save();
        return {
          sessionId,
          reply,
          step: 'cancelled',
          quickReplies: ['নতুন অর্ডার করুন'],
          collectedState: buildCollectedSnapshot(session.collected),
          engine: defaultEngine,
          uiBlocks: [],
        };
      }

      case 'select_variant': {
        const matched = productContext.variants.find((v) => v.id === action.variationId);
        if (!matched || matched.stock <= 0) {
          reply = 'দুঃখিত, নির্বাচিত ভ্যারিয়েশনটি স্টকে নেই। অনুগ্রহ করে অন্য একটি ভ্যারিয়েশন বেছে নিন।';
          overrideStep = 'variation';
        } else {
          session.collected.variationId = matched.id;
          session.collected.variationLabel = matched.label;
          const next = resolveNextStep(session.collected, hasActiveVariations, activeVariants);
          reply = `"${matched.label}" (৳${matched.price.toLocaleString()}) নির্বাচিত হয়েছে। ${buildDefaultStepReply(next.nextStep, activeVariants)}`;
        }
        break;
      }

      case 'set_quantity': {
        session.collected.quantity = Math.max(1, Math.min(10, action.quantity));
        const next = resolveNextStep(session.collected, hasActiveVariations, activeVariants);
        reply = `পরিমাণ ${session.collected.quantity} পিস নির্ধারণ করা হয়েছে। ${buildDefaultStepReply(next.nextStep, activeVariants)}`;
        break;
      }

      case 'set_shipping_zone': {
        session.collected.shippingZone = action.shippingZone;
        const zoneLabel = action.shippingZone === 'inside_dhaka' ? 'ঢাকা সিটি' : 'ঢাকার বাইরে';
        reply = `ডেলিভারি জোন "${zoneLabel}" অনুযায়ী ডেলিভারি চার্জ আপডেট করা হয়েছে।`;
        break;
      }

      case 'submit_address': {
        session.collected.address = action.address.trim();
        session.collected.shippingZone =
          action.shippingZone || detectShippingZone(action.address);
        const next = resolveNextStep(session.collected, hasActiveVariations, activeVariants);
        reply = `ঠিকানা সংরক্ষিত হয়েছে। ${buildDefaultStepReply(next.nextStep, activeVariants)}`;
        break;
      }

      case 'apply_coupon': {
        const normalizedCode = action.couponCode.trim().toUpperCase();
        const couponDoc = await Coupon.findOne({ code: normalizedCode, isActive: true }).lean();
        if (!couponDoc) {
          couponFeedback = { status: 'invalid', message: 'দুঃখিত, কুপন কোডটি সঠিক নয় বা সক্রিয় নয়।' };
          reply = couponFeedback.message;
        } else {
          const checkPricing = await calculateOrderPricing({
            items: [
              {
                productId: product._id.toString(),
                variantId: session.collected.variationId || undefined,
                quantity: session.collected.quantity || 1,
              },
            ],
            shippingZone: session.collected.shippingZone || 'inside_dhaka',
            couponCode: normalizedCode,
            skipInventoryCheck: true,
          });
          if (checkPricing.couponCode && checkPricing.discountAmount > 0) {
            session.collected.couponCode = checkPricing.couponCode;
            couponFeedback = {
              status: 'valid',
              message: `অভিনন্দন! "${checkPricing.couponCode}" কুপনে ৳${checkPricing.discountAmount.toLocaleString()} ছাড় প্রয়োগ হয়েছে।`,
            };
            reply = couponFeedback.message;
          } else {
            couponFeedback = {
              status: 'invalid',
              message: couponDoc.minOrderAmount
                ? `এই কুপনটির জন্য ন্যূনতম ৳${couponDoc.minOrderAmount} টাকার অর্ডার প্রয়োজন।`
                : 'কুপনটির মেয়াদ শেষ হয়েছে বা ব্যবহারের সীমা পূর্ণ হয়েছে।',
            };
            reply = couponFeedback.message;
          }
        }
        break;
      }

      case 'remove_coupon': {
        session.collected.couponCode = undefined;
        couponFeedback = { status: 'valid', message: 'কুপন সরানো হয়েছে।' };
        reply = 'কুপন সরিয়ে আপডেটেড মূল্য হিসাব করা হয়েছে।';
        break;
      }

      case 'edit_field': {
        overrideStep = action.field;
        if (action.field === 'variation') {
          session.collected.variationId = undefined;
          session.collected.variationLabel = undefined;
        } else if (action.field === 'phone') {
          session.collected.phone = undefined;
        } else if (action.field === 'name') {
          session.collected.name = undefined;
        } else if (action.field === 'address') {
          session.collected.address = undefined;
        }
        reply = buildDefaultStepReply(action.field, activeVariants);
        break;
      }

      case 'confirm_order': {
        const missingCheck = resolveNextStep(session.collected, hasActiveVariations, activeVariants);
        if (missingCheck.nextStep !== 'review') {
          overrideStep = missingCheck.nextStep;
          reply = `অর্ডার নিশ্চিত করার আগে অনুগ্রহ করে এই তথ্যটি দিন: ${buildDefaultStepReply(missingCheck.nextStep, activeVariants)}`;
        } else {
          return executeAuthoritativeOrderConfirmation({
            session,
            sessionId,
            product,
            hasActiveVariations,
            shippingRates,
            engineMeta: defaultEngine,
          });
        }
        break;
      }
    }

    const { nextStep, quickReplies } = overrideStep
      ? { nextStep: overrideStep, quickReplies: [] }
      : resolveNextStep(session.collected, hasActiveVariations, activeVariants);

    session.step = nextStep;
    session.messages.push({ role: 'assistant', content: reply, timestamp: new Date() });
    if (session.messages.length > 15) {
      session.messages = session.messages.slice(-15);
    }
    await session.save();

    const summary = await computeServerSummary(product, session.collected);

    return {
      sessionId,
      reply,
      step: nextStep,
      quickReplies,
      summary: nextStep === 'review' ? summary : null,
      collectedState: buildCollectedSnapshot(session.collected),
      engine: defaultEngine,
      uiBlocks: buildStepGenerativeUiBlocks({
        step: nextStep,
        product,
        hasActiveVariations,
        collected: session.collected,
        shippingRates,
        summary,
        couponFeedback,
      }),
    };
  }

  // ── Handle Conversational User Message via LangChain Pipeline ──
  const cleanUserMessage = userMessage.trim().slice(0, 500);
  session.messages.push({
    role: 'user',
    content: cleanUserMessage,
    timestamp: new Date(),
  });

  const lowerMsg = cleanUserMessage.toLowerCase();
  if (lowerMsg === 'বাতিল' || lowerMsg === 'cancel' || lowerMsg.includes('বাতিল করুন')) {
    session.status = 'cancelled';
    session.step = 'cancelled';
    const cancelReply =
      'ঠিক আছে, অর্ডারটি বাতিল করা হয়েছে। পরে অর্ডার করতে চাইলে যেকোনো সময় আসতে পারেন।';
    session.messages.push({ role: 'assistant', content: cancelReply, timestamp: new Date() });
    await session.save();
    return {
      sessionId,
      reply: cancelReply,
      step: 'cancelled',
      quickReplies: ['নতুন অর্ডার করুন'],
      collectedState: buildCollectedSnapshot(session.collected),
      engine: defaultEngine,
      uiBlocks: [],
    };
  }

  if (lowerMsg === 'নতুন অর্ডার করুন' || lowerMsg === 'restart') {
    session.step = 'phone';
    session.status = 'active';
    session.orderId = undefined;
    session.collected = createEmptyCollectedFields();
    const restartReply = 'ঠিক আছে, নতুন অর্ডার শুরু করছি! আপনার মোবাইল নম্বরটি দিন (যেমন: 017XXXXXXXX)।';
    session.messages.push({ role: 'assistant', content: restartReply, timestamp: new Date() });
    await session.save();
    return {
      sessionId,
      reply: restartReply,
      step: 'phone',
      quickReplies: [],
      collectedState: buildCollectedSnapshot(session.collected),
      engine: defaultEngine,
      uiBlocks: [],
    };
  }

  const preTurnMissing = resolveNextStep(session.collected, hasActiveVariations, activeVariants).nextStep;
  const currentMissingField =
    preTurnMissing === 'done' || preTurnMissing === 'cancelled' ? 'review' : preTurnMissing;

  const agentOptions = {
    agentName: aiSettings?.orderAgent?.agentName || `${storeName} AI Assistant`,
    agentTone: aiSettings?.orderAgent?.agentTone || 'professional',
    promptExtra: aiSettings?.orderAgent?.promptExtra || '',
    deliveryNote: aiSettings?.orderAgent?.deliveryNote || '',
    strictLanguage: aiSettings?.strictLanguage !== false,
  };

  const systemPrompt = buildSystemPrompt(
    storeName,
    productContext,
    extraInstructions,
    {
      phone: session.collected.phone,
      name: session.collected.name,
      variationLabel: session.collected.variationLabel,
      quantity: session.collected.quantity,
      address: session.collected.address,
      shippingZone: session.collected.shippingZone,
      nextMissingField: currentMissingField,
    },
    agentOptions
  );

  const effectiveTemperature = aiSettings?.globalTemperature ?? 0.15;
  const lcTurn = await runLangChainOrderTurn({
    settings: aiSettings,
    systemPrompt,
    history: session.messages
      .slice(0, -1)
      .map((m) => ({ role: m.role as 'user' | 'assistant' | 'system', content: m.content })),
    userMessage: cleanUserMessage,
    temperature: effectiveTemperature,
  });

  const llmResult = lcTurn.parsed;
  const engineMeta = {
    framework: 'langchain' as const,
    provider: lcTurn.provider,
    fallbackUsed: lcTurn.fallbackUsed,
  };

  // Validate & apply extracted entities server-side
  if (!session.collected.phone) {
    const extractedPhone = llmResult?.extracted?.phone || cleanUserMessage;
    const normalizedPhone = normalizeBangladeshiPhone(extractedPhone);
    if (normalizedPhone) {
      session.collected.phone = normalizedPhone;
    } else if (session.step === 'phone') {
      const directMatch = cleanUserMessage.match(/(?:(?:\+?880)|0)?1[3-9]\d{8}/);
      if (directMatch) {
        const val = normalizeBangladeshiPhone(directMatch[0]);
        if (val) session.collected.phone = val;
      }
    }
  }

  if (!session.collected.name && llmResult?.extracted?.name) {
    const n = llmResult.extracted.name.trim();
    if (n.length >= 2 && !/^\d+$/.test(n) && !isGreetingMessage(n)) {
      session.collected.name = n;
    }
  } else if (!session.collected.name && session.step === 'name' && cleanUserMessage.length >= 2) {
    if (
      !/^\d+$/.test(cleanUserMessage) &&
      !isGreetingMessage(cleanUserMessage) &&
      cleanUserMessage.length <= 40 &&
      !cleanUserMessage.includes('?') &&
      !cleanUserMessage.includes('কি')
    ) {
      session.collected.name = cleanUserMessage;
    }
  }

  if (hasActiveVariations) {
    const rawVariation =
      llmResult?.extracted?.variation || (session.step === 'variation' ? cleanUserMessage : null);
    if (rawVariation && !isGreetingMessage(rawVariation)) {
      const normalizedVar = rawVariation.toLowerCase().trim();
      const matchedVariant = productContext.variants.find((v) => {
        const lbl = v.label.toLowerCase();
        return lbl.includes(normalizedVar) || normalizedVar.includes(lbl);
      });

      if (matchedVariant) {
        if (matchedVariant.stock <= 0) {
          const outOfStockMsg = `দুঃখিত, "${matchedVariant.label}" ভ্যারিয়েশনটির স্টক বর্তমানে শেষ। নিচের উপলব্ধ অপশন থেকে বেছে নিন:`;
          session.messages.push({ role: 'assistant', content: outOfStockMsg, timestamp: new Date() });
          await session.save();
          return {
            sessionId,
            reply: outOfStockMsg,
            step: 'variation',
            quickReplies: activeVariants.map((v) => v.combinationLabel || 'ডিফল্ট'),
            collectedState: buildCollectedSnapshot(session.collected),
            engine: engineMeta,
            uiBlocks: buildStepGenerativeUiBlocks({
              step: 'variation',
              product,
              hasActiveVariations,
              collected: session.collected,
              shippingRates,
            }),
          };
        }
        session.collected.variationId = matchedVariant.id;
        session.collected.variationLabel = matchedVariant.label;
      }
    }
  }

  if (llmResult?.extracted?.quantity) {
    const qStr = normalizeBanglaDigits(String(llmResult.extracted.quantity)).replace(/[^0-9]/g, '');
    const q = parseInt(qStr, 10);
    if (!isNaN(q) && q > 0) {
      session.collected.quantity = Math.min(q, 10);
    }
  } else if (session.step === 'quantity') {
    const qDigits = normalizeBanglaDigits(cleanUserMessage).replace(/[^0-9]/g, '');
    const q = parseInt(qDigits, 10);
    if (!isNaN(q) && q > 0) {
      session.collected.quantity = Math.min(q, 10);
    }
  }

  const isQuestionOrGreeting =
    llmResult?.intent === 'ask_question' ||
    cleanUserMessage.includes('?') ||
    cleanUserMessage.includes('কি') ||
    isGreetingMessage(cleanUserMessage);

  const rawAddress =
    llmResult?.extracted?.address ||
    (session.step === 'address' && !isQuestionOrGreeting ? cleanUserMessage : null);

  if (rawAddress && rawAddress.length >= 5 && !isQuestionOrGreeting) {
    session.collected.address = rawAddress;
    session.collected.shippingZone = detectShippingZone(rawAddress, llmResult?.extracted?.area);
  }

  const extractedCoupon = llmResult?.extracted?.coupon?.trim().toUpperCase();
  if (extractedCoupon && extractedCoupon.length >= 3 && !session.collected.couponCode) {
    try {
      const couponDoc = await Coupon.findOne({ code: extractedCoupon, isActive: true });
      if (couponDoc) {
        const now = new Date();
        const isExpired = couponDoc.expiresAt && new Date(couponDoc.expiresAt) < now;
        const isLimitReached = couponDoc.maxUses > 0 && couponDoc.usedCount >= couponDoc.maxUses;
        if (!isExpired && !isLimitReached) {
          session.collected.couponCode = extractedCoupon;
        }
      }
    } catch {
      // ignore invalid coupon lookup
    }
  }

  if (
    session.step === 'review' &&
    (llmResult?.intent === 'edit' || lowerMsg.includes('পরিবর্তন') || lowerMsg === 'না' || lowerMsg === 'no')
  ) {
    const editReply = 'অবশ্যই! নিচে ঠিকানা, ডেলিভারি জোন বা কুপন পরিবর্তন করতে পারেন।';
    session.step = 'address';
    session.messages.push({ role: 'assistant', content: editReply, timestamp: new Date() });
    await session.save();
    const summary = await computeServerSummary(product, session.collected);
    return {
      sessionId,
      reply: editReply,
      step: 'address',
      quickReplies: ['ঢাকা সিটি', 'ঢাকার বাইরে'],
      summary,
      collectedState: buildCollectedSnapshot(session.collected),
      engine: engineMeta,
      uiBlocks: buildStepGenerativeUiBlocks({
        step: 'address',
        product,
        hasActiveVariations,
        collected: session.collected,
        shippingRates,
        summary,
      }),
    };
  }

  if (session.step === 'review') {
    const isConfirmIntent =
      llmResult?.intent === 'confirm' ||
      lowerMsg === 'হ্যাঁ' ||
      lowerMsg === 'হ্যাঁ, কনফার্ম করুন' ||
      lowerMsg === 'confirm' ||
      lowerMsg === 'yes' ||
      lowerMsg === 'জি' ||
      lowerMsg === 'ji' ||
      lowerMsg === 'ha' ||
      lowerMsg.includes('কনফার্ম') ||
      lowerMsg.includes('অর্ডার করুন') ||
      lowerMsg.includes('অর্ডার দিন');

    if (isConfirmIntent) {
      return executeAuthoritativeOrderConfirmation({
        session,
        sessionId,
        product,
        hasActiveVariations,
        shippingRates,
        engineMeta,
      });
    }
  }

  const { nextStep, quickReplies } = resolveNextStep(
    session.collected,
    hasActiveVariations,
    activeVariants
  );

  let promptReply = '';
  if (llmResult?.reply && !llmResult.reply.includes('{') && llmResult.reply.trim().length > 0) {
    promptReply = llmResult.reply.trim();
  }
  if (!promptReply) {
    const stepPrompt = buildDefaultStepReply(nextStep, activeVariants);
    if (/(দাম|কত|price|tk|টাকা)/i.test(cleanUserMessage)) {
      promptReply = `"${product.title}"-এর মূল্য ৳${product.price.toLocaleString()}। ${stepPrompt}`;
    } else if (/(ডেলিভারি|delivery|চার্জ|charge|খরচ)/i.test(cleanUserMessage)) {
      promptReply = `ঢাকা সিটিতে ডেলিভারি চার্জ ৳${shippingRates.insideDhakaFee} এবং ঢাকার বাইরে ৳${shippingRates.outsideDhakaFee} (Cash on Delivery, ২–৪ কার্যদিবস)। ${stepPrompt}`;
    } else if (/(স্টক|stock|আছে|available)/i.test(cleanUserMessage)) {
      const availCount = hasActiveVariations
        ? activeVariants.reduce((sum, v) => sum + Number(v.stock || 0), 0)
        : Number(product.inventory ?? 0);
      promptReply =
        availCount > 0
          ? `জি, পণ্যটি স্টকে আছে। ${stepPrompt}`
          : `দুঃখিত, এই মুহূর্তে স্টক সীমিত রয়েছে। ${stepPrompt}`;
    } else {
      promptReply = stepPrompt;
    }
  }

  session.step = nextStep;
  session.messages.push({
    role: 'assistant',
    content: promptReply,
    timestamp: new Date(),
  });
  if (session.messages.length > 15) {
    session.messages = session.messages.slice(-15);
  }
  await session.save();

  const currentSummary = await computeServerSummary(product, session.collected);

  return {
    sessionId,
    reply: promptReply,
    step: nextStep,
    quickReplies,
    summary: nextStep === 'review' ? currentSummary : null,
    collectedState: buildCollectedSnapshot(session.collected),
    engine: engineMeta,
    uiBlocks: buildStepGenerativeUiBlocks({
      step: nextStep,
      product,
      hasActiveVariations,
      collected: session.collected,
      shippingRates,
      summary: currentSummary,
    }),
  };
}
