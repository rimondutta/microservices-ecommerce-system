import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Connection, Model } from 'mongoose';
import { DomainEventType } from '@toyhourse/contracts';
import type { StructuredLogger } from '@toyhourse/logger';
import { getCorrelationId } from '@toyhourse/observability';
import { enqueueOutboxEvent, getOutboxModel, OutboxEventDoc } from '@toyhourse/service-kit';
import { escapeRegex, isValidObjectId } from '@toyhourse/validation';
import {
  CATALOG_ENV,
  CATALOG_LOGGER,
  CATALOG_MONGO_CONN,
  CatalogCacheService,
} from '../cache/catalog-cache.service.js';
import type { CatalogEnv } from '../config/catalog.env.js';
import { CatalogModels, getCatalogModels, toObjectId } from '../models/catalog.schemas.js';

@Injectable()
export class CatalogService {
  private readonly models: CatalogModels;
  private readonly outboxModel: Model<OutboxEventDoc>;

  constructor(
    @Inject(CATALOG_ENV) private readonly env: CatalogEnv,
    @Inject(CATALOG_LOGGER) private readonly logger: StructuredLogger,
    @Inject(CATALOG_MONGO_CONN) mongoConn: Connection,
    private readonly cache: CatalogCacheService
  ) {
    this.models = getCatalogModels(mongoConn);
    this.outboxModel = getOutboxModel(mongoConn);
  }

  async listProducts(query: {
    page?: string;
    limit?: string;
    category?: string;
    tag?: string;
    search?: string;
    sort?: string;
    minPrice?: string;
    maxPrice?: string;
    ids?: string;
  }) {
    const page = Math.max(1, parseInt(query.page || '1', 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(query.limit || '20', 10) || 20));
    const skip = (page - 1) * limit;

    if (query.ids) {
      const idList = query.ids
        .split(',')
        .map((id) => id.trim())
        .filter((id) => isValidObjectId(id));

      if (idList.length === 0) {
        return { products: [], total: 0, page, limit, totalPages: 0 };
      }

      const objectIds = idList.map(toObjectId);
      const [products, total] = await Promise.all([
        this.models.Product.find({ _id: { $in: objectIds }, isPublished: true })
          .populate('category', 'name slug')
          .select(
            'title price compareAtPrice slug images category badge ageRange rating reviewCount inventory hasVariations variants'
          )
          .limit(limit)
          .lean(),
        this.models.Product.countDocuments({ _id: { $in: objectIds }, isPublished: true }),
      ]);
      return { products, total, page, limit, totalPages: Math.ceil(total / limit) };
    }

    const cacheKey = `catalog:list:${page}:${limit}:${query.category || 'all'}:${query.tag || 'all'}:${query.search || 'none'}:${query.sort || 'newest'}:${query.minPrice || '0'}:${query.maxPrice || '0'}`;

    return this.cache.getOrSet(cacheKey, 60, async () => {
      const filter: Record<string, unknown> = { isPublished: true };
      if (query.tag) filter.tags = query.tag;
      if (query.search) {
        const clean = query.search.trim().slice(0, 80);
        if (clean) {
          filter.$or = [
            { title: { $regex: escapeRegex(clean), $options: 'i' } },
            { description: { $regex: escapeRegex(clean), $options: 'i' } },
            { tags: { $regex: escapeRegex(clean), $options: 'i' } },
          ];
        }
      }

      const minPrice = parseFloat(query.minPrice || '0') || 0;
      const maxPrice = parseFloat(query.maxPrice || '0') || 0;
      if (minPrice > 0 || maxPrice > 0) {
        const priceFilter: Record<string, number> = {};
        if (minPrice > 0) priceFilter.$gte = minPrice;
        if (maxPrice > 0) priceFilter.$lte = maxPrice;
        filter.price = priceFilter;
      }

      if (query.category) {
        const cat = (await this.models.Category.findOne({
          slug: query.category.trim(),
          isActive: { $ne: false },
        })
          .select('_id')
          .lean()) as { _id?: unknown } | null;

        if (!cat?._id) {
          return { products: [], total: 0, page, limit, totalPages: 0 };
        }
        filter.category = cat._id;
      }

      const sortMap: Record<string, Record<string, 1 | -1>> = {
        newest: { createdAt: -1 },
        'price-asc': { price: 1 },
        'price-desc': { price: -1 },
      };
      const sortObj = sortMap[query.sort || 'newest'] ?? sortMap.newest;

      const [products, total] = await Promise.all([
        this.models.Product.find(filter)
          .populate('category', 'name slug image')
          .populate('variationTypes')
          .select('-__v')
          .sort(sortObj)
          .skip(skip)
          .limit(limit)
          .lean(),
        this.models.Product.countDocuments(filter),
      ]);

      return {
        products,
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      };
    });
  }

