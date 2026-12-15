import mongoose, { Connection, Model, Schema } from 'mongoose';

export interface StockItemDoc {
  _id: mongoose.Types.ObjectId;
  productId: string;
  variantId: string | null;
  sku: string;
  availableQty: number;
  reservedQty: number;
  soldCount: number;
  isActive: boolean;
  updatedAt: Date;
}

export interface StockReservationDoc {
  _id: mongoose.Types.ObjectId;
  orderId: string;
  idempotencyKey: string;
  status: 'RESERVED' | 'COMMITTED' | 'RELEASED' | 'EXPIRED';
  items: Array<{
    productId: string;
    variantId?: string;
    quantity: number;
  }>;
  expiresAt: Date;
  reason?: string;
  createdAt: Date;
  updatedAt: Date;
}

const StockItemSchema = new Schema<StockItemDoc>(
  {
    productId: { type: String, required: true, index: true },
    variantId: { type: String, default: null },
    sku: { type: String, default: '' },
    availableQty: { type: Number, required: true, default: 0, min: 0 },
    reservedQty: { type: Number, required: true, default: 0, min: 0 },
    soldCount: { type: Number, required: true, default: 0, min: 0 },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true, collection: 'stock_items' }
);

StockItemSchema.index({ productId: 1, variantId: 1 }, { unique: true });

const StockReservationSchema = new Schema<StockReservationDoc>(
  {
    orderId: { type: String, required: true, unique: true, index: true },
    idempotencyKey: { type: String, required: true, unique: true, index: true },
    status: {
      type: String,
      enum: ['RESERVED', 'COMMITTED', 'RELEASED', 'EXPIRED'],
      default: 'RESERVED',
      index: true,
    },
    items: [
      {
        productId: { type: String, required: true },
        variantId: { type: String },
        quantity: { type: Number, required: true, min: 1 },
      },
    ],
    expiresAt: { type: Date, required: true },
    reason: { type: String },
  },
  { timestamps: true, collection: 'stock_reservations' }
);

StockReservationSchema.index({ status: 1, expiresAt: 1 });

export function getInventoryModels(conn: Connection): {
  StockItem: Model<StockItemDoc>;
  StockReservation: Model<StockReservationDoc>;
} {
  const StockItem =
    (conn.models.StockItem as Model<StockItemDoc> | undefined) ??
    conn.model<StockItemDoc>('StockItem', StockItemSchema);

  const StockReservation =
    (conn.models.StockReservation as Model<StockReservationDoc> | undefined) ??
    conn.model<StockReservationDoc>('StockReservation', StockReservationSchema);

  return { StockItem, StockReservation };
}
