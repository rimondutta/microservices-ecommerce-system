import mongoose, { Connection, Model, Schema } from 'mongoose';

const CategorySchema = new Schema(
  {
    name: { type: String, required: true, unique: true, trim: true },
    slug: { type: String, required: true, unique: true, trim: true },
    description: { type: String },
    image: { type: String },
    isActive: { type: Boolean, default: true },
  },
  { timestamps: true }
);
CategorySchema.index({ isActive: 1 });

const VariationTypeSchema = new Schema(
  {
    name: { type: String, required: true, unique: true, trim: true },
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    displayType: {
      type: String,
      enum: ['swatch', 'button', 'dropdown', 'cards', 'pcs'],
      default: 'button',
    },
  },
  { timestamps: true }
);

const VariationValueSchema = new Schema(
  {
    variationType: {
      type: Schema.Types.ObjectId,
      ref: 'VariationType',
      required: true,
      index: true,
    },
    value: { type: String, required: true, trim: true },
    slug: { type: String, required: true, lowercase: true, trim: true },
    colorHex: { type: String, default: null },
    sortOrder: { type: Number, default: 0 },
  },
  { timestamps: true }
);
VariationValueSchema.index({ variationType: 1, slug: 1 }, { unique: true });

const ProductSchema = new Schema(
  {
    title: { type: String, required: true, trim: true },
    slug: { type: String, required: true, unique: true, trim: true },
    description: { type: String },
    longDescription: { type: String },
    descriptionHeading: { type: String, default: '' },
    keyFeatures: [{ type: String }],
    specifications: [{ name: String, value: String }],
    price: { type: Number, required: true },
    compareAtPrice: { type: Number },
    category: { type: Schema.Types.ObjectId, ref: 'Category' },
    attributes: [{ name: String, value: String }],
    tags: [{ type: String }],
    images: [{ url: String, alt: String }],
    badge: { type: String },
    ageRange: { type: String },
    inventory: { type: Number, default: 0 },
    isPublished: { type: Boolean, default: true },
    isFreeShipping: { type: Boolean, default: false },
    shippingRate: { type: Number, default: null },
    reviews: [
      {
        rating: { type: Number, required: true, min: 1, max: 5 },
        title: { type: String, required: true },
        text: { type: String, required: true },
        name: { type: String, required: true },
        date: { type: Date, default: Date.now },
        status: { type: String, enum: ['pending', 'published'], default: 'published' },
      },
    ],
    rating: { type: Number, default: 0 },
    reviewCount: { type: Number, default: 0 },
    soldCount: { type: Number, default: 0 },
    hasVariations: { type: Boolean, default: false },
    variationTypes: [{ type: Schema.Types.ObjectId, ref: 'VariationType' }],
    variants: [
      {
        sku: { type: String, default: '' },
        combinationLabel: { type: String },
        combination: [
          {
            variationType: { type: Schema.Types.ObjectId, ref: 'VariationType' },
            variationValue: { type: Schema.Types.ObjectId, ref: 'VariationValue' },
          },
        ],
        price: { type: Number, required: true, default: 0 },
        comparePrice: { type: Number, default: null },
        stock: { type: Number, required: true, default: 0 },
        images: [{ type: String }],
        isActive: { type: Boolean, default: true },
      },
    ],
  },
  { timestamps: true }
);

ProductSchema.index({ isPublished: 1, category: 1 });
ProductSchema.index({ isPublished: 1, createdAt: -1 });
ProductSchema.index({ isPublished: 1, ageRange: 1 });
ProductSchema.index({ isPublished: 1, tags: 1 });
ProductSchema.index({ isPublished: 1, price: 1 });
ProductSchema.index({ isPublished: 1, price: -1 });
ProductSchema.index({ title: 'text', description: 'text' });

const ReviewSchema = new Schema(
  {
    productId: { type: Schema.Types.ObjectId, ref: 'Product', required: true, index: true },
    userId: { type: Schema.Types.ObjectId, required: true },
    userName: { type: String, required: true },
    rating: { type: Number, required: true, min: 1, max: 5 },
    comment: { type: String, required: true },
    isVerifiedPurchase: { type: Boolean, default: false },
    status: { type: String, enum: ['pending', 'published'], default: 'pending' },
  },
  { timestamps: true }
);

const BlogPostSchema = new Schema(
  {
    title: { type: String, required: true },
    slug: { type: String, required: true, unique: true },
    excerpt: { type: String, required: true },
    content: { type: String, required: true },
    author: { name: { type: String, default: 'TOY HOURSE EDITORIAL' }, avatar: String },
    featuredImage: { url: { type: String, required: true }, alt: String },
    category: { type: String, default: 'Editorial' },
    tags: [{ type: String }],
    readingTime: { type: String },
    isPublished: { type: Boolean, default: true },
    publishedAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);
BlogPostSchema.index({ isPublished: 1, publishedAt: -1 });

const MenuItemSchema = new Schema(
  {
    label: { type: String, required: true, trim: true },
    url: { type: String, required: true, trim: true },
    icon: { type: String, default: '', trim: true },
    badge: { type: String, default: '', trim: true },
    openInNewTab: { type: Boolean, default: false },
    isActive: { type: Boolean, default: true },
    order: { type: Number, default: 0 },
    children: [
      {
        label: { type: String, required: true, trim: true },
        url: { type: String, required: true, trim: true },
        openInNewTab: { type: Boolean, default: false },
        order: { type: Number, default: 0 },
      },
    ],
  },
  { timestamps: true }
);
MenuItemSchema.index({ order: 1, isActive: 1 });

const StoreConfigSchema = new Schema(
  {
    key: { type: String, required: true, unique: true, default: 'global' },
    facebookPixel: {
      pixelId: { type: String, default: '' },
      enabled: { type: Boolean, default: false },
      testEventCode: { type: String, default: '' },
    },
    productsLastUpdated: { type: Date, default: Date.now },
  },
  { timestamps: true, collection: 'store_configs' }
);

export interface CatalogModels {
  Product: Model<Record<string, unknown>>;
  Category: Model<Record<string, unknown>>;
  VariationType: Model<Record<string, unknown>>;
  VariationValue: Model<Record<string, unknown>>;
  Review: Model<Record<string, unknown>>;
  BlogPost: Model<Record<string, unknown>>;
  MenuItem: Model<Record<string, unknown>>;
  StoreConfig: Model<Record<string, unknown>>;
}

export function getCatalogModels(conn: Connection): CatalogModels {
  const getOrCreate = (name: string, schema: Schema): Model<Record<string, unknown>> =>
    (conn.models[name] as Model<Record<string, unknown>> | undefined) ??
    conn.model<Record<string, unknown>>(name, schema);

  return {
    Product: getOrCreate('Product', ProductSchema),
    Category: getOrCreate('Category', CategorySchema),
    VariationType: getOrCreate('VariationType', VariationTypeSchema),
    VariationValue: getOrCreate('VariationValue', VariationValueSchema),
    Review: getOrCreate('Review', ReviewSchema),
    BlogPost: getOrCreate('BlogPost', BlogPostSchema),
    MenuItem: getOrCreate('MenuItem', MenuItemSchema),
    StoreConfig: getOrCreate('StoreConfig', StoreConfigSchema),
  };
}

export function toObjectId(id: string): mongoose.Types.ObjectId {
  return new mongoose.Types.ObjectId(id);
}