  async getProductByIdOrSlug(idOrSlug: string) {
    const clean = idOrSlug.trim();
    return this.cache.getOrSet(`catalog:item:${clean}`, 60, async () => {
      const query = isValidObjectId(clean)
        ? { _id: toObjectId(clean), isPublished: true }
        : { slug: clean, isPublished: true };

      const product = await this.models.Product.findOne(query)
        .populate('category', 'name slug image')
        .populate('variationTypes')
        .populate('variants.combination.variationType')
        .populate('variants.combination.variationValue')
        .select('-__v')
        .lean();

      if (!product) {
        throw new NotFoundException('Product not found');
      }
      return product;
    });
  }

  async getProductsBatch(productIds: string[]) {
    const validIds = productIds.filter(isValidObjectId).map(toObjectId);
    if (validIds.length === 0) return { products: [] };
    const products = await this.models.Product.find({
      _id: { $in: validIds },
      isPublished: true,
    })
      .select('title slug price compareAtPrice images inventory isFreeShipping hasVariations variants')
      .lean();
    return { products };
  }

  async listCategories() {
    return this.cache.getOrSet('catalog:categories:active', 300, async () => {
      return this.models.Category.find({ isActive: true })
        .select('name slug description image')
        .sort({ name: 1 })
        .limit(100)
        .lean();
    });
  }

  async listBlogs() {
    return this.cache.getOrSet('catalog:blogs:published', 300, async () => {
      return this.models.BlogPost.find({ isPublished: true })
        .sort({ publishedAt: -1 })
        .limit(50)
        .lean();
    });
  }

  async getBlogBySlug(slug: string) {
    const post = await this.models.BlogPost.findOne({ slug, isPublished: true }).lean();
    if (!post) throw new NotFoundException('Blog post not found');
    return post;
  }

  async listMenu() {
    return this.cache.getOrSet('catalog:menu:active', 300, async () => {
      return this.models.MenuItem.find({ isActive: true })
        .sort({ order: 1 })
        .lean();
    });
  }

  async getPixelSettings() {
    return this.cache.getOrSet('catalog:pixel', 300, async () => {
      const cfg = (await this.models.StoreConfig.findOne({ key: 'global' }).lean()) as
        | { facebookPixel?: unknown }
        | null;
      return cfg?.facebookPixel ?? { pixelId: '', enabled: false, testEventCode: '' };
    });
  }

  async getLastUpdatedTimestamp() {
    const cfg = (await this.models.StoreConfig.findOne({ key: 'global' })
      .select('productsLastUpdated')
      .lean()) as { productsLastUpdated?: Date } | null;
    return { lastUpdated: cfg?.productsLastUpdated ?? new Date(0) };
  }

  // ── Admin Catalog Mutations ───────────────────────────────────────────────

