import { NextRequest, NextResponse } from 'next/server';
import connectToDatabase from '@/lib/db';
import Product from '@/models/Product';
import { revalidatePath } from 'next/cache';
import { getCorsHeaders, handleCorsPreflight } from '@/lib/cors';

const ALLOWED_METHODS = 'POST, OPTIONS';

export async function OPTIONS(req: NextRequest) {
  return handleCorsPreflight(req, ALLOWED_METHODS);
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const corsHeaders = getCorsHeaders(req, ALLOWED_METHODS);
  try {
    const { id } = await params;
    const body = await req.json();
    const { rating, title, text, name } = body;

    // Basic validation
    const numRating = Number(rating);
    if (!numRating || numRating < 1 || numRating > 5) {
      return NextResponse.json(
        { error: 'Valid rating between 1 and 5 is required' },
        { status: 400, headers: corsHeaders }
      );
    }
    if (!title || !text || !name) {
      return NextResponse.json(
        { error: 'Title, review text, and name are required' },
        { status: 400, headers: corsHeaders }
      );
    }

    await connectToDatabase();

    const product = await Product.findById(id);
    if (!product) {
      return NextResponse.json({ error: 'Product not found' }, { status: 404, headers: corsHeaders });
    }

    // Add the new review with 'pending' status awaiting admin moderation
    const newReview = {
      rating: numRating,
      title: String(title).trim().slice(0, 150),
      text: String(text).trim().slice(0, 1000),
      name: String(name).trim().slice(0, 100),
      date: new Date(),
      status: 'pending',
    };

    product.reviews.push(newReview);

    // SECURITY: Recalculate average rating using strictly 'published' reviews only
    const publishedReviews = (product.reviews || []).filter(
      (review: { status?: string }) => review.status === 'published'
    );
    const reviewCount = publishedReviews.length;
    const totalRating = publishedReviews.reduce((sum: number, review: { rating: number }) => sum + review.rating, 0);

    product.rating = reviewCount > 0 ? Number((totalRating / reviewCount).toFixed(1)) : 0;
    product.reviewCount = reviewCount;

    await product.save();

    // Clear cache so the storefront updates instantly when appropriate
    revalidatePath('/');
    revalidatePath('/products');
    if (product.slug) {
      revalidatePath(`/products/${product.slug}`);
    }

    return NextResponse.json(
      {
        success: true,
        message: 'Review submitted successfully and is pending approval.',
      },
      { headers: corsHeaders }
    );
  } catch (error: unknown) {
    console.error('Error submitting review:', error);
    return NextResponse.json(
      { error: 'Failed to submit review' },
      { status: 500, headers: corsHeaders }
    );
  }
}
