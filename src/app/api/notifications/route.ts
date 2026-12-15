/**
 * GET /api/notifications
 *
 * Returns the logged-in customer's notifications, most recent first.
 * Supports pagination via ?page=1&limit=20 query params.
 */
import { NextResponse, NextRequest } from 'next/server';
import connectToDatabase from '@/lib/db';
import Notification from '@/models/Notification';
import { getBearerSession } from '@/lib/mobile-auth';
import { getCorsHeaders, handleCorsPreflight } from '@/lib/cors';

export async function GET(req: NextRequest) {
  const cors = getCorsHeaders(req, 'GET, OPTIONS');
  try {
    const session = await getBearerSession(req);
    if (!session) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized' },
        { status: 401, headers: cors }
      );
    }

    const url = new URL(req.url);
    const page = Math.max(1, parseInt(url.searchParams.get('page') ?? '1', 10));
    const limit = Math.min(50, parseInt(url.searchParams.get('limit') ?? '20', 10));
    const skip = (page - 1) * limit;

    await connectToDatabase();

    // Find the user's MongoDB _id from their email (JWT has id directly)
    const notifications = await Notification.find({ user: session.user.id })
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean();

    const total = await Notification.countDocuments({ user: session.user.id });

    return NextResponse.json(
      {
        success: true,
        data: notifications.map((n: { _id: { toString(): string }; title?: string; body?: string; type?: string; read?: boolean; order?: { toString(): string }; createdAt?: Date }) => ({
          _id: n._id.toString(),
          title: n.title,
          body: n.body,
          type: n.type,
          read: n.read,
          orderId: n.order?.toString() ?? null,
          createdAt: n.createdAt?.toISOString(),
        })),
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.ceil(total / limit),
          hasMore: skip + limit < total,
        },
      },
      { headers: cors }
    );
  } catch (err) {
    console.error('[GET /api/notifications]', err);
    return NextResponse.json(
      { success: false, error: 'Internal server error.' },
      { status: 500, headers: cors }
    );
  }
}

export async function OPTIONS(req: NextRequest) {
  return handleCorsPreflight(req, 'GET, OPTIONS');
}
