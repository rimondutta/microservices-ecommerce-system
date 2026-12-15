import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import connectToDatabase from '@/lib/db';
import User from '@/models/User';
import { cleanEnv } from '@/lib/env';
import { buildInternalServiceHeaders } from '@/lib/internal-service';
import { isValidObjectId } from '@toyhourse/validation';
// Make sure Order is loaded for aggregation
import '@/models/Order';

export async function GET(req: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !['admin', 'manager'].includes(session.user.role)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const page = Math.max(1, Number.parseInt(searchParams.get('page') || '1', 10) || 1);
    const limit = Math.min(100, Math.max(1, Number.parseInt(searchParams.get('limit') || '50', 10) || 50));
    const skip = (page - 1) * limit;

    // Strangler Fig delegation to extracted User Service (pre-projected order stats)
    const userServiceUrl = cleanEnv(process.env.USER_SERVICE_URL);
    if (cleanEnv(process.env.USE_USER_SERVICE) === 'true' && userServiceUrl) {
      const path = '/api/admin/customers';
      const upstream = await fetch(`${userServiceUrl}${path}?page=${page}&limit=${limit}`, {
        method: 'GET',
        headers: buildInternalServiceHeaders('GET', path, {
          userId: session.user.id,
          email: session.user.email ?? undefined,
          role: session.user.role,
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (upstream.ok) {
        const data = await upstream.json();
        return NextResponse.json({
          ...data,
          currentUserRole: session.user.role,
        });
      }
      console.warn(`[GET /api/admin/customers] user-service returned ${upstream.status}; falling back to monolith.`);
    }

    await connectToDatabase();

    // Paginate and sort BEFORE joining orders so $lookup only runs on the active page slice
    const [result] = await User.aggregate([
      { $match: { role: 'customer' } },
      { $sort: { createdAt: -1, _id: -1 } },
      {
        $facet: {
          items: [
            { $skip: skip },
            { $limit: limit },
            {
              $lookup: {
                from: 'orders',
                let: { emailLower: { $toLower: { $ifNull: ['$email', ''] } } },
                pipeline: [
                  {
                    $match: {
                      $expr: {
                        $eq: [{ $toLower: { $ifNull: ['$customerEmail', ''] } }, '$$emailLower'],
                      },
                    },
                  },
                  { $project: { totalAmount: 1, createdAt: 1 } },
                ],
                as: 'orders',
              },
            },
            {
              $project: {
                _id: 1,
                name: 1,
                email: 1,
                createdAt: 1,
                ordersCount: { $size: '$orders' },
                totalSpent: { $sum: '$orders.totalAmount' },
                lastOrderDate: { $max: '$orders.createdAt' },
              },
            },
          ],
          totalCount: [{ $count: 'count' }],
        },
      },
    ]);

    const customers = result?.items ?? [];
    const total = result?.totalCount?.[0]?.count ?? 0;

    return NextResponse.json({
      customers,
      currentUserRole: session.user.role,
      meta: {
        page,
        limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / limit)),
      },
    });
  } catch (error: unknown) {
    return NextResponse.json({ error: error instanceof Error ? (error as Error).message : String(error) }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !['admin', 'manager'].includes(session.user.role)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // Role check: Only full administrators can remove customers ("manager cannot remove anyone")
    if (session.user.role !== 'admin') {
      return NextResponse.json(
        { error: 'Permission denied: Managers are not allowed to remove customers.' },
        { status: 403 }
      );
    }

    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id');

    if (!id || !isValidObjectId(id)) {
      return NextResponse.json({ error: 'Valid customer ID required' }, { status: 400 });
    }

    const userServiceUrl = cleanEnv(process.env.USER_SERVICE_URL);
    if (cleanEnv(process.env.USE_USER_SERVICE) === 'true' && userServiceUrl) {
      const path = '/api/admin/customers';
      const upstream = await fetch(`${userServiceUrl}${path}?id=${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: buildInternalServiceHeaders('DELETE', path, {
          userId: session.user.id,
          email: session.user.email ?? undefined,
          role: session.user.role,
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (upstream.ok) {
        return NextResponse.json(await upstream.json());
      }
    }

    await connectToDatabase();

    const customer = await User.findById(id);
    if (!customer) {
      // Idempotent: already deleted
      return NextResponse.json({ success: true, message: 'Customer already removed' });
    }

    // Protect staff/admin accounts from accidental deletion via customers endpoint
    if (customer.role !== 'customer') {
      return NextResponse.json(
        { error: 'Cannot delete staff or administrator accounts from the customers list.' },
        { status: 400 }
      );
    }

    await User.findByIdAndDelete(id);

    return NextResponse.json({
      success: true,
      message: `Customer ${customer.name || customer.email} deleted successfully.`,
    });
  } catch (error: unknown) {
    return NextResponse.json(
      { error: error instanceof Error ? (error as Error).message : String(error) },
      { status: 500 }
    );
  }
}
