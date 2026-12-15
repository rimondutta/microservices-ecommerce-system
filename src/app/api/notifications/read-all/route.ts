/**
 * PATCH /api/notifications/read-all
 *
 * Marks all of the logged-in user's notifications as read.
 */
import { NextResponse, NextRequest } from 'next/server';
import connectToDatabase from '@/lib/db';
import Notification from '@/models/Notification';
import { getBearerSession } from '@/lib/mobile-auth';
import { getCorsHeaders, handleCorsPreflight } from '@/lib/cors';

export async function PATCH(req: NextRequest) {
  const cors = getCorsHeaders(req, 'PATCH, OPTIONS');
  try {
    const session = await getBearerSession(req);
    if (!session) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized' },
        { status: 401, headers: cors }
      );
    }

    await connectToDatabase();

    const result = await Notification.updateMany(
      { user: session.user.id, read: false },
      { $set: { read: true } }
    );

    return NextResponse.json(
      { success: true, updated: result.modifiedCount },
      { headers: cors }
    );
  } catch (err) {
    console.error('[PATCH /api/notifications/read-all]', err);
    return NextResponse.json(
      { success: false, error: 'Internal server error.' },
      { status: 500, headers: cors }
    );
  }
}

export async function OPTIONS(req: NextRequest) {
  return handleCorsPreflight(req, 'PATCH, OPTIONS');
}
