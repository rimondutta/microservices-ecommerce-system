import { NextRequest, NextResponse } from 'next/server';
import connectToDatabase from '@/lib/db';
import Product from '@/models/Product';
import Category from '@/models/Category';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { getBearerSession } from '@/lib/mobile-auth';
import { touchProductsTimestamp } from '@/lib/lastUpdated';
import { getCorsHeaders, handleCorsPreflight } from '@/lib/cors';
import { hashCacheKeyPart, invalidateCache, withCache } from '@/lib/cache';

const ALLOWED_METHODS = 'GET, POST, OPTIONS';

// ─────────────────────────────────────────────────────────────
// GET /api/products
// Public product list — safe for mobile, no auth required.
// Query params:
//   category   (slug string)
//   search     (text)
//   sort       newest | price-asc | price-desc  (default: newest)
//   page       (default: 1)
//   limit      (default: 20, max: 100)
//   minPrice   (number)
//   maxPrice   (number)
// Response: { success, data: Product[], meta: { page, limit, total, totalPages } }
// ─────────────────────────────────────────────────────────────
export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);

    // — Pagination —
    const page  = Math.max(1, parseInt(searchParams.get('page')  || '1'));
    const limit = Math.min(100, Math.max(1, parseInt(searchParams.get('limit') || '20')));
    const skip  = (page - 1) * limit;

    // — Filters —
    const categorySlug = searchParams.get('category');
    const tag          = searchParams.get('tag');
    const searchQuery  = searchParams.get('search');
    const sort         = searchParams.get('sort') || 'newest';
    const minPrice     = parseFloat(searchParams.get('minPrice') || '0') || 0;
    const maxPrice     = parseFloat(searchParams.get('maxPrice') || '0') || 0;

    await connectToDatabase();

    // Build the base filter
    const filter: Record<string, unknown> = { isPublished: true };

    if (tag) {
      filter.tags = tag;
    }

    if (searchQuery) {
      // Use MongoDB text index for high-performance searching instead of slow regex
      filter.$text = { $search: searchQuery };
    }

    const priceFilter: { $gte?: number; $lte?: number } = {};
    if (minPrice > 0) priceFilter.$gte = minPrice;
    if (maxPrice > 0) priceFilter.$lte = maxPrice;
    if (Object.keys(priceFilter).length > 0) {
      filter.price = priceFilter;
    }

    // Sort mapping
    const sortMap: Record<string, Record<string, 1 | -1>> = {
      newest:    { createdAt: -1 },
      'price-asc':  { price: 1 },
      'price-desc': { price: -1 },
    };
    const sortObj = sortMap[sort] ?? sortMap.newest;

    const corsHeaders = getCorsHeaders(req, ALLOWED_METHODS);
    const trimmedSearch = searchQuery?.trim() || '';
    const isLongSearch = trimmedSearch.length > 80;

    // Generate a bounded, hashed cache key from normalized query parameters
    const cacheKey = `api:products:list:${hashCacheKeyPart(categorySlug || 'all')}:${hashCacheKeyPart(tag || 'all')}:${hashCacheKeyPart(trimmedSearch)}:${sort}:${page}:${limit}:${minPrice}:${maxPrice}`;

    const fetchProducts = async () => {
      if (categorySlug) {
        // Resolve category via unique slug index before querying products on compound { isPublished, category } index
        const matchedCategory = await Category.findOne({ slug: categorySlug })
          .select('_id')
          .lean();
        if (!matchedCategory) {
          return { products: [], total: 0 };
        }
        filter.category = matchedCategory._id;
      }

      const [fetchedProducts, fetchedTotal] = await Promise.all([
        Product.find(filter)
          .populate('category', 'name slug image')
          .populate('variationTypes')
          .select('-__v')
          .sort(sortObj)
          .skip(skip)
          .limit(limit)
          .lean(),
        Product.countDocuments(filter),
      ]);

      return { products: fetchedProducts, total: fetchedTotal };
    };

    const { products, total } = isLongSearch
      ? await fetchProducts()
      : await withCache(cacheKey, 60, fetchProducts);

    return NextResponse.json(
      {
        success: true,
        data: products,
        meta: { page, limit, total, totalPages: Math.ceil(total / limit) },
      },
      { headers: { ...corsHeaders, 'Cache-Control': 'public, s-maxage=30, stale-while-revalidate=120' } }
    );
  } catch (error: unknown) {
    console.error('[GET /api/products]', error);
    return NextResponse.json(
      { success: false, error: 'Internal Server Error' },
      { status: 500, headers: getCorsHeaders(req, ALLOWED_METHODS) }
    );
  }
}

// ─────────────────────────────────────────────────────────────
// POST /api/products — Create product (admin / manager only)
// Auth: NextAuth session (web) OR Bearer JWT (mobile admin)
// ─────────────────────────────────────────────────────────────
export async function POST(req: NextRequest) {
  const corsHeaders = getCorsHeaders(req, ALLOWED_METHODS);
  try {
    // Accept both NextAuth session (web admin) and Bearer JWT (mobile admin)
    const session =
      (await getBearerSession(req)) ??
      (await getServerSession(authOptions));

    if (!session || !['admin', 'manager'].includes(session.user.role)) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized' },
        { status: 401, headers: corsHeaders }
      );
    }

    const data = await req.json();

    // Sanitize image URLs
    if (data.images && Array.isArray(data.images)) {
      data.images = data.images.filter(
        (img: { url?: string }) => Boolean(img?.url && (img.url.startsWith('http') || img.url.startsWith('/')))
      );
    }

    // Auto-calculate inventory and pricing from variants if hasVariations is true
    if (data.hasVariations && Array.isArray(data.variants)) {
      data.inventory = data.variants.reduce(
        (sum: number, v: { stock?: number; isActive?: boolean }) =>
          sum + (v.isActive !== false ? (Number(v.stock) || 0) : 0),
        0
      );

      const activeVariants = data.variants.filter((v: { isActive?: boolean }) => v.isActive !== false);
      const vList = activeVariants.length > 0 ? activeVariants : data.variants;
      const minVariant = vList.reduce((min: { price?: number; comparePrice?: number }, curr: { price?: number; comparePrice?: number }) =>
        (Number(curr.price || 0) < Number(min.price || 0) ? curr : min), vList[0]
      );
      if (minVariant) {
        if (!data.price || Number(data.price) === 0) data.price = Number(minVariant.price) || 0;
        if (!data.compareAtPrice && minVariant.comparePrice) data.compareAtPrice = Number(minVariant.comparePrice);
      }
    }

    await connectToDatabase();
    const product = await Product.create(data);

    // Bump the last-updated timestamp and invalidate product list caches
    await Promise.all([
      touchProductsTimestamp(),
      invalidateCache('products:*', 'api:products:*'),
    ]);

    return NextResponse.json(
      { success: true, data: product },
      { status: 201, headers: corsHeaders }
    );
  } catch (error: unknown) {
    if ((error as { code?: number })?.code === 11000) {
      return NextResponse.json(
        { success: false, error: 'Product with this slug already exists' },
        { status: 400, headers: corsHeaders }
      );
    }
    return NextResponse.json(
      { success: false, error: error instanceof Error ? (error as Error).message : String(error) },
      { status: 500, headers: corsHeaders }
    );
  }
}

// Handle CORS preflight
export async function OPTIONS(req: NextRequest) {
  return handleCorsPreflight(req, ALLOWED_METHODS);
}
