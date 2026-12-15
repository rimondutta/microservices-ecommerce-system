import { NextRequest, NextResponse } from 'next/server';
import { getProductsTimestamp } from '@/lib/lastUpdated';
import { getCorsHeaders, handleCorsPreflight } from '@/lib/cors';

const ALLOWED_METHODS = 'GET, OPTIONS';

/**
 * GET /api/products/last-updated
 *
 * Lightweight endpoint polled by the mobile app to detect when products have
 * changed. Returns a Unix millisecond timestamp that is bumped whenever a
 * product is created, updated, or deleted via the API.
 *
 * Mobile: compare the returned timestamp against the last known value;
 * if it changed, call queryClient.invalidateQueries(['products']).
 */
export async function GET(req: NextRequest) {
  const timestamp = await getProductsTimestamp();
  const corsHeaders = getCorsHeaders(req, ALLOWED_METHODS);

  return NextResponse.json(
    {
      success: true,
      data: {
        timestamp,
        iso: timestamp ? new Date(timestamp).toISOString() : null,
      },
    },
    {
      headers: {
        // Cache at CDN edge for 60 s — reduces serverless invocations on Vercel Hobby
        'Cache-Control': 's-maxage=60, stale-while-revalidate=30',
        ...corsHeaders,
      },
    }
  );
}

export async function OPTIONS(req: NextRequest) {
  return handleCorsPreflight(req, ALLOWED_METHODS);
}
