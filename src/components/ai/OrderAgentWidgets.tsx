"use client";

import React, { useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import {
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  FileText,
  MapPin,
  Minus,
  Package,
  Plus,
  Sparkles,
  Tag,
  Truck,
  XCircle,
} from 'lucide-react';
import OrderSummaryCard from './OrderSummaryCard';
import AISuggestions from './AISuggestions';
import type { GenerativeUiBlock, OrderAgentAction } from '@/lib/ai/orderAgentTypes';

interface OrderAgentWidgetsProps {
  blocks: GenerativeUiBlock[];
  isInteractive: boolean;
  loading: boolean;
  onAction: (action: OrderAgentAction, userLabel?: string) => void;
}

function VariantSelectorWidget({
  block,
  isInteractive,
  loading,
  onAction,
}: {
  block: Extract<GenerativeUiBlock, { type: 'variant_selector' }>;
  isInteractive: boolean;
  loading: boolean;
  onAction: (action: OrderAgentAction, userLabel?: string) => void;
}) {
  return (
    <div className="mt-3 p-3 bg-[#FAF8F5] rounded-2xl border border-[#EAE3D8] space-y-2.5 font-bengali">
      <div className="flex items-center justify-between">
        <span className="text-[11.5px] font-bold text-[#2C2416]">
          ভ্যারিয়েশন নির্বাচন করুন
        </span>
        <span className="text-[10.5px] text-[#7A6E62]">{block.variants.length}টি অপশন</span>
      </div>
      <div className="grid grid-cols-1 gap-2">
        {block.variants.map((variant) => {
          const isSelected = block.selectedVariationId === variant.id;
          const disabled = !isInteractive || loading || !variant.isAvailable;
          return (
            <button
              key={variant.id || variant.label}
              type="button"
              disabled={disabled}
              onClick={() =>
                onAction(
                  {
                    type: 'select_variant',
                    variationId: variant.id,
                    variationLabel: variant.label,
                  },
                  variant.label
                )
              }
              className={`flex items-center gap-2.5 p-2.5 rounded-xl border text-left transition-all ${
                isSelected
                  ? 'bg-[#F3F0FE] border-[#5428D8] ring-2 ring-[#5428D8]/15'
                  : variant.isAvailable
                    ? 'bg-white border-[#EAE3D8] hover:border-[#5428D8]/50 hover:bg-[#FAF8FF]'
                    : 'bg-gray-50 border-gray-200 opacity-55 cursor-not-allowed'
              } ${!disabled ? 'cursor-pointer active:scale-[0.99]' : ''}`}
            >
              <div className="relative w-10 h-10 rounded-lg bg-white border border-[#EAE3D8] overflow-hidden shrink-0 flex items-center justify-center">
                {variant.image ? (
                  <Image
                    src={variant.image}
                    alt={variant.label}
                    fill
                    sizes="40px"
                    className="object-cover"
                  />
                ) : (
                  <Package size={15} className="text-[#9A8F83]" />
                )}
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-xs font-bold text-[#2C2416] truncate">{variant.label}</p>
                <p className="text-[11px] text-[#7A6E62]">
                  {variant.isAvailable ? `${variant.stock}টি স্টকে আছে` : 'স্টক শেষ'}
                </p>
              </div>
              <div className="text-right shrink-0">
                <span className="text-xs font-extrabold text-[#5428D8]">
                  ৳{variant.price.toLocaleString()}
                </span>
                {isSelected && (
                  <div className="text-[10px] font-semibold text-emerald-700 flex items-center justify-end gap-0.5 mt-0.5">
                    <Check size={11} /> নির্বাচিত
                  </div>
                )}
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function QuantityPickerWidget({
  block,
  isInteractive,
  loading,
  onAction,
}: {
  block: Extract<GenerativeUiBlock, { type: 'quantity_picker' }>;
  isInteractive: boolean;
  loading: boolean;
  onAction: (action: OrderAgentAction, userLabel?: string) => void;
}) {
  const [qty, setQty] = useState<number>(block.currentQuantity || 1);
  const presets = [1, 2, 3, 5].filter((n) => n <= block.maxQuantity);
  const disabled = !isInteractive || loading;

  return (
    <div className="mt-3 p-3.5 bg-[#FAF8F5] rounded-2xl border border-[#EAE3D8] space-y-3 font-bengali">
      <div className="flex items-center justify-between text-xs">
        <span className="font-bold text-[#2C2416]">পরিমাণ নির্ধারণ করুন</span>
        {block.variationLabel && (
          <span className="text-[11px] text-[#7A6E62] truncate max-w-[140px]">
            {block.variationLabel}
          </span>
        )}
      </div>

      <div className="flex items-center justify-between gap-3 bg-white p-2.5 rounded-xl border border-[#EFEAE2]">
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={disabled || qty <= 1}
            onClick={() => setQty((prev) => Math.max(1, prev - 1))}
            className="w-8 h-8 rounded-lg bg-[#F5F2EC] hover:bg-[#EAE3D8] disabled:opacity-40 flex items-center justify-center text-[#2C2416] transition-colors cursor-pointer"
            aria-label="পরিমাণ কমান"
          >
            <Minus size={14} />
          </button>
          <span className="w-8 text-center text-sm font-extrabold text-[#2C2416]">
            {qty}
          </span>
          <button
            type="button"
            disabled={disabled || qty >= block.maxQuantity}
            onClick={() => setQty((prev) => Math.min(block.maxQuantity, prev + 1))}
            className="w-8 h-8 rounded-lg bg-[#F5F2EC] hover:bg-[#EAE3D8] disabled:opacity-40 flex items-center justify-center text-[#2C2416] transition-colors cursor-pointer"
            aria-label="পরিমাণ বাড়ান"
          >
            <Plus size={14} />
          </button>
        </div>

        <div className="text-right">
          <p className="text-[10.5px] text-[#7A6E62]">আনুমানিক মূল্য</p>
          <p className="text-sm font-extrabold text-[#5428D8]">
            ৳{(qty * block.unitPrice).toLocaleString()}
          </p>
        </div>
      </div>

      {presets.length > 0 && (
        <div className="flex items-center gap-1.5 flex-wrap">
          {presets.map((p) => (
            <button
              key={p}
              type="button"
              disabled={disabled}
              onClick={() => setQty(p)}
              className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border transition-all cursor-pointer ${
                qty === p
                  ? 'bg-[#5428D8] text-white border-[#5428D8]'
                  : 'bg-white text-[#5E5449] border-[#E4DDD2] hover:border-[#5428D8]/50'
              }`}
            >
              {p} পিস
            </button>
          ))}
        </div>
      )}

      {isInteractive && (
        <button
          type="button"
          disabled={disabled}
          onClick={() => onAction({ type: 'set_quantity', quantity: qty }, `${qty} টি`)}
          className="w-full py-2 rounded-xl bg-[#5428D8] hover:bg-[#461EC0] disabled:opacity-50 text-white text-xs font-bold transition-all cursor-pointer active:scale-[0.99]"
        >
          {qty} পিস নিশ্চিত করুন
        </button>
      )}
    </div>
  );
}

function AddressQuickFormWidget({
  block,
  isInteractive,
  loading,
  onAction,
}: {
  block: Extract<GenerativeUiBlock, { type: 'address_quick_form' }>;
  isInteractive: boolean;
  loading: boolean;
  onAction: (action: OrderAgentAction, userLabel?: string) => void;
}) {
  const [address, setAddress] = useState(block.currentAddress || '');
  const disabled = !isInteractive || loading;

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const trimmed = address.trim();
        if (trimmed.length < 5 || disabled) return;
        onAction(
          { type: 'submit_address', address: trimmed, shippingZone: block.selectedZone },
          trimmed
        );
      }}
      className="mt-3 p-3 bg-[#FAF8F5] rounded-2xl border border-[#EAE3D8] space-y-2.5 font-bengali"
    >
      <div className="flex items-center gap-1.5 text-xs font-bold text-[#2C2416]">
        <MapPin size={13} className="text-[#5428D8]" />
        <span>দ্রুত ঠিকানা ফর্ম</span>
      </div>
      <textarea
        rows={2}
        disabled={disabled}
        value={address}
        onChange={(e) => setAddress(e.target.value)}
        placeholder="বাসা/ফ্ল্যাট নং, রোড নং, এলাকা ও জেলা লিখুন..."
        className="w-full rounded-xl bg-white border border-[#E4DDD2] px-3 py-2 text-xs text-[#2C2416] placeholder:text-[#9A8F83] focus:outline-none focus:border-[#5428D8]"
      />
      {isInteractive && (
        <button
          type="submit"
          disabled={disabled || address.trim().length < 5}
          className="w-full py-2 rounded-xl bg-[#5428D8] hover:bg-[#461EC0] disabled:bg-[#E5DFD5] disabled:text-[#A3988C] text-white text-xs font-bold transition-all cursor-pointer"
        >
          ঠিকানা সংরক্ষণ করুন
        </button>
      )}
    </form>
  );
}

function DeliveryZoneCouponWidget({
  block,
  isInteractive,
  loading,
  onAction,
}: {
  block: Extract<GenerativeUiBlock, { type: 'delivery_zone_coupon' }>;
  isInteractive: boolean;
  loading: boolean;
  onAction: (action: OrderAgentAction, userLabel?: string) => void;
}) {
  const [couponInput, setCouponInput] = useState('');
  const disabled = !isInteractive || loading;

  return (
    <div className="mt-2.5 p-3 bg-[#FAF8F5] rounded-2xl border border-[#EAE3D8] space-y-2.5 font-bengali">
      <div className="flex items-center gap-1.5 text-[11.5px] font-bold text-[#2C2416]">
        <Truck size={13} className="text-[#5428D8]" />
        <span>ডেলিভারি জোন ও কুপন</span>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          disabled={disabled}
          onClick={() =>
            onAction({ type: 'set_shipping_zone', shippingZone: 'inside_dhaka' }, 'ঢাকা সিটি')
          }
          className={`p-2 rounded-xl border text-left transition-all cursor-pointer ${
            block.selectedZone === 'inside_dhaka'
              ? 'bg-[#F3F0FE] border-[#5428D8] text-[#4C23C7]'
              : 'bg-white border-[#E4DDD2] text-[#5E5449] hover:border-[#5428D8]/40'
          }`}
        >
          <p className="text-[11px] font-bold">ঢাকা সিটি</p>
          <p className="text-[10.5px] opacity-85">চার্জ ৳{block.insideDhakaFee}</p>
        </button>

        <button
          type="button"
          disabled={disabled}
          onClick={() =>
            onAction({ type: 'set_shipping_zone', shippingZone: 'outside_dhaka' }, 'ঢাকার বাইরে')
          }
          className={`p-2 rounded-xl border text-left transition-all cursor-pointer ${
            block.selectedZone === 'outside_dhaka'
              ? 'bg-[#F3F0FE] border-[#5428D8] text-[#4C23C7]'
              : 'bg-white border-[#E4DDD2] text-[#5E5449] hover:border-[#5428D8]/40'
          }`}
        >
          <p className="text-[11px] font-bold">ঢাকার বাইরে</p>
          <p className="text-[10.5px] opacity-85">চার্জ ৳{block.outsideDhakaFee}</p>
        </button>
      </div>

      {block.appliedCoupon ? (
        <div className="flex items-center justify-between px-2.5 py-1.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-[11px]">
          <span className="inline-flex items-center gap-1 font-bold">
            <Tag size={12} /> {block.appliedCoupon}
            {block.discountAmount ? ` (-৳${block.discountAmount})` : ''}
          </span>
          {isInteractive && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => onAction({ type: 'remove_coupon' })}
              className="text-[10.5px] underline hover:text-emerald-950 cursor-pointer"
            >
              সরান
            </button>
          )}
        </div>
      ) : (
        isInteractive && (
          <div className="flex items-center gap-1.5">
            <input
              type="text"
              disabled={disabled}
              value={couponInput}
              onChange={(e) => setCouponInput(e.target.value)}
              placeholder="কুপন কোড থাকলে লিখুন..."
              className="flex-1 min-w-0 rounded-xl bg-white border border-[#E4DDD2] px-2.5 py-1.5 text-[11.5px] text-[#2C2416] placeholder:text-[#9A8F83] focus:outline-none focus:border-[#5428D8]"
            />
            <button
              type="button"
              disabled={disabled || couponInput.trim().length < 2}
              onClick={() => {
                const code = couponInput.trim().toUpperCase();
                setCouponInput('');
                onAction({ type: 'apply_coupon', couponCode: code }, `কুপন: ${code}`);
              }}
              className="px-3 py-1.5 rounded-xl bg-[#2C2416] hover:bg-[#403421] disabled:opacity-40 text-white text-[11px] font-bold shrink-0 cursor-pointer"
            >
              প্রয়োগ
            </button>
          </div>
        )
      )}

      {block.couponFeedback && (
        <p
          className={`text-[11px] font-medium ${
            block.couponFeedback.status === 'valid' ? 'text-emerald-700' : 'text-rose-600'
          }`}
        >
          {block.couponFeedback.message}
        </p>
      )}
    </div>
  );
}

function OrderReviewWidget({
  block,
  isInteractive,
  loading,
  onAction,
}: {
  block: Extract<GenerativeUiBlock, { type: 'order_review_card' }>;
  isInteractive: boolean;
  loading: boolean;
  onAction: (action: OrderAgentAction, userLabel?: string) => void;
}) {
  const disabled = !isInteractive || loading;

  return (
    <div className="mt-3 space-y-2.5 font-bengali">
      <OrderSummaryCard summary={block.summary} isConfirmed={false} />

      {isInteractive && (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-1.5">
            {block.canEditVariants && (
              <button
                type="button"
                disabled={disabled}
                onClick={() => onAction({ type: 'edit_field', field: 'variation' })}
                className="px-2.5 py-1 rounded-lg bg-[#FAF8F5] hover:bg-[#EFEAE2] border border-[#E4DDD2] text-[11px] text-[#5E5449] font-medium cursor-pointer"
              >
                ভ্যারিয়েশন বদলান
              </button>
            )}
            <button
              type="button"
              disabled={disabled}
              onClick={() => onAction({ type: 'edit_field', field: 'quantity' })}
              className="px-2.5 py-1 rounded-lg bg-[#FAF8F5] hover:bg-[#EFEAE2] border border-[#E4DDD2] text-[11px] text-[#5E5449] font-medium cursor-pointer"
            >
              পরিমাণ বদলান
            </button>
            <button
              type="button"
              disabled={disabled}
              onClick={() => onAction({ type: 'edit_field', field: 'address' })}
              className="px-2.5 py-1 rounded-lg bg-[#FAF8F5] hover:bg-[#EFEAE2] border border-[#E4DDD2] text-[11px] text-[#5E5449] font-medium cursor-pointer"
            >
              ঠিকানা বদলান
            </button>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={disabled}
              onClick={() => onAction({ type: 'confirm_order' }, 'অর্ডার কনফার্ম করুন')}
              className="flex-1 py-2.5 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 shadow-sm transition-all cursor-pointer active:scale-[0.99]"
            >
              <CheckCircle2 size={15} />
              অর্ডার কনফার্ম করুন
            </button>
            <button
              type="button"
              disabled={disabled}
              onClick={() => onAction({ type: 'cancel_order' }, 'বাতিল')}
              className="py-2.5 px-3 rounded-xl bg-white hover:bg-rose-50 border border-[#EAE3D8] hover:border-rose-200 text-[#7A6E62] hover:text-rose-700 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
              title="বাতিল করুন"
            >
              <XCircle size={14} />
              বাতিল
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function OrderConfirmedReceiptWidget({
  block,
}: {
  block: Extract<GenerativeUiBlock, { type: 'order_confirmed_receipt' }>;
}) {
  const [copied, setCopied] = useState(false);

  const copyId = () => {
    navigator.clipboard.writeText(block.shortOrderId);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="mt-3 space-y-2.5 font-bengali">
      <OrderSummaryCard summary={block.summary} isConfirmed />

      <div className="p-3.5 bg-emerald-50/80 rounded-2xl border border-emerald-200/80 text-emerald-950 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-800">
            <CheckCircle2 size={15} className="text-emerald-600 shrink-0" />
            অর্ডার সফলভাবে গৃহীত
          </span>
          <div className="flex items-center gap-1">
            <code className="text-xs font-mono font-bold bg-white text-emerald-800 px-2 py-0.5 rounded-md border border-emerald-200">
              {block.shortOrderId}
            </code>
            <button
              type="button"
              onClick={copyId}
              className="p-1 rounded-md text-emerald-700 hover:bg-emerald-100 transition-colors cursor-pointer"
              title="অর্ডার নম্বর কপি করুন"
            >
              {copied ? <Check size={13} /> : <Copy size={13} />}
            </button>
          </div>
        </div>

        <p className="text-xs text-emerald-800/90 leading-relaxed">
          সম্ভাব্য ডেলিভারি: <span className="font-semibold">{block.estimatedDelivery}</span> · ক্যাশ অন ডেলিভারি (পণ্য বুঝে পেমেন্ট)।
        </p>

        <div className="grid grid-cols-2 gap-2 pt-1">
          <Link
            href={block.invoiceUrl}
            className="inline-flex items-center justify-center gap-1.5 py-2 px-2.5 rounded-xl bg-white hover:bg-emerald-100/70 border border-emerald-200 text-emerald-800 text-[11.5px] font-bold transition-colors"
          >
            <FileText size={13} />
            ইনভয়েস দেখুন
          </Link>
          <Link
            href={block.trackUrl}
            className="inline-flex items-center justify-center gap-1.5 py-2 px-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-[11.5px] font-bold transition-colors"
          >
            <ExternalLink size={13} />
            অর্ডার ট্র্যাক করুন
          </Link>
        </div>
      </div>
    </div>
  );
}

export default function OrderAgentWidgets({
  blocks,
  isInteractive,
  loading,
  onAction,
}: OrderAgentWidgetsProps) {
  if (!blocks || blocks.length === 0) return null;

  return (
    <div className="space-y-1">
      {blocks.map((block, idx) => {
        switch (block.type) {
          case 'variant_selector':
            return (
              <VariantSelectorWidget
                key={`variant-${idx}`}
                block={block}
                isInteractive={isInteractive}
                loading={loading}
                onAction={onAction}
              />
            );
          case 'quantity_picker':
            return (
              <QuantityPickerWidget
                key={`qty-${idx}`}
                block={block}
                isInteractive={isInteractive}
                loading={loading}
                onAction={onAction}
              />
            );
          case 'address_quick_form':
            return (
              <AddressQuickFormWidget
                key={`addr-${idx}`}
                block={block}
                isInteractive={isInteractive}
                loading={loading}
                onAction={onAction}
              />
            );
          case 'delivery_zone_coupon':
            return (
              <DeliveryZoneCouponWidget
                key={`zone-${idx}`}
                block={block}
                isInteractive={isInteractive}
                loading={loading}
                onAction={onAction}
              />
            );
          case 'order_review_card':
            return (
              <OrderReviewWidget
                key={`review-${idx}`}
                block={block}
                isInteractive={isInteractive}
                loading={loading}
                onAction={onAction}
              />
            );
          case 'order_confirmed_receipt':
            return <OrderConfirmedReceiptWidget key={`done-${idx}`} block={block} />;
          case 'product_suggestions':
            return block.suggestions.length > 0 ? (
              <div key={`sug-${idx}`} className="mt-3 pt-3 border-t border-[#EFEAE2]">
                <AISuggestions initialSuggestions={block.suggestions} compact />
              </div>
            ) : null;
          default:
            return null;
        }
      })}
    </div>
  );
}

export function EngineStatusBadge({ provider }: { provider?: string }) {
  if (!provider || provider === 'none') return null;
  return (
    <span className="inline-flex items-center gap-1 text-[10px] font-semibold bg-[#F3F0FE] text-[#5428D8] px-2 py-0.5 rounded-full border border-[#E3DBFC] shrink-0">
      <Sparkles size={10} />
      LangChain
    </span>
  );
}