  async adminListProducts(pageRaw?: string, limitRaw?: string) {
    const page = Math.max(1, parseInt(pageRaw || '1', 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(limitRaw || '50', 10) || 50));
    const skip = (page - 1) * limit;

    const [products, total] = await Promise.all([
      this.models.Product.find({})
        .populate('category', 'name')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      this.models.Product.countDocuments({}),
    ]);

    return {
      products,
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }

  async adminCreateProduct(data: Record<string, unknown>) {
    try {
      const normalized = this.normalizeProductPayload(data);
      const created = await this.models.Product.create(normalized);
      await this.touchLastUpdated();
      await this.cache.invalidatePatterns('catalog:*', 'products:*');

      await enqueueOutboxEvent(this.outboxModel, {
        eventType: DomainEventType.PRODUCT_CREATED,
        producer: this.env.SERVICE_NAME,
        correlationId: getCorrelationId() || randomUUID(),
        payload: this.buildProductSyncPayload(created),
      });

      this.logger.info('Product created in catalog_db', {
        productId: String(created._id),
        slug: String(created.slug),
      });

      return { success: true, data: created, product: created };
    } catch (err: unknown) {
      if ((err as { code?: number })?.code === 11000) {
        throw new ConflictException('Product with this slug already exists');
      }
      throw err;
    }
  }

  async adminUpdateProduct(idOrSlug: string, data: Record<string, unknown>) {
    const query = isValidObjectId(idOrSlug)
      ? { _id: toObjectId(idOrSlug) }
      : { slug: idOrSlug };

    const normalized = this.normalizeProductPayload(data);
    const updated = await this.models.Product.findOneAndUpdate(
      query,
      { $set: normalized },
      { returnDocument: 'after', runValidators: true }
    );

    if (!updated) {
      throw new NotFoundException('Product not found');
    }

    await this.touchLastUpdated();
    await this.cache.invalidatePatterns('catalog:*', 'products:*');

    await enqueueOutboxEvent(this.outboxModel, {
      eventType: DomainEventType.PRODUCT_UPDATED,
      producer: this.env.SERVICE_NAME,
      correlationId: getCorrelationId() || randomUUID(),
      payload: this.buildProductSyncPayload(updated),
    });

    return { product: updated };
  }

  async adminDeleteProduct(idOrSlug: string) {
    const query = isValidObjectId(idOrSlug)
      ? { _id: toObjectId(idOrSlug) }
      : { slug: idOrSlug };
    await this.models.Product.deleteOne(query);
    await this.touchLastUpdated();
    await this.cache.invalidatePatterns('catalog:*', 'products:*');
    return { success: true, message: 'Product deleted' };
  }

  async adminCreateCategory(data: Record<string, unknown>) {
    try {
      const cat = await this.models.Category.create(data);
      await this.cache.invalidatePatterns('catalog:*');
      return { category: cat };
    } catch (err: unknown) {
      if ((err as { code?: number })?.code === 11000) {
        throw new ConflictException('Category already exists');
      }
      throw err;
    }
  }

  async adminUpdateCategory(id: string, data: Record<string, unknown>) {
    if (!isValidObjectId(id)) throw new BadRequestException('Invalid category ID');
    const updated = await this.models.Category.findByIdAndUpdate(
      id,
      { $set: data },
      { returnDocument: 'after', runValidators: true }
    );
    if (!updated) throw new NotFoundException('Category not found');
    await this.cache.invalidatePatterns('catalog:*');
    return { category: updated };
  }

  async adminDeleteCategory(id: string) {
    if (!isValidObjectId(id)) throw new BadRequestException('Invalid category ID');
    await this.models.Category.findByIdAndDelete(id);
    await this.cache.invalidatePatterns('catalog:*');
    return { success: true };
  }

  async updateStockProjection(input: {
    productId: string;
    variantId?: string;
    availableQty: number;
  }) {
    if (!isValidObjectId(input.productId)) {
      throw new BadRequestException('Invalid productId');
    }
    if (input.variantId && isValidObjectId(input.variantId)) {
      await this.models.Product.updateOne(
        { _id: toObjectId(input.productId), 'variants._id': toObjectId(input.variantId) },
        { $set: { 'variants.$.stock': Math.max(0, input.availableQty) } }
      );
    } else {
      await this.models.Product.updateOne(
        { _id: toObjectId(input.productId) },
        { $set: { inventory: Math.max(0, input.availableQty) } }
      );
    }
    await this.cache.invalidatePatterns('catalog:item:*', 'catalog:list:*');
    return { success: true };
  }

  private normalizeProductPayload(data: Record<string, unknown>): Record<string, unknown> {
    const out = { ...data };
    if (Array.isArray(out.images)) {
      out.images = out.images.filter((img: unknown) => {
        const u = (img as { url?: string })?.url;
        return typeof u === 'string' && (u.startsWith('http') || u.startsWith('/'));
      });
    }
    if (out.hasVariations && Array.isArray(out.variants) && out.variants.length > 0) {
      const variants = out.variants as Array<{
        stock?: number;
        price?: number;
        comparePrice?: number;
        isActive?: boolean;
      }>;
      out.inventory = variants.reduce(
        (sum, v) => sum + (v.isActive !== false ? Number(v.stock) || 0 : 0),
        0
      );
    }
    return out;
  }

  private buildProductSyncPayload(doc: Record<string, unknown>): Record<string, unknown> {
    const variants = Array.isArray(doc.variants)
      ? (doc.variants as Array<Record<string, unknown>>).map((v) => ({
          variantId: String(v._id),
          sku: typeof v.sku === 'string' ? v.sku : '',
          stock: Math.max(0, Number(v.stock) || 0),
          isActive: v.isActive !== false,
        }))
      : [];
    return {
      productId: String(doc._id),
      slug: String(doc.slug || ''),
      title: String(doc.title || ''),
      price: Number(doc.price) || 0,
      isPublished: doc.isPublished !== false,
      hasVariations: Boolean(doc.hasVariations),
      inventory: Math.max(0, Number(doc.inventory) || 0),
      variants,
    };
  }

  private async touchLastUpdated(): Promise<void> {
    await this.models.StoreConfig.updateOne(
      { key: 'global' },
      { $set: { productsLastUpdated: new Date() } },
      { upsert: true }
    ).catch(() => {});
  }
}
