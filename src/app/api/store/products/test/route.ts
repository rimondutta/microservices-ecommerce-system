import { NextResponse } from 'next/server';

// Disabled for production security consistency (matching /api/debug).
export async function GET() {
  return NextResponse.json({ error: 'Not Found' }, { status: 404 });
}
