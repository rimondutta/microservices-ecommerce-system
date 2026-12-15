import { NextRequest, NextResponse } from 'next/server';
import connectToDatabase from '@/lib/db';
import Category from '@/models/Category';
import { getCorsHeaders, handleCorsPreflight } from '@/lib/cors';

const ALLOWED_METHODS = 'GET, OPTIONS';

/**
 * GET /api/categories
 *
 * Public — no auth required. Returns all active categories.
 * Used by the mobile app to populate category filter chips.
 *
 * Response: { success: true, data: Category[] }
 */
export async function GET(req: NextRequest) {
  const corsHeaders = getCorsHeaders(req, ALLOWED_METHODS);
  try {
    await connectToDatabase();
    const { withCache } = await import('@/lib/cache');
    const categories = await withCache('api:categories:list', 300, async () => {
      return await Category.find({ isActive: true })
        .select('name slug description image')
        .sort({ name: 1 })
        .limit(100)
        .lean();
    });

    return NextResponse.json(
      { success: true, data: categories },
      {
        headers: {
          ...corsHeaders,
          'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=3600',
        },
      }
    );
  } catch (error: unknown) {
    console.error('[GET /api/categories]', error);
    return NextResponse.json(
      { success: false, error: 'Internal Server Error' },
      { status: 500, headers: corsHeaders }
    );
  }
}

export async function OPTIONS(req: NextRequest) {
  return handleCorsPreflight(req, ALLOWED_METHODS);
}
