import { NextResponse } from 'next/server';
import connectToDatabase from '@/lib/db';
import Product from '@/models/Product';
import Category from '@/models/Category';
import { hashCacheKeyPart, withCache } from '@/lib/cache';

// This handles fetching published products for the storefront - REBUILD TRIGGER
export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const categoryQuery = searchParams.get('category');
    const searchQuery = searchParams.get('search');
    const tagQuery = searchParams.get('tag');
    const idsQuery = searchParams.get('ids');
    
    await connectToDatabase();

    // Enforce max limits to prevent DB overload
    let requestedLimit = parseInt(searchParams.get('limit') || '50');
    if (requestedLimit > 100) requestedLimit = 100;
    if (requestedLimit <= 0) requestedLimit = 50;

    const trimmedSearch = searchQuery?.trim() || '';
    const isLongSearch = trimmedSearch.length > 80;
    const cacheKey = `products:legacy:${hashCacheKeyPart(categoryQuery || 'all')}:${hashCacheKeyPart(trimmedSearch)}:${hashCacheKeyPart(tagQuery || 'all')}:${hashCacheKeyPart(idsQuery || '')}:${requestedLimit}`;

    const fetchProducts = async () => {
      // ── Fast path: fetch by IDs (e.g. wishlist) ──
      if (idsQuery) {
        const idList = idsQuery.split(',').filter(id => id.length > 0);
        if (idList.length > 0) {
          return await Product.find({ _id: { $in: idList }, isPublished: true })
            .populate('category')
            .select('title price compareAtPrice slug images category badge colors sizes inventory rating reviewCount')
            .limit(requestedLimit)
            .lean();
        }
      }

      // ── Main path: indexed category slug lookup + direct indexed Product query ──
      if (categoryQuery && !searchQuery) {
        const cat = await Category.findOne({ slug: categoryQuery }).select('_id').lean();
        if (!cat) return [];
        return await Product.find({ isPublished: true, category: cat._id })
          .populate('category')
          .select('title price compareAtPrice slug images category badge colors sizes inventory rating reviewCount ageRange createdAt')
          .sort({ createdAt: -1 })
          .limit(requestedLimit)
          .lean();
      }

      // ── Search path ──
      const query: Record<string, unknown> = { isPublished: true };
      if (tagQuery) query.tags = tagQuery;
      if (searchQuery) {
        const escapedSearch = searchQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        query.$or = [
          { title: { $regex: escapedSearch, $options: 'i' } },
          { description: { $regex: escapedSearch, $options: 'i' } },
        ];
      }

      return await Product.find(query)
        .populate('category')
        .select('title price compareAtPrice slug images category badge colors sizes inventory rating reviewCount ageRange createdAt')
        .sort({ createdAt: -1 })
        .limit(requestedLimit)
        .lean();
    };

    const products = isLongSearch
      ? await fetchProducts()
      : await withCache(cacheKey, 60, fetchProducts);

    return NextResponse.json(
      { products },
      {
        headers: {
          'Cache-Control': 'public, s-maxage=30, stale-while-revalidate=600',
        },
      }
    );
  } catch {
    // Security: Don't leak raw error stack traces to the client in production
    return NextResponse.json({ error: 'Internal Server Error' }, { status: 500 });
  }
}
